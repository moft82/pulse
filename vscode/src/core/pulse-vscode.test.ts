import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { formatStandupDigest } from "../../../shared/digest";
import { parseOpenCodexUsageJsonl, parseOpenCodexUsageReportJson } from "../../../shared/opencodex";
import { writeJsonAtomic } from "./json-file";
import { OpenCodexLogScanner } from "./opencodex-client";
import { parseClaudeSessionJsonl, parseCodexSessionJsonl } from "./session-scanner";
import { PulseStateStore, resolveActiveAccount } from "./state";
import { aggregateTimeReport, mergeIntervalsMs } from "./time-engine";
import { EditorActivitySessionizer, normalizeEditorAppName } from "./editor-activity";
import { formatTimeCsv, formatTimeMarkdown } from "./time-export";
import { injectLocalBootstrap, sanitizeProjectRoot } from "../../../cli/src/local-server";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("Pulse for VS Code core", () => {
  it("parses Claude Code JSONL turns with model, cwd, tool_result continuation, and error outcome", async () => {
    const raw = [
      JSON.stringify({ type: "mode", sessionId: "s1" }),
      JSON.stringify({ type: "user", timestamp: "2026-12-02T10:00:00.000Z", cwd: "/work/app", sessionId: "s1", message: { role: "user", content: "Fix bug" } }),
      JSON.stringify({ type: "assistant", timestamp: "2026-12-02T10:00:20.000Z", cwd: "/work/app", sessionId: "s1", message: { role: "assistant", model: "claude-opus-4-6" } }),
      JSON.stringify({ type: "user", timestamp: "2026-12-02T10:00:21.000Z", cwd: "/work/app", sessionId: "s1", message: { role: "user", content: [{ type: "tool_result" }] } }),
      JSON.stringify({ type: "assistant", timestamp: "2026-12-02T10:01:00.000Z", cwd: "/work/app", sessionId: "s1", message: { role: "assistant", model: "claude-opus-4-6" } }),
      JSON.stringify({ type: "user", timestamp: "2026-12-02T10:05:00.000Z", cwd: "/work/app", sessionId: "s1", message: { role: "user", content: "Next" } }),
      JSON.stringify({ type: "assistant", timestamp: "2026-12-02T10:05:10.000Z", cwd: "/work/app", sessionId: "s1", isApiErrorMessage: true, message: { role: "assistant", model: "claude-opus-4-6" } }),
    ].join("\n");

    const turns = await parseClaudeSessionJsonl(raw, { fileKey: "s1.jsonl", accountId: "claude-main", accountLabel: "rnd" });
    expect(turns).toHaveLength(2);
    expect(turns[0]!.durationMs).toBe(60_000);
    expect(turns[0]!.model).toBe("claude-opus-4-6");
    expect(turns[0]!.outcome).toBe("completed");
    expect(turns[1]!.durationMs).toBe(10_000);
    expect(turns[1]!.outcome).toBe("failed");

    const report = aggregateTimeReport(turns, { preset: "all" }, { nowMs: Date.parse("2026-12-02T11:00:00.000Z"), timeZone: "UTC" });
    expect(report.totals.activeTurnMs).toBe(70_000);
    expect(report.byModel[0]!.successRatePct).toBe(50);
    expect(formatTimeMarkdown(report).content).toContain("claude-opus-4-6");
    expect(formatStandupDigest(report)).toContain("50% ok");
  });

  it("parses Codex rollout JSONL turns and deduplicates overlapping intervals", async () => {
    const raw = [
      JSON.stringify({ type: "session_meta", timestamp: "2026-12-02T10:00:00.000Z", payload: { id: "c1", cwd: "/work/api" } }),
      JSON.stringify({ type: "turn_context", timestamp: "2026-12-02T10:00:00.100Z", payload: { cwd: "/work/api", model: "gpt-5.4" } }),
      JSON.stringify({ type: "event_msg", timestamp: "2026-12-02T10:00:01.000Z", payload: { type: "task_started" } }),
      JSON.stringify({ type: "event_msg", timestamp: "2026-12-02T10:00:31.000Z", payload: { type: "task_complete" } }),
    ].join("\n");

    const turns = await parseCodexSessionJsonl(raw, { fileKey: "rollout.jsonl", accountId: "codex-main", accountLabel: "info" });
    expect(turns).toHaveLength(1);
    expect(turns[0]!.durationMs).toBe(30_000);
    expect(turns[0]!.model).toBe("gpt-5.4");
    expect(mergeIntervalsMs([[0, 10_000], [5_000, 15_000]])).toBe(15_000);
  });

  it("auto-imports existing Paseo isolated accounts and resolves longest folder pin", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pulse-vscode-test-"));
    tempDirs.push(dir);
    const managedHome = join(dir, "claude-work");
    await mkdir(managedHome, { recursive: true });

    const fakePaseoDir = join(dir, "paseo-pulse");
    await writeJsonAtomic(join(fakePaseoDir, "state.json"), {
      accounts: [
        { id: "claude-main", family: "claude", label: "personal", kind: "main", home: null, createdAt: "2026-12-01T00:00:00Z" },
        { id: "claude-work", family: "claude", label: "work", kind: "managed", home: managedHome, createdAt: "2026-12-01T00:00:00Z" },
      ],
      folders: [{ path: "/work/client-a", accountId: "claude-work" }],
      projectGroups: [{ id: "g1", name: "Client A", projectPaths: ["/work/client-a"] }],
    });

    const store = new PulseStateStore(() => join(dir, "state.json"));
    const imported = await store.importFromPaseo([fakePaseoDir]);
    expect(imported.imported).toBe(1);

    const state = await store.read();
    expect(state.accounts.some((a) => a.id === "claude-work" && a.home === managedHome)).toBe(true);
    expect(state.projectGroups).toHaveLength(1);
    expect(resolveActiveAccount(state, "claude", "/work/client-a/backend")?.id).toBe("claude-work");
    expect(resolveActiveAccount(state, "claude", "/other/repo")?.id).toBe("claude-main");
  });

  it("scans local OpenCodex usage.jsonl and parses ocx usage --json telemetry", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pulse-vscode-ocx-"));
    tempDirs.push(dir);
    const usageFile = join(dir, "usage.jsonl");
    const now = Date.now();
    await writeFile(
      usageFile,
      [
        JSON.stringify({
          requestId: "req-1",
          client: "codex_cli",
          timestamp: now - 30_000,
          provider: "openai",
          servedModel: "gpt-6.2-astra",
          status: 200,
          durationMs: 18_000,
          firstOutputMs: 1_800,
          totalTokens: 12_000,
          usage: { inputTokens: 10_000, outputTokens: 2_000, cachedInputTokens: 8_000 },
        }),
        JSON.stringify({
          requestId: "req-2",
          client: "codex_cli",
          timestamp: now - 10_000,
          provider: "openai",
          servedModel: "gpt-6.2-astra",
          status: 499,
          durationMs: 2_500,
          usage: { inputTokens: 1_000, outputTokens: 0, cachedInputTokens: 0 },
        }),
      ].join("\n"),
      "utf8",
    );

    const scanner = new OpenCodexLogScanner();
    const scanned = await scanner.scan("30d", usageFile);
    expect(scanned).not.toBeNull();
    expect(scanned!.turns).toHaveLength(2);
    expect(scanned!.turns[1]!.outcome).toBe("interrupted");
    expect(scanned!.summary.totalTokens).toBe(13_000);
    expect(scanned!.summary.avgTtftMs).toBe(1_800);

    const direct = parseOpenCodexUsageJsonl(
      JSON.stringify({
        requestId: "req-3",
        timestamp: now - 5_000,
        provider: "xai",
        model: "grok-code-fast-1",
        status: 200,
        durationMs: 4_000,
        usage: { inputTokens: 4_000, outputTokens: 400, cachedInputTokens: 2_000 },
      }),
      { range: "today", nowMs: now },
    );
    expect(direct.turns[0]!.family).toBe("grok");

    const parsedReport = parseOpenCodexUsageReportJson({
      range: "7d",
      summary: { requests: 3, inputTokens: 10_000, outputTokens: 1_000, cachedInputTokens: 7_500, totalTokens: 11_000 },
      models: [{ provider: "openai", model: "gpt-6.2-astra", requests: 3, inputTokens: 10_000, outputTokens: 1_000, cachedInputTokens: 7_500, totalTokens: 11_000, cacheHitRate: 0.75 }],
    });
    expect(parsedReport?.cacheHitRatePct).toBe(75);
  });

  it("prepares vscode local web dashboard HTML bootstrap and sanitizes home paths", () => {
    const html = injectLocalBootstrap("<html><head><title>Pulse</title></head><body></body></html>", "vscode");
    expect(html).toContain('<meta name="pulse-local-api" content="vscode" />');
    expect(sanitizeProjectRoot("/Users/alice/projects/pulse", "/Users/alice")).toBe("~/projects/pulse");
  });

  it("extracts tokens and estimates API-equivalent cost in Claude/Codex reports and CSV exports", async () => {
    const raw = [
      JSON.stringify({ type: "user", timestamp: "2026-12-02T10:00:00.000Z", cwd: "/work/app", sessionId: "s1", message: { role: "user", content: "Hi" } }),
      JSON.stringify({
        type: "assistant",
        timestamp: "2026-12-02T10:00:30.000Z",
        cwd: "/work/app",
        sessionId: "s1",
        message: {
          id: "m1",
          role: "assistant",
          model: "claude-opus-4-5",
          usage: { input_tokens: 1_000, output_tokens: 2_000, cache_read_input_tokens: 50_000, cache_creation_input_tokens: 0 },
        },
      }),
    ].join("\n");

    const turns = await parseClaudeSessionJsonl(raw, { fileKey: "tok.jsonl", accountId: "claude-main", accountLabel: "main" });
    expect(turns).toHaveLength(1);
    expect(turns[0]!.totalTokens).toBe(53_000);
    // claude-opus-4-5: 1k*5/M ($0.005) + 2k*25/M ($0.05) + 50k*0.50/M ($0.025) = $0.08
    expect(turns[0]!.estimatedCostUsd).toBeCloseTo(0.08, 4);

    const report = aggregateTimeReport(turns, { preset: "all" }, { nowMs: Date.parse("2026-12-02T11:00:00.000Z"), timeZone: "UTC" });
    expect(report.totals.totalTokens).toBe(53_000);
    expect(report.totals.estimatedCostUsd).toBeCloseTo(0.08, 4);
    expect(report.totals.cacheSavingsUsd).toBeCloseTo(0.225, 4);
    expect(formatStandupDigest(report)).toContain("53.0K (~$0.08 API-equiv");
    expect(formatTimeCsv(report, turns, "raw").content).toContain("estimated_cost_usd");
  });

  it("sessionizes privacy-safe editor heartbeats and deduplicates combined AI + keyboard time", () => {
    expect(normalizeEditorAppName("Cursor")).toBe("cursor");
    expect(normalizeEditorAppName("Windsurf - Next")).toBe("windsurf");
    expect(normalizeEditorAppName("Antigravity")).toBe("antigravity");

    const sessionizer = new EditorActivitySessionizer({ idleTimeoutMs: 60_000, minDurationMs: 1_000, maxChunkMs: 300_000 });
    const t0 = Date.parse("2026-12-03T10:00:00.000Z");

    expect(
      sessionizer.recordEvent({
        projectId: "p-ed",
        projectName: "ed-app",
        projectRoot: "/work/ed-app",
        editor: "cursor",
        language: "typescript",
        nowMs: t0,
      }),
    ).toEqual([]);

    expect(
      sessionizer.recordEvent({
        projectId: "p-ed",
        projectName: "ed-app",
        projectRoot: "/work/ed-app",
        editor: "cursor",
        language: "typescript",
        nowMs: t0 + 30_000,
      }),
    ).toEqual([]);

    const inFlight = sessionizer.peekInFlight(t0 + 40_000);
    expect(inFlight?.durationMs).toBe(30_000);
    expect(inFlight?.language).toBe("typescript");

    // Switching language flushes previous TS session and starts CSS session cleanly
    const switched = sessionizer.recordEvent({
      projectId: "p-ed",
      projectName: "ed-app",
      projectRoot: "/work/ed-app",
      editor: "cursor",
      language: "css",
      nowMs: t0 + 45_000,
    });
    expect(switched).toHaveLength(1);
    expect(switched[0]?.language).toBe("typescript");
    expect(switched[0]?.durationMs).toBe(30_000);
    expect(switched[0]?.eventCount).toBe(2);
    expect(Object.keys(switched[0] ?? {})).not.toContain("filePath");
    expect(Object.keys(switched[0] ?? {})).not.toContain("text");

    sessionizer.recordEvent({
      projectId: "p-ed",
      projectName: "ed-app",
      projectRoot: "/work/ed-app",
      editor: "cursor",
      language: "css",
      nowMs: t0 + 60_000,
    });
    const idleFlushed = sessionizer.flushIfIdle(t0 + 130_000);
    expect(idleFlushed).toHaveLength(1);
    expect(idleFlushed[0]?.language).toBe("css");
    expect(idleFlushed[0]?.durationMs).toBe(15_000);

    // Combine with an overlapping AI turn: [t0+20s, t0+50s] overlaps [t0, t0+30s] and [t0+45s, t0+60s]
    // Union = [t0, t0+60s] => 60_000 ms combined vs 30_000 ms AI + 45_000 ms coding
    const report = aggregateTimeReport(
      [
        {
          id: "turn-ed-1",
          projectId: "p-ed",
          projectName: "ed-app",
          projectRoot: "/work/ed-app",
          workspaceId: null,
          agentId: "a1",
          provider: "claude",
          family: "claude",
          model: "claude-sonnet-4-5",
          accountId: "c1",
          accountLabel: "main",
          startedAtMs: t0 + 20_000,
          endedAtMs: t0 + 50_000,
          durationMs: 30_000,
          outcome: "completed",
          background: false,
        },
      ],
      { preset: "all" },
      { nowMs: t0 + 180_000, timeZone: "UTC", editorRecords: [...switched, ...idleFlushed] },
    );

    expect(report.totals.wallClockMs).toBe(30_000);
    expect(report.totals.codingMs).toBe(45_000);
    expect(report.totals.totalWorkMs).toBe(60_000);
    expect(report.totals.codingEventCount).toBe(4);
    expect(report.byLanguage.map((l) => l.language)).toEqual(["typescript", "css"]);
    expect(formatStandupDigest(report)).toContain("Editor Coding (Keyboard)");
  });
});
