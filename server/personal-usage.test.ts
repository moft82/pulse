import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PluginHandlerContext, PluginHookAgent } from "@getpaseo/plugin/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Family } from "../shared/model";
import type { TurnRecord } from "../shared/time-model";
import type { FamilyAdapter } from "./adapters/adapter";
import {
  LocalSessionScanner,
  mergeLocalSessionTurns,
  parseClaudeSessionJsonl,
  parseCodexSessionJsonl,
} from "./local-session-scanner";
import { ProjectResolver } from "./project-resolver";
import { Service } from "./service";
import { StateStore } from "./state";
import {
  TimeTracker,
  aggregateTimeReport,
  resolveTimeRange,
  splitIntervalByLocalHour,
  summarizeDayAndWeek,
} from "./time-tracker";

type PaseoApi = PluginHandlerContext["paseo"];

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "paseo-personal-usage-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  vi.useRealTimers();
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
    startedAtMs: Date.UTC(2026, 11, 11, 1, 0, 0),
    endedAtMs: Date.UTC(2026, 11, 11, 1, 10, 0),
    durationMs: 600_000,
    outcome: "completed",
    background: false,
    ...overrides,
  };
}

describe("resolveTimeRange calendar week", () => {
  it("computes Monday–today bounds for Monday, Friday, and Sunday across UTC and Asia/Seoul", () => {
    // Monday 2026-12-07 10:00 UTC
    const mon = resolveTimeRange({ preset: "week" }, Date.UTC(2026, 11, 7, 10, 0, 0), "UTC");
    expect(mon.fromDate).toBe("2026-12-07");
    expect(mon.toDate).toBe("2026-12-07");
    expect(mon.periodDays).toBe(1);

    // Friday 2026-12-11 10:00 KST (UTC+9 -> 2026-12-11T01:00:00Z)
    const friKst = resolveTimeRange({ preset: "week" }, Date.UTC(2026, 11, 11, 1, 0, 0), "Asia/Seoul");
    expect(friKst.fromDate).toBe("2026-12-07");
    expect(friKst.toDate).toBe("2026-12-11");
    expect(friKst.periodDays).toBe(5);
    expect(friKst.fromMs).toBe(Date.UTC(2026, 11, 6, 15, 0, 0));

    // Sunday 2026-12-13 23:00 UTC -> week starts Monday 2026-12-07
    const sun = resolveTimeRange({ preset: "week" }, Date.UTC(2026, 11, 13, 23, 0, 0), "UTC");
    expect(sun.fromDate).toBe("2026-12-07");
    expect(sun.toDate).toBe("2026-12-13");
    expect(sun.periodDays).toBe(7);

    // Early Monday in KST when UTC is still Sunday night: 2026-12-14 01:00 KST = 2026-12-13 16:00 UTC
    const monNightKst = resolveTimeRange({ preset: "week" }, Date.UTC(2026, 11, 13, 16, 0, 0), "Asia/Seoul");
    expect(monNightKst.fromDate).toBe("2026-12-14");
    expect(monNightKst.toDate).toBe("2026-12-14");
    expect(monNightKst.periodDays).toBe(1);
  });
});

describe("splitIntervalByLocalHour", () => {
  it("splits intra-hour, hour-crossing, midnight-crossing, and half-hour timezone intervals accurately", () => {
    const intra = splitIntervalByLocalHour(Date.UTC(2026, 11, 11, 5, 10, 0), Date.UTC(2026, 11, 11, 5, 35, 0), "UTC");
    expect(intra).toHaveLength(1);
    expect(intra[0]!.hour).toBe(5);
    expect(intra[0]!.hourKey).toBe("2026-12-11T05");
    expect(intra[0]!.endMs - intra[0]!.startMs).toBe(25 * 60_000);

    // Midnight crossing in UTC: 23:50 -> 00:15
    const crossMid = splitIntervalByLocalHour(Date.UTC(2026, 11, 10, 23, 50, 0), Date.UTC(2026, 11, 11, 0, 15, 0), "UTC");
    expect(crossMid).toHaveLength(2);
    expect(crossMid[0]).toMatchObject({ date: "2026-12-10", hour: 23, hourKey: "2026-12-10T23" });
    expect(crossMid[0]!.endMs - crossMid[0]!.startMs).toBe(10 * 60_000);
    expect(crossMid[1]).toMatchObject({ date: "2026-12-11", hour: 0, hourKey: "2026-12-11T00" });
    expect(crossMid[1]!.endMs - crossMid[1]!.startMs).toBe(15 * 60_000);

    // Half-hour timezone Asia/Kolkata (UTC+5:30): 18:15 UTC = 23:45 IST -> 18:45 UTC = 00:15 IST next day
    const ist = splitIntervalByLocalHour(Date.UTC(2026, 11, 10, 18, 15, 0), Date.UTC(2026, 11, 10, 18, 45, 0), "Asia/Kolkata");
    expect(ist).toHaveLength(2);
    expect(ist[0]).toMatchObject({ date: "2026-12-10", hour: 23, hourKey: "2026-12-10T23" });
    expect(ist[0]!.endMs - ist[0]!.startMs).toBe(15 * 60_000);
    expect(ist[1]).toMatchObject({ date: "2026-12-11", hour: 0, hourKey: "2026-12-11T00" });
    expect(ist[1]!.endMs - ist[1]!.startMs).toBe(15 * 60_000);
  });
});

describe("aggregateTimeReport actual tokens and hourly breakdowns", () => {
  it("computes actualTokens excl. cache, cachedTokens, 24h byHour with dedup wallClockMs, recentHours, and day/week summary", () => {
    const emptyRep = aggregateTimeReport([], { preset: "week" }, { nowMs: Date.UTC(2026, 11, 11, 12, 0, 0), timeZone: "UTC" });
    expect(emptyRep.byHour).toEqual([]);
    expect(emptyRep.recentHours).toEqual([]);
    expect(emptyRep.totals.actualTokens).toBe(0);

    // Overlapping concurrent turns inside 10:00–10:15 UTC on 2026-12-11 (Friday)
    // Turn A: 10:00..10:10 (10m), in 1k + out 2k + cacheRead 10k + cacheWrite 5k => actual 3k, cached 15k, total 18k
    // Turn B: 10:05..10:15 (10m), in 2k + out 1k + cacheRead 0 => actual 3k, cached 0, total 3k
    const tA = makeTurn({
      id: "t-a",
      agentId: "a1",
      startedAtMs: Date.UTC(2026, 11, 11, 10, 0, 0),
      endedAtMs: Date.UTC(2026, 11, 11, 10, 10, 0),
      durationMs: 10 * 60_000,
      inputTokens: 1_000,
      outputTokens: 2_000,
      cacheReadTokens: 10_000,
      cacheWriteTokens: 5_000,
      totalTokens: 18_000,
      estimatedCostUsd: 0.12,
    });
    const tB = makeTurn({
      id: "t-b",
      agentId: "a2",
      startedAtMs: Date.UTC(2026, 11, 11, 10, 5, 0),
      endedAtMs: Date.UTC(2026, 11, 11, 10, 15, 0),
      durationMs: 10 * 60_000,
      inputTokens: 2_000,
      outputTokens: 1_000,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      totalTokens: 3_000,
      estimatedCostUsd: 0.04,
    });
    // Earlier this week (Wednesday 2026-12-09 09:00..09:20)
    const tWed = makeTurn({
      id: "t-wed",
      agentId: "a3",
      startedAtMs: Date.UTC(2026, 11, 9, 9, 0, 0),
      endedAtMs: Date.UTC(2026, 11, 9, 9, 20, 0),
      durationMs: 20 * 60_000,
      inputTokens: 4_000,
      outputTokens: 1_000,
      cacheReadTokens: 20_000,
      totalTokens: 25_000,
      estimatedCostUsd: 0.2,
    });

    const nowMs = Date.UTC(2026, 11, 11, 14, 30, 0);
    const weekRep = aggregateTimeReport([tWed, tA, tB], { preset: "week" }, { nowMs, timeZone: "UTC" });

    expect(weekRep.range.from).toBe("2026-12-07");
    expect(weekRep.range.to).toBe("2026-12-11");
    expect(weekRep.totals.actualTokens).toBe(11_000);
    expect(weekRep.totals.cachedTokens).toBe(35_000);
    expect(weekRep.totals.totalTokens).toBe(46_000);
    expect(weekRep.totals.wallClockMs).toBe(35 * 60_000);
    expect(weekRep.totals.activeTurnMs).toBe(40 * 60_000);
    expect(weekRep.projects[0]!.actualTokens).toBe(11_000);
    expect(weekRep.byModel[0]!.cachedTokens).toBe(35_000);
    expect(weekRep.byDay.find((d) => d.date === "2026-12-11")?.actualTokens).toBe(6_000);

    expect(weekRep.byHour).toHaveLength(24);
    const h10 = weekRep.byHour![10]!;
    expect(h10.hour).toBe(10);
    expect(h10.wallClockMs).toBe(15 * 60_000);
    expect(h10.activeTurnMs).toBe(20 * 60_000);
    expect(h10.turnCount).toBe(2);
    expect(h10.actualTokens).toBe(6_000);
    expect(h10.cachedTokens).toBe(15_000);
    expect(h10.totalTokens).toBe(21_000);

    expect(weekRep.recentHours).toHaveLength(24);
    expect(weekRep.recentHours![23]!.hourKey).toBe("2026-12-11T14");
    const recent10 = weekRep.recentHours!.find((r) => r.hourKey === "2026-12-11T10");
    expect(recent10?.actualTokens).toBe(6_000);

    const summary = summarizeDayAndWeek([tWed, tA, tB], { nowMs, timeZone: "UTC" });
    expect(summary.personalUsage.today.wallClockMs).toBe(15 * 60_000);
    expect(summary.personalUsage.today.actualTokens).toBe(6_000);
    expect(summary.personalUsage.today.totalTokens).toBe(21_000);
    expect(summary.personalUsage.week.wallClockMs).toBe(35 * 60_000);
    expect(summary.personalUsage.week.actualTokens).toBe(11_000);
    expect(summary.personalUsage.week.totalTokens).toBe(46_000);
    expect(summary.personalUsage.weekFromDate).toBe("2026-12-07");
  });
});

describe("parseClaudeSessionJsonl, parseCodexSessionJsonl & mergeLocalSessionTurns", () => {
  it("enriches tokenless Paseo turns with CLI and subagent tokens without double-counting and respects workspace rules", async () => {
    const claudeRaw = [
      JSON.stringify({
        type: "user",
        cwd: "/work/pulse",
        sessionId: "sess-1",
        timestamp: "2026-12-11T10:00:00.000Z",
        message: { role: "user", content: "Fix bug" },
      }),
      JSON.stringify({
        type: "assistant",
        cwd: "/work/pulse",
        sessionId: "sess-1",
        requestId: "req-1",
        timestamp: "2026-12-11T10:02:00.000Z",
        message: {
          id: "msg-1",
          model: "claude-opus-4-6",
          usage: { input_tokens: 1_000, output_tokens: 500, cache_read_input_tokens: 10_000 },
        },
      }),
      // Standalone disabled workspace CLI turn
      JSON.stringify({
        type: "user",
        cwd: "/work/secret-repo",
        sessionId: "sess-secret",
        timestamp: "2026-12-11T11:00:00.000Z",
        message: { role: "user", content: "Secret" },
      }),
      JSON.stringify({
        type: "assistant",
        cwd: "/work/secret-repo",
        sessionId: "sess-secret",
        requestId: "req-sec",
        timestamp: "2026-12-11T11:02:00.000Z",
        message: {
          id: "msg-sec",
          model: "claude-sonnet-4-6",
          usage: { input_tokens: 9_000, output_tokens: 1_000 },
        },
      }),
    ].join("\n");

    const cliTurns = await parseClaudeSessionJsonl(claudeRaw, {
      fileKey: "sess-1.jsonl",
      accountId: "claude-main",
      accountLabel: "Main Claude",
    });
    expect(cliTurns).toHaveLength(2);
    expect(cliTurns[0]!.inputTokens).toBe(1_000);
    expect(cliTurns[0]!.outputTokens).toBe(500);
    expect(cliTurns[0]!.cacheReadTokens).toBe(10_000);

    // Extra subagent turn inside same Paseo turn window
    const subTurn = makeTurn({
      id: "claude-sub-1",
      projectRoot: "/work/pulse",
      startedAtMs: Date.parse("2026-12-11T10:00:30.000Z"),
      endedAtMs: Date.parse("2026-12-11T10:01:30.000Z"),
      durationMs: 60_000,
      inputTokens: 400,
      outputTokens: 100,
      cacheReadTokens: 2_000,
      totalTokens: 2_500,
      estimatedCostUsd: 0.02,
    });

    const codexRaw = [
      JSON.stringify({ type: "session_meta", payload: { cwd: "/work/pulse", id: "cx-1" } }),
      JSON.stringify({ type: "turn_context", payload: { cwd: "/work/pulse", model: "gpt-5.4" } }),
      JSON.stringify({ type: "event_msg", timestamp: "2026-12-11T12:00:00.000Z", payload: { type: "task_started" } }),
      JSON.stringify({
        type: "event_msg",
        timestamp: "2026-12-11T12:01:00.000Z",
        payload: {
          type: "token_count",
          info: {
            total_token_usage: { input_tokens: 5_000, cached_input_tokens: 3_000, output_tokens: 800, reasoning_output_tokens: 200 },
          },
        },
      }),
      JSON.stringify({ type: "event_msg", timestamp: "2026-12-11T12:02:00.000Z", payload: { type: "task_complete" } }),
    ].join("\n");

    const codexTurns = await parseCodexSessionJsonl(codexRaw, {
      fileKey: "rollout.jsonl",
      accountId: "codex-main",
      accountLabel: "Main Codex",
    });
    expect(codexTurns).toHaveLength(1);
    expect(codexTurns[0]!.inputTokens).toBe(2_000); // 5k raw - 3k cached
    expect(codexTurns[0]!.outputTokens).toBe(800);
    expect(codexTurns[0]!.cacheReadTokens).toBe(3_000);

    // Tokenless Paseo turn matching Claude window 10:00..10:02
    const paseoTurn = makeTurn({
      id: "acp:msg_1",
      projectRoot: "/work/pulse",
      family: "claude",
      model: null,
      startedAtMs: Date.parse("2026-12-11T09:59:58.000Z"),
      endedAtMs: Date.parse("2026-12-11T10:02:03.000Z"),
      durationMs: 125_000,
    });

    // Overlapping OpenCodex turn on already-enriched Paseo turn (should be suppressed) + standalone OpenCodex turn (should be kept)
    const ocxOverlap = makeTurn({
      id: "ocx-dup",
      provider: "opencodex",
      family: "claude",
      projectRoot: "/opencodex-gateway",
      startedAtMs: Date.parse("2026-12-11T10:00:10.000Z"),
      endedAtMs: Date.parse("2026-12-11T10:01:50.000Z"),
      durationMs: 100_000,
      inputTokens: 999,
      outputTokens: 1,
      totalTokens: 1_000,
    });
    const ocxStandalone = makeTurn({
      id: "ocx-standalone",
      provider: "opencodex",
      family: "claude",
      projectRoot: "/opencodex-gateway",
      startedAtMs: Date.parse("2026-12-11T15:00:00.000Z"),
      endedAtMs: Date.parse("2026-12-11T15:01:00.000Z"),
      durationMs: 60_000,
      inputTokens: 300,
      outputTokens: 200,
      totalTokens: 500,
    });

    const merged = mergeLocalSessionTurns({
      paseoTurns: [paseoTurn],
      cliTurns: [...cliTurns, subTurn, ...codexTurns],
      ocxTurns: [ocxOverlap, ocxStandalone],
      workspaceSettings: [{ path: "/work/secret-repo", workspaceId: null, collectUsage: false, label: "Secret" }],
    });

    // Should contain: enriched paseoTurn, standalone codexTurn, standalone ocxStandalone (secret-repo skipped; ocxOverlap suppressed)
    expect(merged).toHaveLength(3);
    const enrichedPaseo = merged.find((t) => t.id === "acp:msg_1")!;
    expect(enrichedPaseo.durationMs).toBe(125_000);
    expect(enrichedPaseo.inputTokens).toBe(1_400);
    expect(enrichedPaseo.outputTokens).toBe(600);
    expect(enrichedPaseo.cacheReadTokens).toBe(12_000);
    expect(enrichedPaseo.totalTokens).toBe(14_000);
    expect(enrichedPaseo.model).toBe("claude-opus-4-6");
    expect(merged.some((t) => t.id === "ocx-dup")).toBe(false);
    expect(merged.some((t) => t.id === "ocx-standalone")).toBe(true);
    expect(merged.some((t) => t.projectRoot === "/work/secret-repo")).toBe(false);
  });
});

describe("LocalSessionScanner + Service end-to-end personal usage", () => {
  it("deduplicates symlinked CLI directories and populates personalUsage and hourly breakdowns in Service", async () => {
    const dir = await makeTempDir();
    const realClaudeDir = join(dir, "claude-projects");
    const symlinkClaudeDir = join(dir, "claude-symlink");
    const codexDir = join(dir, "codex-sessions");
    const ocxFile = join(dir, "opencodex-usage.jsonl");
    const projectDir = join(dir, "my-app");

    await mkdir(join(realClaudeDir, "-tmp-my-app"), { recursive: true });
    await mkdir(codexDir, { recursive: true });
    await mkdir(projectDir, { recursive: true });
    await symlink(realClaudeDir, symlinkClaudeDir);

    const nowMs = Date.UTC(2026, 11, 11, 12, 0, 0);
    vi.useFakeTimers();
    vi.setSystemTime(nowMs);

    const turnStart = new Date(nowMs - 30 * 60_000).toISOString();
    const turnEnd = new Date(nowMs - 25 * 60_000).toISOString();

    await writeFile(
      join(realClaudeDir, "-tmp-my-app", "session.jsonl"),
      [
        JSON.stringify({
          type: "user",
          cwd: projectDir,
          sessionId: "s-live",
          timestamp: turnStart,
          message: { role: "user", content: "Build feature" },
        }),
        JSON.stringify({
          type: "assistant",
          cwd: projectDir,
          sessionId: "s-live",
          requestId: "r-live",
          timestamp: turnEnd,
          message: {
            id: "m-live",
            model: "claude-sonnet-4-6",
            usage: { input_tokens: 2_000, output_tokens: 1_000, cache_read_input_tokens: 15_000 },
          },
        }),
      ].join("\n"),
      "utf8",
    );

    const resolver = new ProjectResolver();
    const scanner = new LocalSessionScanner(resolver, {
      claudeDirs: [realClaudeDir, symlinkClaudeDir],
      codexDirs: [codexDir],
      openCodexUsagePath: ocxFile,
    });

    const store = new StateStore(() => join(dir, "state.json"));
    const tracker = new TimeTracker({
      resolver,
      ledgerDir: () => join(dir, "ledger"),
      inflightPath: () => join(dir, "inflight.json"),
    });
    const service = new Service(
      { claude: stubAdapter("claude"), codex: stubAdapter("codex"), agy: stubAdapter("agy"), grok: stubAdapter("grok") },
      { store, timeTracker: tracker, localScanner: scanner },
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

    const hookCtx = { paseo: fakePaseo, signal: new AbortController().signal };
    const agent: PluginHookAgent = {
      id: "ag-live",
      workspaceId: null,
      parentAgentId: null,
      provider: "claude",
      cwd: projectDir,
      title: "Feature",
      background: false,
      metadata: {},
    };
    vi.setSystemTime(nowMs - 30 * 60_000);
    await service.onTurnStarted(agent, "turn-live", hookCtx);
    vi.setSystemTime(nowMs - 25 * 60_000);
    await service.onTurnEnded(agent, "turn-live", { kind: "completed" }, hookCtx);
    vi.setSystemTime(nowMs);

    const view = await service.view(fakePaseo);
    expect(view.personalUsage).not.toBeNull();
    expect(view.personalUsage!.today.turnCount).toBe(1);
    expect(view.personalUsage!.today.actualTokens).toBe(3_000);
    expect(view.personalUsage!.today.cachedTokens).toBe(15_000);
    expect(view.personalUsage!.today.totalTokens).toBe(18_000);
    expect(view.personalUsage!.week.actualTokens).toBe(3_000);

    const report = await service.timeReport({ preset: "week" });
    expect(report.totals.turnCount).toBe(1);
    expect(report.totals.actualTokens).toBe(3_000);
    expect(report.byHour).toHaveLength(24);
    expect(report.recentHours).toHaveLength(24);
  });
});
