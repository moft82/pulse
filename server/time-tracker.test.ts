import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { TurnRecord } from "../shared/time-model";
import { writeJsonAtomic } from "./json-file";
import { ProjectResolver } from "./project-resolver";
import {
  MAX_RECOVERED_TURN_MS,
  TimeTracker,
  aggregateTimeReport,
  mergeIntervalsMs,
  splitIntervalByLocalDay,
} from "./time-tracker";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "paseo-time-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("mergeIntervalsMs", () => {
  it("deduplicates overlapping and nested intervals while summing disjoint ones", () => {
    expect(mergeIntervalsMs([])).toBe(0);
    // Two concurrent agents: 10:00-10:10 and 10:05-10:13 -> merged 13m; plus 10:15-10:20 -> +5m = 18m
    const min = 60_000;
    const merged = mergeIntervalsMs([
      [15 * min, 20 * min],
      [0, 10 * min],
      [5 * min, 13 * min],
      [2 * min, 8 * min], // nested inside [0, 10]
    ]);
    expect(merged).toBe(18 * min);
  });

  it("ignores invalid or zero-length intervals", () => {
    expect(mergeIntervalsMs([[100, 100], [200, 100], [100, 350]])).toBe(250);
  });
});

describe("splitIntervalByLocalDay", () => {
  it("splits a turn crossing midnight cleanly into two calendar days", () => {
    // 2026-11-30 23:50 UTC -> 2026-12-01 00:10 UTC (20 minutes total)
    const start = Date.UTC(2026, 10, 30, 23, 50, 0);
    const end = Date.UTC(2026, 11, 1, 0, 10, 0);
    const slices = splitIntervalByLocalDay(start, end, "UTC");
    expect(slices).toHaveLength(2);
    expect(slices[0]!.date).toBe("2026-11-30");
    expect(slices[0]!.endMs - slices[0]!.startMs).toBe(10 * 60_000);
    expect(slices[1]!.date).toBe("2026-12-01");
    expect(slices[1]!.endMs - slices[1]!.startMs).toBe(10 * 60_000);
  });

  it("keeps an intra-day turn as a single slice", () => {
    const start = Date.UTC(2026, 11, 1, 9, 0, 0);
    const end = Date.UTC(2026, 11, 1, 9, 25, 0);
    const slices = splitIntervalByLocalDay(start, end, "UTC");
    expect(slices).toHaveLength(1);
    expect(slices[0]!.date).toBe("2026-12-01");
    expect(slices[0]!.endMs - slices[0]!.startMs).toBe(25 * 60_000);
  });
});

describe("aggregateTimeReport", () => {
  it("computes both activeTurnMs and deduplicated wallClockMs per project, account, and day", () => {
    const base = Date.UTC(2026, 11, 1, 10, 0, 0);
    const min = 60_000;
    const records: TurnRecord[] = [
      {
        id: "t1",
        projectId: "proj-alpha",
        projectName: "Alpha",
        projectRoot: "/repos/alpha",
        workspaceId: "ws-1",
        agentId: "a1",
        provider: "claude",
        family: "claude",
        model: "claude-opus-4-6",
        accountId: "claude-work",
        accountLabel: "Work Claude",
        startedAtMs: base,
        endedAtMs: base + 10 * min,
        durationMs: 10 * min,
        outcome: "completed",
        background: false,
      },
      {
        id: "t2",
        projectId: "proj-alpha",
        projectName: "Alpha",
        projectRoot: "/repos/alpha",
        workspaceId: "ws-2", // second worktree of the same project
        agentId: "a2",
        provider: "codex",
        family: "codex",
        model: "gpt-5.4",
        accountId: "codex-main",
        accountLabel: "Main Codex",
        startedAtMs: base + 5 * min,
        endedAtMs: base + 15 * min,
        durationMs: 10 * min,
        outcome: "completed",
        background: false,
      },
      {
        id: "t3",
        projectId: "proj-alpha",
        projectName: "Alpha",
        projectRoot: "/repos/alpha",
        workspaceId: "ws-1",
        agentId: "bg-1",
        provider: "claude",
        family: "claude",
        model: "claude-opus-4-6",
        accountId: "claude-work",
        accountLabel: "Work Claude",
        startedAtMs: base + 20 * min,
        endedAtMs: base + 25 * min,
        durationMs: 5 * min,
        outcome: "completed",
        background: true,
      },
    ];

    const report = aggregateTimeReport(records, { preset: "today" }, { nowMs: base + 30 * min, timeZone: "UTC" });
    expect(report.totals.turnCount).toBe(2); // background agent excluded by default
    expect(report.totals.activeTurnMs).toBe(20 * min);
    expect(report.totals.wallClockMs).toBe(15 * min); // [10:00-10:15] merged
    expect(report.projects).toHaveLength(1);
    expect(report.projects[0]!.byAccount).toHaveLength(2);
    expect(report.byFamily).toHaveLength(2);

    const withBg = aggregateTimeReport(
      records,
      { preset: "today", includeBackground: true },
      { nowMs: base + 30 * min, timeZone: "UTC" },
    );
    expect(withBg.totals.turnCount).toBe(3);
    expect(withBg.totals.activeTurnMs).toBe(25 * min);
    expect(withBg.totals.wallClockMs).toBe(20 * min);
  });
});

describe("TimeTracker persistence and crash recovery", () => {
  it("persists completed turns to monthly JSONL ledger and recovers crashed in-flight turns with cap", async () => {
    const dir = await makeTempDir();
    const ledgerDir = () => join(dir, "time-ledger");
    const inflightPath = () => join(dir, "inflight-turns.json");
    const base = Date.UTC(2026, 11, 1, 12, 0, 0);

    // Seed a crashed turn from a prior daemon run whose lastSeenAtMs exceeds MAX_RECOVERED_TURN_MS.
    await writeJsonAtomic(inflightPath(), [
      {
        id: "crashed-1",
        agentId: "agent-old",
        turnId: "crashed-1",
        projectId: "proj-beta",
        projectName: "Beta",
        projectRoot: "/repos/beta",
        workspaceId: null,
        provider: "antigravity",
        family: "agy",
        accountId: "agy-main",
        accountLabel: "Antigravity CLI",
        startedAtMs: base - 4 * 60 * 60_000,
        lastSeenAtMs: base - 30 * 60_000,
        background: false,
      },
    ]);

    const resolver = new ProjectResolver();
    const tracker = new TimeTracker({ resolver, ledgerDir, inflightPath });
    await tracker.start(base);

    // Record a new turn on another project.
    await tracker.onTurnStarted({
      agent: { id: "agent-1", workspaceId: null, provider: "grok", cwd: dir, background: false },
      turnId: "turn-1",
      family: "grok",
      accountId: "grok-work",
      accountLabel: "Grok Work",
      nowMs: base,
    });
    expect(tracker.activeCount()).toBe(1);

    await tracker.onTurnEnded({ agentId: "agent-1", outcome: "completed", nowMs: base + 5 * 60_000 });
    expect(tracker.activeCount()).toBe(0);

    const report = await tracker.report({ preset: "all" }, { nowMs: base + 10 * 60_000, timeZone: "UTC" });
    const beta = report.projects.find((p) => p.projectId === "proj-beta");
    expect(beta).toBeDefined();
    expect(beta!.activeTurnMs).toBe(MAX_RECOVERED_TURN_MS); // capped at 2h

    const grokProj = report.projects.find((p) => p.projectRoot === dir);
    expect(grokProj).toBeDefined();
    expect(grokProj!.activeTurnMs).toBe(5 * 60_000);
    await tracker.stop();
  });
});
