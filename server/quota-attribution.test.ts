import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PluginHandlerContext, PluginHookAgent } from "@getpaseo/plugin/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Family, OpenCodexTelemetryProvider } from "../shared/model";
import type { TurnRecord } from "../shared/time-model";
import type { FamilyAdapter } from "./adapters/adapter";
import { ProjectResolver } from "./project-resolver";
import {
  computeMachineWindowQuota,
  loadQuotaAttribution,
  openCodexProviderToFamily,
  quotaWindowBounds,
  recordQuotaSnapshot,
  seedCycleFromHistory,
  summarizeTurnsForWindow,
  type QuotaAttributionMap,
} from "./quota-attribution";
import { Service } from "./service";
import { StateStore } from "./state";
import { computeSyncAccountKey } from "./sync-client";
import { TimeTracker } from "./time-tracker";

type PaseoApi = PluginHandlerContext["paseo"];

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "paseo-quota-attr-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  vi.useRealTimers();
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function makeTurn(overrides: Partial<TurnRecord> = {}): TurnRecord {
  return {
    id: "turn-1",
    projectId: "proj-alpha",
    projectName: "Alpha",
    projectRoot: "/work/alpha",
    workspaceId: "ws-alpha",
    agentId: "agent-1",
    provider: "claude",
    family: "claude",
    model: "claude-opus-4-6",
    accountId: "claude-main",
    accountLabel: "Main Claude",
    startedAtMs: Date.UTC(2026, 11, 11, 10, 0, 0),
    endedAtMs: Date.UTC(2026, 11, 11, 10, 10, 0),
    durationMs: 600_000,
    outcome: "completed",
    background: false,
    ...overrides,
  };
}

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

describe("quotaWindowBounds & openCodexProviderToFamily", () => {
  it("resolves 5h, 7d, 30d, and missing resetsAt bounds accurately", () => {
    const now = Date.UTC(2026, 11, 11, 12, 0, 0);

    const w5h = quotaWindowBounds(
      { id: "five_hour", label: "5-hour", resetsAt: new Date(now + 2 * 3_600_000).toISOString() },
      now,
    );
    expect(w5h.lengthMs).toBe(5 * 3_600_000);
    expect(w5h.endMs).toBe(now + 2 * 3_600_000);
    expect(w5h.startMs).toBe(now - 3 * 3_600_000);

    const w7d = quotaWindowBounds(
      { id: "seven_day", label: "Weekly", resetsAt: new Date(now + 3 * 86_400_000).toISOString() },
      now,
    );
    expect(w7d.lengthMs).toBe(7 * 86_400_000);
    expect(w7d.startMs).toBe(now - 4 * 86_400_000);

    const w30d = quotaWindowBounds({ id: "monthly", label: "30d limit", resetsAt: null }, now);
    expect(w30d.lengthMs).toBe(30 * 86_400_000);
    expect(w30d.startMs).toBe(now - 30 * 86_400_000);
    expect(w30d.endMs).toBe(now);

    expect(openCodexProviderToFamily("anthropic")).toBe("claude");
    expect(openCodexProviderToFamily("chatgpt")).toBe("codex");
    expect(openCodexProviderToFamily("antigravity")).toBe("agy");
    expect(openCodexProviderToFamily("xai")).toBe("grok");
    expect(openCodexProviderToFamily("unknown-custom")).toBeNull();
  });
});

describe("summarizeTurnsForWindow", () => {
  it("scopes turns by account, model sub-window, and clips proportionally at window start", () => {
    const startMs = Date.UTC(2026, 11, 11, 10, 0, 0);
    const endMs = Date.UTC(2026, 11, 11, 15, 0, 0);

    const turns: TurnRecord[] = [
      // Half before window, half inside window -> 50% weight (5m, 1000 actual, 2500 total)
      makeTurn({
        id: "t-clip",
        family: "claude",
        model: "claude-sonnet-4-6",
        accountId: "claude-main",
        startedAtMs: startMs - 5 * 60_000,
        endedAtMs: startMs + 5 * 60_000,
        durationMs: 10 * 60_000,
        inputTokens: 1_600,
        outputTokens: 400,
        cacheReadTokens: 3_000,
        totalTokens: 5_000,
      }),
      // Managed account turn (must not be counted in claude-main)
      makeTurn({
        id: "t-other-acc",
        family: "claude",
        model: "claude-sonnet-4-6",
        accountId: "claude-work",
        startedAtMs: startMs + 10 * 60_000,
        endedAtMs: startMs + 20 * 60_000,
        durationMs: 10 * 60_000,
        inputTokens: 9_000,
        outputTokens: 1_000,
        totalTokens: 10_000,
      }),
      // Agy gemini vs 3p model turns
      makeTurn({
        id: "t-agy-gem",
        family: "agy",
        model: "gemini-3-pro",
        accountId: null,
        startedAtMs: startMs + 30 * 60_000,
        endedAtMs: startMs + 40 * 60_000,
        durationMs: 10 * 60_000,
        inputTokens: 500,
        outputTokens: 500,
        totalTokens: 1_000,
      }),
      makeTurn({
        id: "t-agy-3p",
        family: "agy",
        model: "claude-opus-4-6",
        accountId: null,
        startedAtMs: startMs + 45 * 60_000,
        endedAtMs: startMs + 55 * 60_000,
        durationMs: 10 * 60_000,
        inputTokens: 1_200,
        outputTokens: 300,
        totalTokens: 1_500,
      }),
    ];

    const claudeMainSonnet = summarizeTurnsForWindow(turns, {
      family: "claude",
      accountId: "claude-main",
      accountKind: "main",
      windowId: "seven_day_sonnet",
      windowLabel: "Sonnet",
      startMs,
      endMs,
    });
    expect(claudeMainSonnet.turnCount).toBe(1);
    expect(claudeMainSonnet.wallClockMs).toBe(5 * 60_000);
    expect(claudeMainSonnet.actualTokens).toBe(1_000);
    expect(claudeMainSonnet.totalTokens).toBe(2_500);

    const agy3p = summarizeTurnsForWindow(turns, {
      family: "agy",
      accountId: "agy-main",
      accountKind: "main",
      singleAccountInFamily: true,
      windowId: "3p-weekly",
      windowLabel: "Claude and GPT · Weekly",
      startMs,
      endMs,
    });
    expect(agy3p.turnCount).toBe(1);
    expect(agy3p.actualTokens).toBe(1_500);

    const agyGem = summarizeTurnsForWindow(turns, {
      family: "agy",
      accountId: "agy-main",
      accountKind: "main",
      singleAccountInFamily: true,
      windowId: "gemini-weekly",
      windowLabel: "Gemini · Weekly",
      startMs,
      endMs,
    });
    expect(agyGem.turnCount).toBe(1);
    expect(agyGem.actualTokens).toBe(1_000);
  });
});

describe("computeMachineWindowQuota & snapshot tracking", () => {
  it("computes all five attribution tiers honestly", () => {
    const emptyMetrics = {
      wallClockMs: 0,
      activeTurnMs: 0,
      turnCount: 0,
      actualTokens: 0,
      totalTokens: 0,
      estimatedCostUsd: 0,
    };
    const localActive = {
      wallClockMs: 1_200_000,
      activeTurnMs: 1_200_000,
      turnCount: 4,
      actualTokens: 3_000,
      totalTokens: 18_000,
      estimatedCostUsd: 0.25,
    };

    // Tier 1: none (idle local turns === 0 even if external usage is 40%)
    const idleQuota = computeMachineWindowQuota({
      window: { usedPercent: 40 },
      localMetrics: emptyMetrics,
    });
    expect(idleQuota.basis).toBe("none");
    expect(idleQuota.usedPercent).toBe(0);
    expect(idleQuota.shareOfUsedPct).toBe(0);

    // Tier 2: gateway_share (OpenCodex gateway denominator)
    const gwProv: OpenCodexTelemetryProvider = {
      provider: "anthropic",
      requests: 12,
      failedRequests: 0,
      totalTokens: 60_000,
      inputTokens: 8_000,
      outputTokens: 2_000,
      cachedInputTokens: 50_000,
      cacheHitRatePct: 80,
      avgTtftMs: null,
      avgDurationMs: null,
      throughputTps: null,
      estimatedCostUsd: 1.0,
      sharePct: 100,
      modelCount: 1,
    };
    const gwQuota = computeMachineWindowQuota({
      window: { usedPercent: 60 },
      localMetrics: localActive,
      gatewaySummary: gwProv,
    });
    expect(gwQuota.basis).toBe("gateway_share");
    expect(gwQuota.usedPercent).toBe(15); // 0.25 / 1.00 = 25% of 60% = 15%
    expect(gwQuota.shareOfUsedPct).toBe(25);

    // Tier 3: synced_devices (Pulse Sync remote device denominator)
    const syncedQuota = computeMachineWindowQuota({
      window: { usedPercent: 80 },
      localMetrics: localActive,
      remoteMetrics: {
        wallClockMs: 2_400_000,
        activeTurnMs: 2_400_000,
        turnCount: 6,
        actualTokens: 9_000,
        totalTokens: 40_000,
        estimatedCostUsd: 0.75,
      },
    });
    expect(syncedQuota.basis).toBe("synced_devices");
    expect(syncedQuota.usedPercent).toBe(20); // 0.25 / (0.25 + 0.75) = 25% of 80% = 20%
    expect(syncedQuota.shareOfUsedPct).toBe(25);

    // Tier 4 & 5: tracked_delta (full cycle vs partial post-baseline)
    const partialTracked = computeMachineWindowQuota({
      window: { usedPercent: 52 },
      localMetrics: localActive,
      cycleState: {
        cycleStartMs: 1_000,
        resetsAt: null,
        baselinePercent: 40,
        localDeltaPercent: 12,
        externalDeltaPercent: 0,
        lastUsedPercent: 52,
        lastObservedAtMs: 2_000,
      },
    });
    expect(partialTracked.basis).toBe("tracked_delta");
    expect(partialTracked.isPartialSinceTracking).toBe(true);
    expect(partialTracked.baselinePercent).toBe(40);
    expect(partialTracked.usedPercent).toBe(12);

    const fullTracked = computeMachineWindowQuota({
      window: { usedPercent: 30 },
      localMetrics: localActive,
      cycleState: {
        cycleStartMs: 1_000,
        resetsAt: null,
        baselinePercent: 0,
        localDeltaPercent: 18,
        externalDeltaPercent: 12,
        lastUsedPercent: 30,
        lastObservedAtMs: 2_000,
      },
    });
    expect(fullTracked.basis).toBe("tracked_delta");
    expect(fullTracked.isPartialSinceTracking).toBe(false);
    expect(fullTracked.usedPercent).toBe(18);
    expect(fullTracked.shareOfUsedPct).toBe(60);

    // Tier 6: local_only fallback mid-cycle with 1 baseline sample
    const localOnly = computeMachineWindowQuota({
      window: { usedPercent: 84 },
      localMetrics: localActive,
      cycleState: {
        cycleStartMs: 1_000,
        resetsAt: null,
        baselinePercent: 84,
        localDeltaPercent: 0,
        externalDeltaPercent: 0,
        lastUsedPercent: 84,
        lastObservedAtMs: 2_000,
      },
    });
    expect(localOnly.basis).toBe("local_only");
    expect(localOnly.usedPercent).toBeNull();
  });

  it("records external jumps while idle, local jumps while active, and resets cleanly on cycle turnover", () => {
    const t0 = Date.UTC(2026, 11, 11, 8, 0, 0);
    const resetsAt1 = new Date(t0 + 6 * 86_400_000).toISOString();
    const map: QuotaAttributionMap = {};
    const target = { family: "claude" as const, accountId: "claude-main", accountKind: "main" as const };
    const bounds1 = { startMs: t0 - 86_400_000, endMs: Date.parse(resetsAt1) };

    // Poll 1: seeded at 20% with prior local activity -> baseline 20%
    const priorTurn = makeTurn({
      id: "t-prior",
      startedAtMs: t0 - 600_000,
      endedAtMs: t0 - 300_000,
      durationMs: 300_000,
    });
    recordQuotaSnapshot(map, {
      key: "claude-main::seven_day",
      window: { id: "seven_day", label: "Weekly", usedPercent: 20, resetsAt: resetsAt1 },
      bounds: bounds1,
      historySamples: [],
      localTurns: [priorTurn],
      remoteTurns: [],
      target,
      nowMs: t0,
    });
    expect(map["claude-main::seven_day"]!.baselinePercent).toBe(20);

    // Poll 2 (1h later): +10% while NO local turns ran -> externalDeltaPercent += 10
    const t1 = t0 + 3_600_000;
    recordQuotaSnapshot(map, {
      key: "claude-main::seven_day",
      window: { id: "seven_day", label: "Weekly", usedPercent: 30, resetsAt: resetsAt1 },
      bounds: bounds1,
      historySamples: [],
      localTurns: [priorTurn],
      remoteTurns: [],
      target,
      nowMs: t1,
    });
    expect(map["claude-main::seven_day"]!.externalDeltaPercent).toBe(10);
    expect(map["claude-main::seven_day"]!.localDeltaPercent).toBe(0);

    // Poll 3 (2h later): local turn ran -> +5% goes to localDeltaPercent
    const t2 = t1 + 3_600_000;
    const activeTurn = makeTurn({
      id: "t-local-2",
      startedAtMs: t1 + 600_000,
      endedAtMs: t1 + 1_200_000,
      durationMs: 600_000,
    });
    recordQuotaSnapshot(map, {
      key: "claude-main::seven_day",
      window: { id: "seven_day", label: "Weekly", usedPercent: 35, resetsAt: resetsAt1 },
      bounds: bounds1,
      historySamples: [],
      localTurns: [priorTurn, activeTurn],
      remoteTurns: [],
      target,
      nowMs: t2,
    });
    expect(map["claude-main::seven_day"]!.localDeltaPercent).toBe(5);

    // Cycle resets -> resetsAt moves forward 7 days and usedPercent drops to 8% right after a fresh local turn
    const tReset = t2 + 86_400_000;
    const resetsAt2 = new Date(tReset + 7 * 86_400_000).toISOString();
    const freshTurn = makeTurn({
      id: "t-fresh",
      startedAtMs: tReset - 300_000,
      endedAtMs: tReset - 60_000,
      durationMs: 240_000,
    });
    recordQuotaSnapshot(map, {
      key: "claude-main::seven_day",
      window: { id: "seven_day", label: "Weekly", usedPercent: 8, resetsAt: resetsAt2 },
      bounds: { startMs: tReset - 600_000, endMs: Date.parse(resetsAt2) },
      historySamples: [],
      localTurns: [freshTurn],
      remoteTurns: [],
      target,
      nowMs: tReset,
    });
    expect(map["claude-main::seven_day"]!.baselinePercent).toBe(0);
    expect(map["claude-main::seven_day"]!.localDeltaPercent).toBe(8);
    expect(map["claude-main::seven_day"]!.externalDeltaPercent).toBe(0);

    // Seed from existing history samples
    const seeded = seedCycleFromHistory({
      window: { id: "seven_day", label: "Weekly", usedPercent: 25, resetsAt: resetsAt1 },
      bounds: bounds1,
      historySamples: [
        [t0 - 1_200_000, 10], // external start before first sample (priorTurn ran at t0-600s, AFTER t0-1200s!)
        [t0, 25], // overlapped with priorTurn
      ],
      localTurns: [priorTurn],
      remoteTurns: [],
      target,
      nowMs: t0,
    });
    expect(seeded.baselinePercent).toBe(0);
    expect(seeded.externalDeltaPercent).toBe(10);
    expect(seeded.localDeltaPercent).toBe(15);
  });
});

describe("Service.view end-to-end quota attribution", () => {
  it("enriches account usage windows with machine contribution across active and idle accounts", async () => {
    const dir = await makeTempDir();
    const nowMs = Date.UTC(2026, 11, 11, 10, 0, 0);
    vi.useFakeTimers();
    vi.setSystemTime(nowMs);

    const store = new StateStore(() => join(dir, "state.json"));
    const resetsAt = new Date(nowMs + 5 * 86_400_000).toISOString();

    let claudePct = 20;
    const claudeAdapter: FamilyAdapter = {
      ...stubAdapter("claude"),
      usage: async (home) => ({
        fetchedAt: new Date().toISOString(),
        windows: [{ id: "seven_day", label: "Weekly", usedPercent: home ? 15 : claudePct, resetsAt }],
        error: null,
        cached: false,
        resets: null,
        extra: null,
      }),
    };

    const resolver = new ProjectResolver();
    const tracker = new TimeTracker({
      resolver,
      ledgerDir: () => join(dir, "ledger"),
      inflightPath: () => join(dir, "inflight.json"),
    });
    const attrPath = () => join(dir, "quota-attribution.json");

    const service = new Service(
      { claude: claudeAdapter, codex: stubAdapter("codex"), agy: stubAdapter("agy"), grok: stubAdapter("grok") },
      { store, timeTracker: tracker, quotaAttributionPath: attrPath },
    );

    const fakePaseo = {
      config: { get: async () => ({ config: { providers: {} } }) },
      workspaces: { list: async () => ({ entries: [] }) },
      projects: { list: async () => ({ entries: [] }) },
      agents: {
        list: async () => ({ entries: [] }),
        ref: () => ({ refresh: async () => ({ agent: { model: "claude-sonnet-4-6" } }), timeline: { refetch: async () => ({ entries: [] }) } }),
      },
    } as unknown as PaseoApi;

    // Seed main & managed claude accounts in isolated test store (skip service.start() to avoid touching ~/.paseo)
    await store.update((draft) => {
      draft.accounts.push(
        {
          id: "claude-main",
          family: "claude",
          label: "Main",
          autoLabel: false,
          kind: "main",
          home: null,
          email: null,
          plan: null,
          organization: null,
          identity: null,
          signedIn: true,
          disabled: false,
          priority: "normal",
          limitedUntil: null,
          limitKind: null,
          limitedAt: null,
          createdAt: new Date(nowMs).toISOString(),
        },
        {
          id: "claude-work",
          family: "claude",
          label: "Work",
          autoLabel: false,
          kind: "managed",
          home: join(dir, "h-work"),
          email: null,
          plan: null,
          organization: null,
          identity: null,
          signedIn: true,
          disabled: false,
          priority: "normal",
          limitedUntil: null,
          limitKind: null,
          limitedAt: null,
          createdAt: new Date(nowMs).toISOString(),
        },
      );
    });

    // Run a turn on claude-main before first poll
    const hookCtx = { paseo: fakePaseo, signal: new AbortController().signal };
    const ag: PluginHookAgent = {
      id: "ag-1",
      workspaceId: null,
      parentAgentId: null,
      provider: "claude",
      cwd: dir,
      title: "Task",
      background: false,
      metadata: {},
    };
    vi.setSystemTime(nowMs - 600_000);
    await service.onTurnStarted(ag, "turn-1", hookCtx);
    vi.setSystemTime(nowMs - 300_000);
    await service.onTurnEnded(ag, "turn-1", { kind: "completed" }, hookCtx);
    vi.setSystemTime(nowMs);

    // Poll 1: claude-main 20% (baseline 20%), claude-work 15% (0 local turns -> basis "none", 0%)
    await service.refreshUsageExplicit({ accountId: "claude-main" });
    await service.refreshUsageExplicit({ accountId: "claude-work" });

    // Run another turn and poll 2 (+10% -> 30%)
    const tLater = nowMs + 120_000;
    vi.setSystemTime(nowMs + 30_000);
    await service.onTurnStarted(ag, "turn-2", hookCtx);
    vi.setSystemTime(nowMs + 90_000);
    await service.onTurnEnded(ag, "turn-2", { kind: "completed" }, hookCtx);
    vi.setSystemTime(tLater);
    claudePct = 30;
    await service.refreshUsageExplicit({ accountId: "claude-main" });

    const view = await service.view(fakePaseo);
    const mainAcc = view.accounts.find((a) => a.id === "claude-main")!;
    const workAcc = view.accounts.find((a) => a.id === "claude-work")!;

    expect(workAcc.usage?.windows[0]?.machine?.basis).toBe("none");
    expect(workAcc.usage?.windows[0]?.machine?.usedPercent).toBe(0);

    const mainMach = mainAcc.usage?.windows[0]?.machine!;
    expect(mainMach.basis).toBe("tracked_delta");
    expect(mainMach.isPartialSinceTracking).toBe(true);
    expect(mainMach.baselinePercent).toBe(20);
    expect(mainMach.usedPercent).toBe(10);
    expect(mainMach.localTurnCount).toBe(2);
    expect(mainMach.localWallClockMs).toBe(360_000);

    const saved = await loadQuotaAttribution(attrPath);
    expect(saved["claude-main::seven_day"]?.localDeltaPercent).toBe(10);
    expect(saved["claude-main::seven_day"]?.baselinePercent).toBe(20);
  });

  it("attributes multi-account cross-machine synced_devices turns strictly by accountKey without cross-contamination", () => {
    const startMs = Date.UTC(2026, 11, 11, 10, 0, 0);
    const endMs = Date.UTC(2026, 11, 11, 15, 0, 0);

    const rndKey = computeSyncAccountKey({ family: "claude", identity: "org-rnd|rnd@syntherixs.ai" })!;
    const infoKey = computeSyncAccountKey({ family: "claude", identity: "org-info|info@syntherixs.ai" })!;

    const localTurns: TurnRecord[] = [
      makeTurn({
        id: "local-rnd",
        accountId: "claude-main",
        accountLabel: "rnd",
        startedAtMs: startMs + 60_000,
        endedAtMs: startMs + 120_000,
        durationMs: 60_000,
        inputTokens: 1_000,
        outputTokens: 0,
        totalTokens: 1_000,
        estimatedCostUsd: 0.2,
      }),
      makeTurn({
        id: "local-info",
        accountId: "claude-2cc",
        accountLabel: "info",
        startedAtMs: startMs + 180_000,
        endedAtMs: startMs + 240_000,
        durationMs: 60_000,
        inputTokens: 2_000,
        outputTokens: 0,
        totalTokens: 2_000,
        estimatedCostUsd: 0.3,
      }),
    ];

    const remoteAndPeerTurns: TurnRecord[] = [
      makeTurn({
        id: "remote-rnd-other-mac",
        agentId: "remote:dev-2",
        accountId: null,
        accountLabel: "Linux",
        accountKey: rndKey,
        startedAtMs: startMs + 300_000,
        endedAtMs: startMs + 360_000,
        durationMs: 60_000,
        inputTokens: 4_000,
        outputTokens: 0,
        totalTokens: 4_000,
        estimatedCostUsd: 0.8,
      }),
      makeTurn({
        id: "peer-info-teammate",
        agentId: "peer:shared",
        accountId: null,
        accountLabel: null,
        accountKey: infoKey,
        startedAtMs: startMs + 400_000,
        endedAtMs: startMs + 460_000,
        durationMs: 60_000,
        inputTokens: 3_000,
        outputTokens: 0,
        totalTokens: 3_000,
        estimatedCostUsd: 0.7,
      }),
    ];

    const rndTarget = {
      family: "claude" as const,
      accountId: "claude-main",
      accountKey: rndKey,
      accountKind: "main" as const,
      singleAccountInFamily: false,
      startMs,
      endMs,
    };
    const infoTarget = {
      family: "claude" as const,
      accountId: "claude-2cc",
      accountKey: infoKey,
      accountKind: "managed" as const,
      singleAccountInFamily: false,
      startMs,
      endMs,
    };

    const rndLocal = summarizeTurnsForWindow(localTurns, rndTarget);
    const rndRemote = summarizeTurnsForWindow(remoteAndPeerTurns, rndTarget);
    expect(rndLocal.estimatedCostUsd).toBe(0.2);
    expect(rndRemote.estimatedCostUsd).toBe(0.8);
    const rndQuota = computeMachineWindowQuota({
      window: { usedPercent: 50 },
      localMetrics: rndLocal,
      remoteMetrics: rndRemote,
    });
    expect(rndQuota.basis).toBe("synced_devices");
    expect(rndQuota.shareOfUsedPct).toBe(20); // 0.2 / (0.2 + 0.8)
    expect(rndQuota.usedPercent).toBe(10); // 20% of 50%

    const infoLocal = summarizeTurnsForWindow(localTurns, infoTarget);
    const infoRemote = summarizeTurnsForWindow(remoteAndPeerTurns, infoTarget);
    expect(infoLocal.estimatedCostUsd).toBe(0.3);
    expect(infoRemote.estimatedCostUsd).toBe(0.7);
    const infoQuota = computeMachineWindowQuota({
      window: { usedPercent: 40 },
      localMetrics: infoLocal,
      remoteMetrics: infoRemote,
    });
    expect(infoQuota.basis).toBe("synced_devices");
    expect(infoQuota.shareOfUsedPct).toBe(30); // 0.3 / (0.3 + 0.7)
    expect(infoQuota.usedPercent).toBe(12); // 30% of 40%
  });
});
