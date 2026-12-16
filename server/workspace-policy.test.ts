import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Family, WorkspaceCollectionRule } from "../shared/model";
import { preferences } from "../shared/preferences";
import type { TurnRecord } from "../shared/time-model";
import type { FamilyAdapter } from "./adapters/adapter";
import { ProjectResolver } from "./project-resolver";
import { Service } from "./service";
import { StateStore, salvageState } from "./state";
import { SyncClient, toSyncTurnPayload } from "./sync-client";
import { TimeTracker, aggregateTimeReport } from "./time-tracker";
import { isWorkspaceUsageEnabled, normalizeAssignedProjectKey } from "./workspace-policy";

type PaseoApi = PluginHandlerContext["paseo"];

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "paseo-ws-policy-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function stubAdapter(family: Family): FamilyAdapter {
  return {
    family,
    portable: true,
    usageSpacingMs: 60_000,
    available: async () => ({ ok: true, detail: null }),
    prepareHome: async () => undefined,
    env: async () => ({}),
    identity: async () => ({ signedIn: true, email: null, plan: null, organization: null, identity: null }),
    usage: async () => ({
      fetchedAt: new Date().toISOString(),
      windows: [],
      error: null,
      cached: false,
      resets: null,
      extra: null,
    }),
    redeemReset: async () => ({ outcome: "none" as const, message: "", left: null }),
    login: async () => {
      throw new Error("unused");
    },
    logout: async () => undefined,
    detectLimit: () => null,
    detectSignOut: () => null,
  };
}

function mockPaseo(workspaces: Array<{ id: string; name: string; cwd: string }>): PaseoApi {
  return {
    workspaces: {
      list: async () => ({
        entries: workspaces.map((w) => ({ id: w.id, name: w.name, cwd: w.cwd })),
      }),
    },
    projects: {
      list: async () => ({ entries: [] }),
    },
    agents: {
      list: async () => ({ entries: [] }),
      ref: () => ({
        refresh: async () => null,
        timeline: async () => ({ entries: [] }),
      }),
    },
    providers: {
      list: async () => ({ entries: [{ id: "claude", family: "claude" }] }),
    },
  } as unknown as PaseoApi;
}

describe("Workspace collection policy, project assignment, and Cloud Sync attribution", () => {
  it("resolves isWorkspaceUsageEnabled strictly per workspace without leaking parent folder rules to children", () => {
    const parentOffOnly: WorkspaceCollectionRule[] = [
      { path: "/Users/dev/project", workspaceId: "ws-parent", collectUsage: false, label: "project" },
    ];
    expect(isWorkspaceUsageEnabled({ cwd: "/Users/dev/project" }, parentOffOnly)).toBe(false);
    expect(isWorkspaceUsageEnabled({ workspaceId: "ws-parent", cwd: "/Users/dev/project" }, parentOffOnly)).toBe(false);
    expect(
      isWorkspaceUsageEnabled(
        { workspaceId: "ws-pulse", cwd: "/Users/dev/project/pulse", projectRoot: "/Users/dev/project/pulse" },
        parentOffOnly,
      ),
    ).toBe(true);
    expect(
      isWorkspaceUsageEnabled(
        {
          workspaceId: "ws-docs",
          cwd: "/Users/dev/project/개인정보처리방침",
          projectRoot: "/Users/dev/project/개인정보처리방침",
        },
        parentOffOnly,
      ),
    ).toBe(true);

    const repoRules: WorkspaceCollectionRule[] = [
      { path: "/Users/dev/project/pulse", workspaceId: "ws-pulse", collectUsage: false, label: "pulse" },
      { path: "/Users/dev/project/pulse/.worktrees/opted-in", workspaceId: null, collectUsage: true, label: "wt" },
      { path: "/Users/dev/project/shared", workspaceId: "ws-shared", collectUsage: true, label: "shared" },
    ];

    expect(
      isWorkspaceUsageEnabled(
        { workspaceId: "ws-pulse", cwd: "/Users/dev/project/pulse/server", projectRoot: "/Users/dev/project/pulse" },
        repoRules,
      ),
    ).toBe(false);
    expect(
      isWorkspaceUsageEnabled(
        { cwd: "/Users/dev/project/pulse/server", projectRoot: "/Users/dev/project/pulse" },
        repoRules,
      ),
    ).toBe(false);
    expect(
      isWorkspaceUsageEnabled(
        { cwd: "/Users/dev/project/pulse/.worktrees/opted-in", projectRoot: "/Users/dev/project/pulse" },
        repoRules,
      ),
    ).toBe(true);
    expect(
      isWorkspaceUsageEnabled(
        { workspaceId: "ws-shared", cwd: "/Users/dev/project/pulse/server", projectRoot: "/Users/dev/project/pulse" },
        repoRules,
      ),
    ).toBe(true);
    expect(isWorkspaceUsageEnabled({ cwd: "/work/unconfigured" }, repoRules)).toBe(true);
  });

  it("preserves workspaceSettings cleanly in state salvage without flagging legacy state files", () => {
    const legacy = salvageState({ accounts: [], projectGroups: [] });
    expect(legacy.dropped).toBe(false);
    expect(legacy.state.workspaceSettings).toEqual([]);
  });

  it("skips TimeTracker recording when workspace collection is disabled and drops active turns when toggled off", async () => {
    const dir = await makeTempDir();
    const tracker = new TimeTracker({
      resolver: new ProjectResolver(),
      ledgerDir: () => join(dir, "ledger"),
      inflightPath: () => join(dir, "inflight.json"),
    });

    const rules: WorkspaceCollectionRule[] = [
      { path: "/work/private-ws", workspaceId: "ws-priv", collectUsage: false, label: "Private" },
      { path: "/work/project", workspaceId: "ws-parent", collectUsage: false, label: "project" },
    ];

    // 1. Disabled workspace is never recorded
    await tracker.onTurnStarted({
      agent: { id: "a-priv", workspaceId: "ws-priv", provider: "claude", cwd: "/work/private-ws", background: false },
      turnId: "t-priv",
      family: "claude",
      accountId: "claude-main",
      accountLabel: "Main",
      workspaceSettings: rules,
      nowMs: 1_000,
    });
    expect(tracker.activeCount()).toBe(0);
    const afterPrivEnd = await tracker.onTurnEnded({ agentId: "a-priv", outcome: "completed", nowMs: 5_000 });
    expect(afterPrivEnd).toBeNull();

    // 2. Child workspace under disabled parent /work/project IS still tracked
    await tracker.onTurnStarted({
      agent: { id: "a-child-pulse", workspaceId: "ws-pulse", provider: "claude", cwd: "/work/project/pulse", background: false },
      turnId: "t-child",
      family: "claude",
      accountId: "claude-main",
      accountLabel: "Main",
      workspaceSettings: rules,
      nowMs: 6_000,
    });
    expect(tracker.activeCount()).toBe(1);

    // Discarding the parent folder never discards an active turn in a child workspace
    const discardedParent = await tracker.discardInFlightMatching({ path: "/work/project", workspaceId: "ws-parent" }, rules);
    expect(discardedParent).toBe(0);
    expect(tracker.activeCount()).toBe(1);

    // 3. Enabled workspace IS tracked
    await tracker.onTurnStarted({
      agent: { id: "a-work", workspaceId: "ws-work", provider: "claude", cwd: "/work/company-ws", background: false },
      turnId: "t-work",
      family: "claude",
      accountId: "claude-main",
      accountLabel: "Main",
      workspaceSettings: rules,
      nowMs: 10_000,
    });
    expect(tracker.activeCount()).toBe(2);

    // 4. Toggling collection OFF mid-turn discards only the matching active turn
    const discarded = await tracker.discardInFlightMatching({ path: "/work/company-ws", workspaceId: "ws-work" });
    expect(discarded).toBe(1);
    expect(tracker.activeCount()).toBe(1);
    const childDone = await tracker.onTurnEnded({ agentId: "a-child-pulse", outcome: "completed", nowMs: 12_000 });
    expect(childDone?.projectRoot).toBe("/work/project/pulse");
    const records = await tracker.loadRecords({ preset: "all" }, 20_000);
    expect(records.map((r) => r.id)).toEqual(["t-child"]);
  });

  it("isolates parent and child workspaces for collection toggles and project assignment in Service.view", async () => {
    const dir = await makeTempDir();
    const store = new StateStore(() => join(dir, "state.json"));
    const tracker = new TimeTracker({
      resolver: new ProjectResolver(),
      ledgerDir: () => join(dir, "ledger"),
      inflightPath: () => join(dir, "inflight.json"),
    });
    const service = new Service(
      { claude: stubAdapter("claude"), codex: stubAdapter("codex"), agy: stubAdapter("agy"), grok: stubAdapter("grok") },
      { store, timeTracker: tracker },
    );

    const paseo = mockPaseo([
      { id: "ws-parent", name: "project", cwd: "/work/project" },
      { id: "ws-pulse", name: "pulse", cwd: "/work/project/pulse" },
      { id: "ws-non-git", name: "개인정보처리방침", cwd: "/work/project/개인정보처리방침" },
    ]);

    const { id: grpId } = await service.upsertProjectGroup({ name: "Parent Group" });
    await service.assignWorkspaceProject({ path: "/work/project", workspaceId: "ws-parent", projectId: grpId });
    await service.setWorkspaceCollection({
      path: "/work/project",
      workspaceId: "ws-parent",
      collectUsage: false,
      label: "project",
    });

    const view = await service.view(paseo);
    const parentWs = view.workspaces.find((w) => w.workspaceId === "ws-parent")!;
    const pulseWs = view.workspaces.find((w) => w.workspaceId === "ws-pulse")!;
    const nonGitWs = view.workspaces.find((w) => w.workspaceId === "ws-non-git")!;

    expect(parentWs.collectUsage).toBe(false);
    expect(parentWs.projectId).toBe(grpId);
    expect(parentWs.projectName).toBe("Parent Group");

    expect(pulseWs.collectUsage).toBe(true);
    expect(pulseWs.projectId).toBeNull();
    expect(pulseWs.projectName).toBeNull();

    expect(nonGitWs.collectUsage).toBe(true);
    expect(nonGitWs.projectId).toBeNull();
    expect(nonGitWs.projectName).toBeNull();
  });

  it("manages projects, single-project workspace assignment, and per-workspace collection toggles in Service", async () => {
    const dir = await makeTempDir();
    const store = new StateStore(() => join(dir, "state.json"));
    const tracker = new TimeTracker({
      resolver: new ProjectResolver(),
      ledgerDir: () => join(dir, "ledger"),
      inflightPath: () => join(dir, "inflight.json"),
    });
    const service = new Service(
      { claude: stubAdapter("claude"), codex: stubAdapter("codex"), agy: stubAdapter("agy"), grok: stubAdapter("grok") },
      { store, timeTracker: tracker },
    );

    const paseo = mockPaseo([
      { id: "ws-1", name: "billing-api", cwd: "/work/billing-api" },
      { id: "ws-2", name: "personal-notes", cwd: "/work/personal-notes" },
    ]);

    // 1. Developer creates empty Projects first
    const { id: projA } = await service.upsertProjectGroup({ name: "Payment Platform" });
    const { id: projB } = await service.upsertProjectGroup({ name: "Internal Tools" });

    // 2. Assign ws-1 to Payment Platform, then re-assign to Internal Tools (auto-strips from A)
    await service.assignWorkspaceProject({ path: "/work/billing-api", workspaceId: "ws-1", projectId: projA });
    let state = await store.read();
    expect(state.projectGroups.find((g) => g.id === projA)?.projectPaths).toHaveLength(1);

    await service.assignWorkspaceProject({ path: "/work/billing-api", workspaceId: "ws-1", projectId: projB });
    state = await store.read();
    expect(state.projectGroups.find((g) => g.id === projA)?.projectPaths).toHaveLength(0);
    expect(state.projectGroups.find((g) => g.id === projB)?.projectPaths).toHaveLength(1);

    // 3. Turn OFF collection for personal-notes
    await service.setWorkspaceCollection({
      path: "/work/personal-notes",
      workspaceId: "ws-2",
      collectUsage: false,
      label: "personal-notes",
    });

    const view = await service.view(paseo);
    const billingWs = view.workspaces.find((w) => w.workspaceId === "ws-1")!;
    const personalWs = view.workspaces.find((w) => w.workspaceId === "ws-2")!;
    expect(billingWs.projectName).toBe("Internal Tools");
    expect(billingWs.collectUsage).toBe(true);
    expect(personalWs.projectName).toBeNull();
    expect(personalWs.collectUsage).toBe(false);

    // 4. Unassigning keeps workspace visible and manual rule removal cleans up both lists
    await service.assignWorkspaceProject({ path: "/work/billing-api", workspaceId: "ws-1", projectId: null });
    state = await store.read();
    expect(state.projectGroups.find((g) => g.id === projB)?.projectPaths).toHaveLength(0);

    await service.setWorkspaceCollection({ path: "/work/manual-repo", collectUsage: false });
    await service.assignWorkspaceProject({ path: "/work/manual-repo", projectId: projA });
    await service.removeWorkspaceRule("/work/manual-repo");
    state = await store.read();
    expect(state.workspaceSettings.some((r) => r.path.includes("manual-repo"))).toBe(false);
    expect(state.projectGroups.find((g) => g.id === projA)?.projectPaths).toHaveLength(0);
  });

  it("attributes synced turns to developer-assigned Projects and excludes collection-disabled workspaces from Cloud push", async () => {
    const dir = await makeTempDir();
    const groups = [{ id: "grp-pay", name: "결제 플랫폼", projectPaths: ["/work/checkout-web", "/work/checkout-api"] }];
    const wsRules: WorkspaceCollectionRule[] = [
      { path: "/work/checkout-web", workspaceId: "ws-checkout", collectUsage: true, label: "checkout-web" },
      { path: "/work/private-scratch", workspaceId: "ws-priv", collectUsage: false, label: "private-scratch" },
    ];

    const turnIncluded: TurnRecord = {
      id: "turn-pay-1",
      projectId: "proj-local-web",
      projectName: "checkout-web",
      projectRoot: "/work/checkout-web",
      repoKey: "repo:github.com/acme/checkout-web",
      workspaceId: "ws-checkout",
      agentId: "agent-1",
      provider: "claude",
      family: "claude",
      model: "claude-sonnet-4-6",
      accountId: "claude-main",
      accountLabel: "Work",
      startedAtMs: 1_000,
      endedAtMs: 61_000,
      durationMs: 60_000,
      outcome: "completed",
      background: false,
      totalTokens: 2_500,
      estimatedCostUsd: 0.04,
    };

    const turnExcluded: TurnRecord = {
      ...turnIncluded,
      id: "turn-priv-1",
      projectId: "proj-priv",
      projectName: "private-scratch",
      projectRoot: "/work/private-scratch",
      repoKey: undefined,
      workspaceId: "ws-priv",
    };

    // Payload attribution uses developer Project name & deterministic projectKey
    const wireStandard = toSyncTurnPayload(turnIncluded, {
      deviceId: "dev-1",
      privacyMode: "standard",
      privacySalt: "s".repeat(32),
      projectGroups: groups,
    });
    expect(wireStandard.projectName).toBe("결제 플랫폼");
    expect(wireStandard.projectKey).toBe(normalizeAssignedProjectKey("결제 플랫폼"));

    // Pulled remote record with project:* matches local group in aggregateTimeReport
    const report = aggregateTimeReport(
      [{ ...turnIncluded, projectId: wireStandard.projectKey, projectName: wireStandard.projectName, projectRoot: wireStandard.projectKey }],
      { preset: "all" },
      { projectGroups: groups },
    );
    expect(report.groups.find((g) => g.groupId === "grp-pay")?.turnCount).toBe(1);

    // SyncClient.syncNow pushes ONLY turnIncluded and excludes turnExcluded
    const pushedPayloads: Array<{ turns: Array<{ id: string; projectKey: string; projectName: string }> }> = [];
    const fetchImpl: typeof fetch = vi.fn(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/v1/sync/info")) {
        return new Response(
          JSON.stringify({
            protocolVersion: 1,
            mode: "selfhosted",
            plan: "company_free",
            licensedOrg: "Acme",
            maxDevicesPerUser: 100,
            retentionDays: 3650,
            user: { email: "dev@acme.internal" },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith("/v1/sync/push")) {
        pushedPayloads.push(JSON.parse(Buffer.from(init?.body as Uint8Array).toString("utf8")));
        return new Response(JSON.stringify({ accepted: 1, duplicates: 0 }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ cursor: "0:0", hasMore: false, devices: [], turns: [], editorActivities: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

    const syncClient = new SyncClient({
      devicePath: () => join(dir, "sync-device.json"),
      cachePath: () => join(dir, "sync-remote.json"),
      fetchImpl,
    });
    const service = new Service(
      { claude: stubAdapter("claude"), codex: stubAdapter("codex"), agy: stubAdapter("agy"), grok: stubAdapter("grok") },
      {
        store: new StateStore(() => join(dir, "state.json")),
        timeTracker: new TimeTracker({ ledgerDir: () => join(dir, "ledger"), inflightPath: () => join(dir, "inflight.json") }),
        syncClient,
      },
    );
    service.setPreferences(preferences.schema.parse({ syncEnabled: true, syncUrl: "http://127.0.0.1:8787", syncApiToken: "pls_live_test" }));

    const result = await syncClient.syncNow({
      url: "http://127.0.0.1:8787",
      token: "pls_live_test",
      localTurns: [turnIncluded, turnExcluded],
      projectGroups: groups,
      workspaceSettings: wsRules,
    });

    expect(result.pushedAccepted).toBe(1);
    expect(pushedPayloads).toHaveLength(1);
    expect(pushedPayloads[0]!.turns.map((t) => t.id)).toEqual(["turn-pay-1"]);
    expect(pushedPayloads[0]!.turns[0]!.projectName).toBe("결제 플랫폼");
  });

  it("discovers real @getpaseo/protocol projects & workspaces, filters internal/archiving entries, sorts Paseo first, and avoids stale unassign rules", async () => {
    const dir = await makeTempDir();
    const store = new StateStore(() => join(dir, "state.json"));
    const resolver = new ProjectResolver();
    const tracker = new TimeTracker({
      resolver,
      ledgerDir: () => join(dir, "ledger"),
      inflightPath: () => join(dir, "inflight.json"),
    });
    const service = new Service(
      { claude: stubAdapter("claude"), codex: stubAdapter("codex"), agy: stubAdapter("agy"), grok: stubAdapter("grok") },
      { store, timeTracker: tracker },
    );

    const protocolPaseo = {
      projects: {
        list: async () => ({
          projects: [
            {
              projectId: "p-pulse",
              projectDisplayName: "pulse",
              projectCustomName: "Pulse Core",
              projectRootPath: "/work/pulse",
            },
            {
              projectId: "p-idle",
              projectDisplayName: "idle-docs",
              projectRootPath: "/work/idle-docs",
            },
          ],
        }),
      },
      workspaces: {
        list: async () => ({
          entries: [
            {
              id: "ws-pulse-main",
              projectId: "p-pulse-local",
              projectDisplayName: "pulse",
              projectRootPath: "/work/pulse-repo",
              workspaceDirectory: "/work/pulse-repo",
              name: "main",
              branch: "main",
              title: "Document Pulse AI v0.2.0",
            },
            {
              id: "ws-pulse-wt",
              projectId: "p-pulse",
              projectDisplayName: "pulse",
              projectCustomName: "Pulse Core",
              projectRootPath: "/work/pulse",
              workspaceDirectory: "/work/pulse/.worktrees/feat-ui",
              name: "feat-ui",
              title: "Feat UI",
            },
            {
              workspace: {
                id: "ws-wrapped",
                projectId: "p-wrapped",
                projectDisplayName: "wrapped-repo",
                workspaceDirectory: "/work/wrapped-repo",
                name: "wrapped-repo",
              },
            },
            {
              id: "ws-internal",
              projectId: "p-pulse",
              projectRootPath: "/work/pulse",
              workspaceDirectory: "/work/pulse/.internal",
              name: "internal",
              internal: true,
            },
            {
              id: "ws-archiving",
              projectId: "p-pulse",
              projectRootPath: "/work/pulse",
              workspaceDirectory: "/work/pulse/.archiving",
              name: "archiving",
              archivingAt: "2026-01-01T00:00:00Z",
            },
          ],
        }),
      },
      agents: {
        list: async () => ({ entries: [] }),
        ref: () => ({
          refresh: async () => null,
          timeline: async () => ({ entries: [] }),
        }),
      },
      providers: {
        list: async () => ({ entries: [{ id: "claude", family: "claude" }] }),
      },
    } as unknown as PaseoApi;

    const discovered = await resolver.listPaseoWorkspaces(protocolPaseo);
    expect(discovered).toEqual([
      { workspaceId: "ws-pulse-main", name: "pulse", path: "/work/pulse-repo", workspaceTitle: "Document Pulse AI v0.2.0" },
      { workspaceId: "ws-pulse-wt", name: "Pulse Core / feat-ui", path: "/work/pulse/.worktrees/feat-ui", workspaceTitle: "Feat UI", projectRoot: "/work/pulse" },
      { workspaceId: "ws-wrapped", name: "wrapped-repo", path: "/work/wrapped-repo", workspaceTitle: null },
      { workspaceId: null, name: "Pulse Core", path: "/work/pulse", workspaceTitle: null },
      { workspaceId: null, name: "idle-docs", path: "/work/idle-docs", workspaceTitle: null },
    ]);

    const resolvedWorktree = await resolver.resolve({ workspaceId: "ws-pulse-wt", cwd: "/work/pulse/.worktrees/feat-ui" }, protocolPaseo);
    expect(resolvedWorktree).toMatchObject({
      projectId: "p-pulse",
      projectName: "Pulse Core",
      projectRoot: "/work/pulse",
    });

    // Add a manual rule that would normally sort alphabetically before "idle-docs"
    await service.setWorkspaceCollection({ path: "/work/aaa-manual", collectUsage: true, label: "aaa-manual" });

    // Unassigning a workspace that has no prior workspaceSettings rule must not create a stale rule
    await service.assignWorkspaceProject({ path: "/work/idle-docs", workspaceId: null, projectId: null, label: "idle-docs" });
    const rawState = await store.read();
    expect(rawState.workspaceSettings.some((r) => r.path === "/work/idle-docs")).toBe(false);

    const view = await service.view(protocolPaseo);
    expect(view.workspaces.map((w) => [w.name, w.workspaceTitle, w.source])).toEqual([
      ["idle-docs", null, "paseo"],
      ["pulse", "Document Pulse AI v0.2.0", "paseo"],
      ["Pulse Core", null, "paseo"],
      ["Pulse Core / feat-ui", "Feat UI", "paseo"],
      ["wrapped-repo", null, "paseo"],
      ["aaa-manual", null, "manual"],
    ]);
  });
});
