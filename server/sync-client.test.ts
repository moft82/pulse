import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Family } from "../shared/model";
import { preferences } from "../shared/preferences";
import {
  normalizeGitRemoteToRepoKey,
  normalizeSyncUrl,
  resolveBoundSyncToken,
  syncServerOrigin,
} from "../shared/sync";
import type { TurnRecord } from "../shared/time-model";
import type { FamilyAdapter } from "./adapters/adapter";
import { Service } from "./service";
import { StateStore } from "./state";
import { SyncClient, SyncRedirectError, computeSyncAccountKey, toSyncTurnPayload } from "./sync-client";
import { TimeTracker, mergeRemoteTurnRecords } from "./time-tracker";

const tempDirs: string[] = [];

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

describe("Pulse Sync v1 client, security guards, and multi-device merge", () => {
  it("enforces HTTPS on public sync URLs while allowing local/intranet HTTP and normalizes Git remotes", () => {
    expect(normalizeSyncUrl("HTTPS://Sync.Pulse.dev:8443/api/")).toEqual({
      root: "https://sync.pulse.dev:8443/api",
      origin: "https://sync.pulse.dev:8443",
      isLocalOrPrivate: false,
    });
    expect(normalizeSyncUrl("http://127.0.0.1:8787/").isLocalOrPrivate).toBe(true);
    expect(normalizeSyncUrl("http://192.168.10.20:8787").isLocalOrPrivate).toBe(true);
    expect(normalizeSyncUrl("http://pulse.company.internal:8787").isLocalOrPrivate).toBe(true);

    expect(() => normalizeSyncUrl("http://sync.public-example.com")).toThrow(/https:\/\//i);
    expect(() => normalizeSyncUrl("https://user:pass@sync.example.com")).toThrow(/credentials/i);
    expect(() => normalizeSyncUrl("https://sync.example.com?token=1")).toThrow(/query|fragment/i);

    expect(syncServerOrigin("https://Sync.Example.com:443/v1")).toBe("https://sync.example.com");
    expect(
      resolveBoundSyncToken({
        targetUrl: "https://a.example.com/sub",
        token: "pls_live_abc",
        tokenOrigin: "https://a.example.com",
      }),
    ).toBe("pls_live_abc");
    expect(
      resolveBoundSyncToken({
        targetUrl: "https://b.example.com",
        token: "pls_live_abc",
        tokenOrigin: "https://a.example.com",
      }),
    ).toBe("");

    expect(normalizeGitRemoteToRepoKey("git@github.com:moft82/Pulse.git")).toBe("repo:github.com/moft82/pulse");
    expect(normalizeGitRemoteToRepoKey("https://oauth2:secret@github.com/moft82/pulse.git")).toBe(
      "repo:github.com/moft82/pulse",
    );
    expect(normalizeGitRemoteToRepoKey("ssh://git@gitlab.corp:22/team/app.git")).toBe("repo:gitlab.corp/team/app");
    expect(normalizeGitRemoteToRepoKey("ssh://git@gitlab.corp:2222/team/app.git")).toBe(
      "repo:gitlab.corp:2222/team/app",
    );
  });

  it("strips local paths/secrets and hashes project identities in strict privacy mode", () => {
    const turn: TurnRecord = {
      id: "turn-priv-1",
      projectId: "proj_local_123",
      projectName: "secret-client-repo",
      projectRoot: "/Users/alice/private/secret-client-repo",
      repoKey: "repo:github.com/acme/secret-client-repo",
      workspaceId: "ws-secret",
      agentId: "agent-1",
      provider: "claude",
      family: "claude",
      model: "claude-sonnet-4-6",
      accountId: "claude-main",
      accountLabel: "alice@acme.com",
      startedAtMs: 1_000,
      endedAtMs: 21_000,
      durationMs: 20_000,
      outcome: "completed",
      background: false,
      totalTokens: 1_200,
      estimatedCostUsd: 0.015,
    };

    const std = toSyncTurnPayload(turn, {
      deviceId: "dev-1",
      privacyMode: "standard",
      privacySalt: "a".repeat(64),
    });
    expect(std.projectKey).toBe("repo:github.com/acme/secret-client-repo");
    expect(std.projectName).toBe("secret-client-repo");
    expect((std as unknown as Record<string, unknown>).projectRoot).toBeUndefined();
    expect((std as unknown as Record<string, unknown>).accountId).toBeUndefined();
    expect((std as unknown as Record<string, unknown>).accountLabel).toBeUndefined();

    const aliases: Record<string, { projectName: string; repoKey?: string }> = {};
    const strict = toSyncTurnPayload(turn, {
      deviceId: "dev-1",
      privacyMode: "strict",
      privacySalt: "a".repeat(64),
      aliases,
    });
    expect(strict.projectKey).toMatch(/^priv:[0-9a-f]{16}$/);
    expect(strict.projectName).toMatch(/^Project [0-9a-f]{8}$/);
    expect(JSON.stringify(strict)).not.toContain("secret-client-repo");
    expect(aliases[strict.projectKey]?.projectName).toBe("secret-client-repo");
    expect(aliases[strict.projectKey]?.repoKey).toBe("repo:github.com/acme/secret-client-repo");
  });

  it("rejects HTTP redirects on real loopback connections without leaking Bearer tokens to redirect targets", async () => {
    const dir = await mkdtemp(join(tmpdir(), "paseo-sync-redir-"));
    tempDirs.push(dir);

    let targetHits = 0;
    const targetServer = createServer((_req, res) => {
      targetHits += 1;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });
    const redirectServer = createServer((req, res) => {
      const targetPort = (targetServer.address() as AddressInfo).port;
      res.writeHead(302, { Location: `http://127.0.0.1:${targetPort}${req.url ?? "/"}` });
      res.end();
    });

    await new Promise<void>((resolve) => targetServer.listen(0, "127.0.0.1", resolve));
    await new Promise<void>((resolve) => redirectServer.listen(0, "127.0.0.1", resolve));

    const closeServer = (srv: ReturnType<typeof createServer>) =>
      new Promise<void>((resolve) => {
        srv.closeAllConnections?.();
        srv.close(() => resolve());
      });

    try {
      const redirectPort = (redirectServer.address() as AddressInfo).port;
      const client = new SyncClient({
        devicePath: () => join(dir, "sync-device.json"),
        cachePath: () => join(dir, "sync-remote.json"),
      });

      const baseUrl = `http://127.0.0.1:${redirectPort}`;
      await expect(client.testConnection({ url: baseUrl, token: "pls_live_secret" })).rejects.toThrow(
        SyncRedirectError,
      );
      await expect(
        client.syncNow({
          url: baseUrl,
          token: "pls_live_secret",
          localTurns: [],
        }),
      ).rejects.toThrow(SyncRedirectError);
      expect(targetHits).toBe(0);
    } finally {
      await Promise.all([closeServer(redirectServer), closeServer(targetServer)]);
    }
  });

  it("keeps saved syncApiToken bound strictly to its origin when syncUrl changes in Service", async () => {
    const dir = await mkdtemp(join(tmpdir(), "paseo-sync-origin-"));
    tempDirs.push(dir);
    const store = new StateStore(() => join(dir, "state.json"));

    const calls: Array<{ url: string; auth: string | null }> = [];
    const fetchImpl: typeof fetch = vi.fn(async (input, init) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      calls.push({ url, auth: headers.get("authorization") });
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
    });

    const syncClient = new SyncClient({
      devicePath: () => join(dir, "sync-device.json"),
      cachePath: () => join(dir, "sync-remote.json"),
      fetchImpl,
    });
    const tracker = new TimeTracker({
      ledgerDir: () => join(dir, "ledger"),
      inflightPath: () => join(dir, "inflight.json"),
    });

    const service = new Service(
      { claude: stubAdapter("claude"), codex: stubAdapter("codex"), agy: stubAdapter("agy"), grok: stubAdapter("grok") },
      { store, timeTracker: tracker, fetchImpl, syncClient },
    );

    // 1. Bind pls_live_A to server A
    service.setPreferences(
      preferences.schema.parse({
        syncEnabled: true,
        syncUrl: "https://sync-a.example.com",
        syncApiToken: "pls_live_A",
      }),
    );

    calls.length = 0;
    const okRes = await service.testSyncConnection("https://sync-a.example.com");
    expect(okRes.plan).toBe("company_free");
    expect(calls[0]?.auth).toBe("Bearer pls_live_A");

    // 2. Testing a different origin without passing explicit token must fail rather than leaking pls_live_A
    calls.length = 0;
    await expect(service.testSyncConnection("https://sync-b.example.com")).rejects.toThrow(/token is required/i);
    expect(calls).toHaveLength(0);

    // 3. Changing syncUrl to server B without changing syncApiToken invalidates pls_live_A
    service.setPreferences(
      preferences.schema.parse({
        syncEnabled: true,
        syncUrl: "https://sync-b.example.com",
        syncApiToken: "pls_live_A",
      }),
    );
    await expect(service.syncNow()).rejects.toThrow(/API token/i);
    expect(calls).toHaveLength(0);

    // 4. Switching back to server A restores bound pls_live_A
    service.setPreferences(
      preferences.schema.parse({
        syncEnabled: true,
        syncUrl: "https://sync-a.example.com",
        syncApiToken: "pls_live_A",
      }),
    );
    await service.testSyncConnection("https://sync-a.example.com");
    expect(calls[0]?.auth).toBe("Bearer pls_live_A");
  });

  it("unifies local and pulled multi-device turns by repoKey with deduplicated wall-clock intervals", async () => {
    const dir = await mkdtemp(join(tmpdir(), "paseo-sync-merge-"));
    tempDirs.push(dir);
    const tracker = new TimeTracker({
      ledgerDir: () => join(dir, "ledger"),
      inflightPath: () => join(dir, "inflight.json"),
    });

    const t0 = Date.parse("2026-12-08T10:00:00.000Z");
    const localTurn: TurnRecord = {
      id: "turn-mac-1",
      projectId: "proj_mac_local",
      projectName: "pulse",
      projectRoot: "/Users/dev/project/pulse",
      repoKey: "repo:github.com/moft82/pulse",
      workspaceId: "ws-1",
      agentId: "ag-1",
      provider: "claude",
      family: "claude",
      model: "claude-sonnet-4-6",
      accountId: "claude-main",
      accountLabel: "Main",
      startedAtMs: t0,
      endedAtMs: t0 + 20 * 60_000,
      durationMs: 20 * 60_000,
      outcome: "completed",
      background: false,
      totalTokens: 1_000,
      estimatedCostUsd: 0.02,
    };
    const remoteTurnSameRepo: TurnRecord = {
      id: "turn-linux-1",
      projectId: "repo:github.com/moft82/pulse",
      projectName: "pulse",
      projectRoot: "repo:github.com/moft82/pulse",
      repoKey: "repo:github.com/moft82/pulse",
      workspaceId: null,
      agentId: "remote:dev-linux",
      provider: "codex",
      family: "codex",
      model: "gpt-5.4",
      accountId: null,
      accountLabel: "Linux Box",
      deviceId: "dev-linux",
      deviceLabel: "Linux Box",
      startedAtMs: t0 + 10 * 60_000,
      endedAtMs: t0 + 30 * 60_000,
      durationMs: 20 * 60_000,
      outcome: "completed",
      background: false,
      totalTokens: 2_500,
      estimatedCostUsd: 0.05,
    };

    const merged = mergeRemoteTurnRecords([localTurn], [localTurn, remoteTurnSameRepo]);
    expect(merged).toHaveLength(2);
    expect(merged[1]?.projectId).toBe("proj_mac_local");

    await (tracker as unknown as { appendRecord: (r: TurnRecord) => Promise<void> }).appendRecord(localTurn);
    const report = await tracker.report(
      { preset: "all" },
      {
        nowMs: t0 + 35 * 60_000,
        timeZone: "UTC",
        extraRecords: [remoteTurnSameRepo],
      },
    );

    expect(report.totals.turnCount).toBe(2);
    expect(report.totals.wallClockMs).toBe(30 * 60_000);
    expect(report.totals.activeTurnMs).toBe(40 * 60_000);
    expect(report.totals.totalTokens).toBe(3_500);
    expect(report.totals.estimatedCostUsd).toBeCloseTo(0.07, 6);
    expect(report.projects).toHaveLength(1);
    expect(report.projects[0]?.projectId).toBe("proj_mac_local");
  });

  it("derives deterministic privacy-safe accountKey fingerprints, separates peer-usage from Time reports, backfills once, and tolerates 404", async () => {
    const kRndA = computeSyncAccountKey({ family: "claude", identity: "org-1|RND@Acme.ai", email: "rnd@acme.ai" });
    const kRndB = computeSyncAccountKey({ family: "claude", identity: "org-1|rnd@acme.ai", email: "rnd@acme.ai" });
    const kInfo = computeSyncAccountKey({ family: "claude", identity: "org-2|info@acme.ai", email: "info@acme.ai" });
    expect(kRndA).toMatch(/^acct:[0-9a-f]{16}$/);
    expect(kRndA).toBe(kRndB);
    expect(kRndA).not.toBe(kInfo);
    expect(kRndA).not.toContain("acme");
    expect(computeSyncAccountKey({ family: "agy", identity: "agy-official", email: null })).toBeUndefined();
    expect(computeSyncAccountKey({ family: "agy", identity: "agy-official", email: "dev@acme.ai" })).toMatch(
      /^acct:[0-9a-f]{16}$/,
    );

    const dir = await mkdtemp(join(tmpdir(), "paseo-sync-acct-"));
    tempDirs.push(dir);

    const pushedBatches: Array<Array<Record<string, unknown>>> = [];
    let peerStatus = 200;
    const now = Date.now();
    const server = createServer(async (req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname === "/v1/sync/info") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            protocolVersion: 1,
            mode: "selfhosted",
            plan: "company_free",
            licensedOrg: "Acme",
            maxDevicesPerUser: 100,
            retentionDays: 3650,
            user: { email: "dev@acme.ai" },
          }),
        );
        return;
      }
      if (url.pathname === "/v1/sync/push") {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        let raw = Buffer.concat(chunks);
        if (req.headers["content-encoding"] === "gzip") raw = gunzipSync(raw);
        const body = JSON.parse(raw.toString("utf8")) as { turns: Array<Record<string, unknown>> };
        pushedBatches.push(body.turns);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ accepted: body.turns.length, duplicates: 0 }));
        return;
      }
      if (url.pathname === "/v1/sync/pull") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            cursor: "2:0",
            hasMore: false,
            devices: [{ id: "dev-linux", label: "Linux Box", platform: "linux", clientKind: "paseo-plugin" }],
            turns: [
              {
                id: "remote-1",
                source: "paseo",
                deviceId: "dev-linux",
                projectKey: "repo:acme/app",
                projectName: "app",
                family: "claude",
                provider: "claude",
                model: "claude-opus-4-6",
                accountKey: kInfo,
                startedAtMs: now - 50_000,
                endedAtMs: now - 30_000,
                durationMs: 20_000,
                outcome: "completed",
                background: false,
                totalTokens: 2_000,
              },
            ],
            editorActivities: [],
          }),
        );
        return;
      }
      if (url.pathname === "/v1/sync/peer-usage") {
        if (peerStatus === 404) {
          res.writeHead(404, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "Not found" }));
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            peerDeviceCount: 1,
            scope: "tenant_shared_accounts",
            turns: [
              {
                seq: 99,
                accountKey: kInfo,
                family: "claude",
                model: "claude-opus-4-6",
                startedAtMs: now - 40_000,
                endedAtMs: now - 20_000,
                durationMs: 20_000,
                inputTokens: 1_500,
                outputTokens: 500,
                totalTokens: 2_000,
                estimatedCostUsd: 0.08,
              },
            ],
          }),
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const port = (server.address() as AddressInfo).port;
      const baseUrl = `http://127.0.0.1:${port}`;
      const client = new SyncClient({
        devicePath: () => join(dir, "sync-device.json"),
        cachePath: () => join(dir, "sync-remote.json"),
      });

      const localTurn: TurnRecord = {
        id: "t-local-info",
        projectId: "proj-1",
        projectName: "app",
        projectRoot: "/work/app",
        repoKey: "repo:acme/app",
        workspaceId: "ws-1",
        agentId: "ag-1",
        provider: "claude",
        family: "claude",
        model: "claude-opus-4-6",
        accountId: "claude-2cc",
        accountLabel: "info",
        startedAtMs: now - 30_000,
        endedAtMs: now - 10_000,
        durationMs: 20_000,
        outcome: "completed",
        background: false,
      };
      const accounts = [
        {
          id: "claude-main",
          family: "claude" as const,
          kind: "main" as const,
          identity: "org-1|rnd@acme.ai",
          email: "rnd@acme.ai",
        },
        {
          id: "claude-2cc",
          family: "claude" as const,
          kind: "managed" as const,
          identity: "org-2|info@acme.ai",
          email: "info@acme.ai",
        },
      ];

      await client.syncNow({ url: baseUrl, token: "pls_live_123", localTurns: [localTurn], accounts });
      expect(pushedBatches).toHaveLength(1);
      expect(pushedBatches[0]![0]?.accountKey).toBe(kInfo);
      expect(pushedBatches[0]![0]?.accountId).toBeUndefined();
      expect(pushedBatches[0]![0]?.accountLabel).toBeUndefined();

      const pulled = await client.getRemoteTurns();
      expect(pulled).toHaveLength(1);
      expect(pulled[0]?.accountKey).toBe(kInfo);

      const peers = await client.getPeerAccountTurns();
      expect(peers).toHaveLength(1);
      expect(peers[0]?.accountKey).toBe(kInfo);
      expect(pulled.some((t) => t.id.startsWith("peer:"))).toBe(false);

      // Re-running with unchanged turn does not push again
      await client.syncNow({ url: baseUrl, token: "pls_live_123", localTurns: [localTurn], accounts });
      expect(pushedBatches).toHaveLength(1);

      // Backfills once when totalTokens is later enriched
      const enriched: TurnRecord = { ...localTurn, inputTokens: 800, outputTokens: 200, totalTokens: 1_000 };
      await client.syncNow({ url: baseUrl, token: "pls_live_123", localTurns: [enriched], accounts });
      expect(pushedBatches).toHaveLength(2);
      expect(pushedBatches[1]![0]?.totalTokens).toBe(1_000);

      // Unchanged enriched turn does not re-push
      await client.syncNow({ url: baseUrl, token: "pls_live_123", localTurns: [enriched], accounts });
      expect(pushedBatches).toHaveLength(2);

      // Older server returning 404 on /v1/sync/peer-usage is tolerated gracefully
      peerStatus = 404;
      await client.syncNow({ url: baseUrl, token: "pls_live_123", localTurns: [enriched], accounts });
      expect(await client.getPeerAccountTurns()).toEqual([]);
    } finally {
      await new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      });
    }
  });
});
