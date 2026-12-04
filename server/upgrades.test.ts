import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { preferences } from "../shared/preferences";
import { findAccountByQuery } from "../client/commands";
import { ACCOUNT_METADATA_KEY, fallbackFamilies, type AccountView } from "../shared/model";
import { parseOpenCodexModelsResponse, parseOpenCodexUsageJsonl, parseOpenCodexUsageReportJson } from "../shared/opencodex";
import type { TurnRecord } from "../shared/time-model";
import { writeJsonAtomic } from "./json-file";
import { ProjectResolver } from "./project-resolver";
import { Service, checkLegacyPluginConflict } from "./service";
import { StateStore, newAccount } from "./state";
import { formatTimeCsv } from "./time-export";
import { TimeTracker, aggregateTimeReport } from "./time-tracker";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("P0-P2 plugin upgrades", () => {
  it("detects legacy paseo-accounts plugin conflict in config.json", async () => {
    const dir = await mkdtemp(join(tmpdir(), "paseo-conflict-"));
    tempDirs.push(dir);
    const cfg = join(dir, "config.json");

    await writeJsonAtomic(cfg, { plugins: { "paseo-accounts": { enabled: true }, "paseo-pulse": { enabled: true } } });
    expect(await checkLegacyPluginConflict(cfg)).toContain("paseo-accounts");

    await writeJsonAtomic(cfg, { plugins: { "paseo-accounts": { enabled: false }, "paseo-pulse": { enabled: true } } });
    expect(await checkLegacyPluginConflict(cfg)).toBeNull();
  });

  it("respects custom cross-provider fallback order", () => {
    expect(fallbackFamilies("agy", ["codex", "claude", "agy", "grok"])).toEqual(["codex", "claude", "grok"]);
    expect(fallbackFamilies("claude", ["grok", "codex"])).toEqual(["grok", "codex", "agy"]);
  });

  it("computes byModel, avgTurnMs, raw CSV model column, and per-workspace todaySummary with ledger cache", async () => {
    const dir = await mkdtemp(join(tmpdir(), "paseo-model-time-"));
    tempDirs.push(dir);
    const ledgerDir = () => join(dir, "time-ledger");
    const inflightPath = () => join(dir, "inflight.json");
    const base = Date.UTC(2026, 11, 1, 10, 0, 0);
    const min = 60_000;

    const tracker = new TimeTracker({ resolver: new ProjectResolver(), ledgerDir, inflightPath });
    await tracker.start(base);

    await tracker.onTurnStarted({
      agent: { id: "a1", workspaceId: "ws-alpha", provider: "claude", cwd: dir, background: false },
      turnId: "t1",
      family: "claude",
      model: "claude-opus-4-6",
      accountId: "claude-main",
      accountLabel: "rnd",
      nowMs: base,
    });
    await tracker.onTurnEnded({ agentId: "a1", outcome: "completed", nowMs: base + 6 * min });

    // Trigger ledger cache read, then append a second turn to verify cache invalidation.
    const firstReport = await tracker.report({ preset: "today" }, { nowMs: base + 10 * min, timeZone: "UTC" });
    expect(firstReport.totals.turnCount).toBe(1);

    await tracker.onTurnStarted({
      agent: { id: "a2", workspaceId: "ws-alpha", provider: "codex", cwd: dir, background: false },
      turnId: "t2",
      family: "codex",
      model: "gpt-5.4",
      accountId: "codex-main",
      accountLabel: "info",
      nowMs: base + 4 * min,
    });
    await tracker.onTurnEnded({ agentId: "a2", outcome: "completed", nowMs: base + 10 * min });

    const secondReport = await tracker.report({ preset: "today" }, { nowMs: base + 15 * min, timeZone: "UTC" });
    expect(secondReport.totals.turnCount).toBe(2);
    expect(secondReport.totals.activeTurnMs).toBe(12 * min);
    expect(secondReport.totals.wallClockMs).toBe(10 * min);
    expect(secondReport.totals.avgTurnMs).toBe(6 * min);
    expect(secondReport.byModel.map((m) => m.model).sort()).toEqual(["claude-opus-4-6", "gpt-5.4"]);

    const summary = await tracker.todaySummary(false, base + 15 * min, "UTC");
    expect(summary.byWorkspace["ws-alpha"]).toBe(10 * min);

    const records = await tracker.loadRecords({ preset: "today" }, base + 15 * min, "UTC");
    const rawCsv = formatTimeCsv(secondReport, records, "raw");
    expect(rawCsv.content).toContain("claude-opus-4-6");
    expect(rawCsv.content).toContain("gpt-5.4");

    await tracker.stop();
  });

  it("handles default model fallback cleanly in aggregateTimeReport", () => {
    const base = Date.UTC(2026, 11, 1, 8, 0, 0);
    const records: TurnRecord[] = [
      {
        id: "x1",
        projectId: "p1",
        projectName: "Demo",
        projectRoot: "/demo",
        workspaceId: "ws1",
        agentId: "a1",
        provider: "antigravity",
        family: "agy",
        model: null,
        accountId: "agy-main",
        accountLabel: "Antigravity CLI",
        startedAtMs: base,
        endedAtMs: base + 90_000,
        durationMs: 90_000,
        outcome: "completed",
        background: false,
      },
    ];
    const rep = aggregateTimeReport(records, { preset: "today" }, { nowMs: base + 120_000, timeZone: "UTC" });
    expect(rep.byModel[0]?.model).toBe("default");
    expect(rep.projects[0]?.avgTurnMs).toBe(90_000);
  });

  it("matches accounts by exact, prefix, and partial label/email in /account", () => {
    const mk = (id: string, label: string, email: string): AccountView => ({
      id,
      family: "claude",
      label,
      kind: "managed",
      email,
      plan: "ultra",
      organization: null,
      status: "ready",
      disabled: false,
      priority: "normal",
      isDefault: false,
      limitedUntil: null,
      limitKind: null,
      usage: null,
      forecast: null,
      trend: [],
      activeAgents: 0,
      folders: [],
    });
    const list = [mk("a1", "rnd", "rnd@example.com"), mk("a2", "info", "info@example.com")];
    expect(findAccountByQuery(list, "INFO")?.id).toBe("a2");
    expect(findAccountByQuery(list, "rn")?.id).toBe("a1");
    expect(findAccountByQuery(list, "info@example.com")?.id).toBe("a2");
    expect(findAccountByQuery(list, "example")?.id).toBeUndefined(); // ambiguous
  });

  it("pre-binds a new agent from draft composer metadata on session open", async () => {
    const dir = await mkdtemp(join(tmpdir(), "paseo-draft-bind-"));
    tempDirs.push(dir);
    const store = new StateStore(() => join(dir, "state.json"));
    const main = newAccount({ id: "claude-main", family: "claude", kind: "main", home: null, label: "rnd" });
    const secondary = newAccount({ id: "claude-info", family: "claude", kind: "managed", home: join(dir, "h2"), label: "info" });
    await store.update((draft) => {
      draft.accounts.push(main, secondary);
    });

    const stubAdapter = (family: "claude" | "codex" | "agy" | "grok") => ({
      family,
      portable: true,
      usageSpacingMs: 60_000,
      available: async () => ({ ok: true, detail: null }),
      prepareHome: async () => undefined,
      env: async (home: string | null) => (home ? { CLAUDE_CONFIG_DIR: home } : { CLAUDE_CONFIG_DIR: null }),
      identity: async () => ({ signedIn: true, email: null, plan: null, organization: null, identity: null }),
      usage: async () => ({ fetchedAt: new Date().toISOString(), windows: [], error: null, cached: false, resets: null, extra: null }),
      redeemReset: async () => ({ outcome: "none" as const, message: "", left: null }),
      login: async () => {
        throw new Error("unused");
      },
      logout: async () => undefined,
      detectLimit: () => null,
      detectSignOut: () => null,
    });

    const service = new Service(
      {
        claude: stubAdapter("claude"),
        codex: stubAdapter("codex"),
        agy: stubAdapter("agy"),
        grok: stubAdapter("grok"),
      },
      { store },
    );

    const fakePaseo = { config: { get: async () => ({ config: { providers: {} } }) } } as never;
    const opened = await service.onSessionOpen(
      {
        agentId: "new-agent-1",
        workspaceId: "ws-1",
        provider: "claude",
        cwd: dir,
        reason: "create",
        purpose: "interactive",
        title: "Draft chat",
        background: false,
        labels: {},
        metadata: { [ACCOUNT_METADATA_KEY]: "claude-info" },
        tools: [],
        env: {},
        mcpServers: {},
      },
      { paseo: fakePaseo, signal: new AbortController().signal },
    );

    expect(opened?.env.CLAUDE_CONFIG_DIR).toBe(join(dir, "h2"));
    const saved = await store.read();
    expect(saved.bindings["new-agent-1"]?.accountId).toBe("claude-info");
    expect(saved.bindings["new-agent-1"]?.source).toBe("user");

    // In OpenCodex gateway telemetry mode, onSessionOpen must NEVER inject CLI env vars.
    service.setPreferences(preferences.schema.parse({ operatingMode: "opencodex" }));
    const bypassed = await service.onSessionOpen(
      {
        agentId: "oc-agent-1",
        workspaceId: "ws-1",
        provider: "claude",
        cwd: dir,
        reason: "create",
        purpose: "interactive",
        title: "OpenCodex chat",
        background: false,
        labels: {},
        metadata: { [ACCOUNT_METADATA_KEY]: "claude-info" },
        tools: [],
        env: { ANTHROPIC_BASE_URL: "http://127.0.0.1:4141" },
        mcpServers: {},
      },
      { paseo: fakePaseo, signal: new AbortController().signal },
    );
    expect(bypassed).toBeUndefined();

    // When a remote OpenCodex router URL + API key are configured, inject gateway env without CLAUDE_CONFIG_DIR.
    service.setPreferences(
      preferences.schema.parse({
        operatingMode: "opencodex",
        opencodexUrl: "http://192.168.0.10:10100/",
        opencodexApiKey: "ocx-secret-test",
      }),
    );
    const routed = await service.onSessionOpen(
      {
        agentId: "oc-agent-2",
        workspaceId: "ws-1",
        provider: "claude",
        cwd: dir,
        reason: "create",
        purpose: "interactive",
        title: "Remote OpenCodex chat",
        background: false,
        labels: {},
        metadata: {},
        tools: [],
        env: {},
        mcpServers: {},
      },
      { paseo: fakePaseo, signal: new AbortController().signal },
    );
    expect(routed?.env.CLAUDE_CONFIG_DIR).toBeUndefined();
    expect(routed?.env.ANTHROPIC_BASE_URL).toBe("http://192.168.0.10:10100");
    expect(routed?.env.ANTHROPIC_AUTH_TOKEN).toBe("ocx-secret-test");

    // Multi-profile OpenCodex management: active profile overrides preference URL, and StateView never leaks apiKey.
    const created = await service.upsertOpenCodexProfile({
      name: "Staging Gateway",
      url: "https://ocx.internal.dev/v1/",
      apiKey: "ocx-profile-secret-xyz",
      activate: true,
    });
    expect(created.profile.url).toBe("https://ocx.internal.dev");
    expect(created.profile.hasApiKey).toBe(true);

    const viewPaseo = {
      config: { get: async () => ({ config: { providers: {} } }) },
      agents: { list: async () => ({ entries: [] }) },
    } as never;
    const view = await service.view(viewPaseo);
    expect(view.opencodexProfiles).toHaveLength(1);
    expect(view.activeOpencodexProfileId).toBe(created.profile.id);
    expect(JSON.stringify(view)).not.toContain("ocx-profile-secret-xyz");

    const profileRouted = await service.onSessionOpen(
      {
        agentId: "oc-agent-3",
        workspaceId: "ws-1",
        provider: "codex",
        cwd: dir,
        reason: "create",
        purpose: "interactive",
        title: "Profile OpenCodex chat",
        background: false,
        labels: {},
        metadata: {},
        tools: [],
        env: {},
        mcpServers: {},
      },
      { paseo: fakePaseo, signal: new AbortController().signal },
    );
    expect(profileRouted?.env.OPENAI_BASE_URL).toBe("https://ocx.internal.dev/v1");
    expect(profileRouted?.env.OPENAI_API_KEY).toBe("ocx-profile-secret-xyz");

    await service.setActiveOpenCodexProfile(null);
    await service.removeOpenCodexProfile(created.profile.id);
    const afterRemove = await service.view(viewPaseo);
    expect(afterRemove.opencodexProfiles).toHaveLength(0);
    expect(afterRemove.activeOpencodexProfileId).toBeNull();
  });

  it("parses OpenCodex usage.jsonl, ocx usage --json, and /v1/models payloads", () => {
    const now = Date.parse("2026-12-04T12:00:00.000Z");
    const rawJsonl = [
      JSON.stringify({
        requestId: "r1",
        client: "codex_cli",
        timestamp: now - 60_000,
        provider: "openai",
        servedModel: "gpt-6.2-astra",
        status: 200,
        durationMs: 25_000,
        firstOutputMs: 2_500,
        totalTokens: 20_000,
        usage: { inputTokens: 19_000, outputTokens: 1_000, cachedInputTokens: 15_200, reasoningOutputTokens: 200 },
      }),
      JSON.stringify({
        requestId: "r2",
        client: "claude_code",
        timestamp: now - 30_000,
        provider: "anthropic",
        model: "claude-sonnet-4-5",
        status: 503,
        durationMs: 4_000,
        usage: { inputTokens: 1_000, outputTokens: 0, cachedInputTokens: 0 },
      }),
    ].join("\n");

    const parsed = parseOpenCodexUsageJsonl(rawJsonl, { range: "7d", nowMs: now, timeZone: "UTC" });
    expect(parsed.rawEntries).toBe(2);
    expect(parsed.turns).toHaveLength(2);
    expect(parsed.turns[0]!.family).toBe("codex");
    expect(parsed.turns[1]!.family).toBe("claude");
    expect(parsed.turns[1]!.outcome).toBe("failed");
    expect(parsed.summary.requests).toBe(2);
    expect(parsed.summary.failedRequests).toBe(1);
    expect(parsed.summary.totalTokens).toBe(21_000);
    expect(parsed.summary.cacheHitRatePct).toBe(76);
    expect(parsed.summary.avgTtftMs).toBe(2500);

    const reportJson = parseOpenCodexUsageReportJson({
      range: "30d",
      generatedAt: now,
      summary: { requests: 10, inputTokens: 50_000, outputTokens: 5_000, cachedInputTokens: 40_000, totalTokens: 55_000, estimatedCostUsd: 0.42 },
      models: [{ provider: "openai", model: "gpt-6.2-astra", requests: 10, inputTokens: 50_000, outputTokens: 5_000, cachedInputTokens: 40_000, totalTokens: 55_000, cacheHitRate: 0.8, throughputTokensPerSec: 34.5 }],
    });
    expect(reportJson?.cacheHitRatePct).toBe(80);
    expect(reportJson?.estimatedCostUsd).toBe(0.42);
    expect(reportJson?.models[0]?.throughputTps).toBe(34.5);

    const models = parseOpenCodexModelsResponse({ data: [{ id: "gpt-6.2-astra", owned_by: "openai" }, { id: "claude-sonnet-4-5", owned_by: "anthropic" }] });
    expect(models.map((m) => m.id)).toEqual(["claude-sonnet-4-5", "gpt-6.2-astra"]);
  });
});
