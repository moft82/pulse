import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { formatStandupDigest } from "../../../shared/digest";
import { writeJsonAtomic } from "./json-file";
import { parseClaudeSessionJsonl, parseCodexSessionJsonl } from "./session-scanner";
import { PulseStateStore, resolveActiveAccount } from "./state";
import { aggregateTimeReport, mergeIntervalsMs } from "./time-engine";
import { formatTimeMarkdown } from "./time-export";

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
});
