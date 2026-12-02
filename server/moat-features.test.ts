import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { formatStandupDigest } from "../shared/digest";
import type { ProjectGroup } from "../shared/model";
import type { TurnRecord } from "../shared/time-model";
import { continueInNewAgent } from "./handoff";
import { buildTimeExport, formatTimeMarkdown } from "./time-export";
import { aggregateTimeReport } from "./time-tracker";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("Project groups, wasted turn tracking, and Markdown report", () => {
  it("deduplicates wall-clock across multi-repo groups, tracks wasted turn time, and renders Markdown", async () => {
    const base = Date.UTC(2026, 11, 1, 10, 0, 0);
    const min = 60_000;

    const groups: ProjectGroup[] = [
      { id: "grp-acme", name: "Client Acme", projectPaths: ["/work/acme-api", "/work/acme-web"] },
    ];

    const records: TurnRecord[] = [
      {
        id: "t1",
        projectId: "p-api",
        projectName: "acme-api",
        projectRoot: "/work/acme-api",
        workspaceId: "ws-1",
        agentId: "a1",
        provider: "claude",
        family: "claude",
        model: "claude-opus-4-6",
        accountId: "claude-main",
        accountLabel: "rnd",
        startedAtMs: base,
        endedAtMs: base + 30 * min, // 30m
        durationMs: 30 * min,
        outcome: "completed",
        background: false,
      },
      {
        id: "t2",
        projectId: "p-web",
        projectName: "acme-web",
        projectRoot: "/work/acme-web",
        workspaceId: "ws-2",
        agentId: "a2",
        provider: "claude",
        family: "claude",
        model: "claude-opus-4-6",
        accountId: "claude-main",
        accountLabel: "rnd",
        startedAtMs: base + 20 * min, // overlaps 10m with acme-api
        endedAtMs: base + 30 * min, // 10m
        durationMs: 10 * min,
        outcome: "failed",
        background: false,
      },
    ];

    const report = aggregateTimeReport(
      records,
      { preset: "30d" },
      {
        nowMs: base + 60 * min,
        timeZone: "UTC",
        projectGroups: groups,
      },
    );

    expect(report.totals.activeTurnMs).toBe(40 * min);
    expect(report.totals.wallClockMs).toBe(30 * min);
    expect(report.totals.wastedTurnMs).toBe(10 * min);

    const api = report.projects.find((p) => p.projectId === "p-api")!;
    const web = report.projects.find((p) => p.projectId === "p-web")!;
    expect(api.groupName).toBe("Client Acme");
    expect(web.wastedTurnMs).toBe(10 * min);

    expect(report.groups).toHaveLength(1);
    expect(report.groups[0]!.groupName).toBe("Client Acme");
    expect(report.groups[0]!.projectCount).toBe(2);
    expect(report.groups[0]!.wallClockMs).toBe(30 * min); // deduplicated across both repos!

    const md = formatTimeMarkdown(report);
    expect(md.content).toContain("# AI Project Usage Report");
    expect(md.content).toContain("## Client / Task Groups");
    expect(md.content).toContain("Client Acme");
    expect(md.content).toContain("claude-opus-4-6");
    expect(md.content).toContain("50%");

    expect(report.byModel).toHaveLength(1);
    expect(report.byModel[0]!.failedTurnCount).toBe(1);
    expect(report.byModel[0]!.wastedTurnMs).toBe(10 * min);
    expect(report.byModel[0]!.avgTurnMs).toBe(20 * min);
    expect(report.byModel[0]!.successRatePct).toBe(50);

    const digest = formatStandupDigest(report);
    expect(digest).toContain("Paseo Pulse — AI Work Digest");
    expect(digest).toContain("Client Acme");
    expect(digest).toContain("claude-opus-4-6");
    expect(digest).toContain("50% ok");

    const dir = await mkdtemp(join(tmpdir(), "paseo-md-export-"));
    tempDirs.push(dir);
    const saved = await buildTimeExport({
      report,
      records,
      format: "markdown",
      granularity: "summary",
      saveToDisk: true,
      outputDir: () => dir,
    });
    expect(saved.filename.endsWith(".md")).toBe(true);
    expect(saved.savedPath).not.toBeNull();
    expect(await readFile(saved.savedPath!, "utf8")).toBe(md.content);
  });
});

describe("Codex / cross-provider continuation tab reuse", () => {
  it("reuses an existing idle sibling tab with an incremental delta prompt instead of creating a duplicate tab", async () => {
    const sendSpy = vi.fn(async () => undefined);
    const createSpy = vi.fn(async () => undefined);

    const fakePaseo = {
      agents: {
        ref: (id: string) => ({
          refresh: async () =>
            id === "src-1"
              ? { agent: { id: "src-1", title: "Build feature", provider: "codex", workspaceId: "ws-1", cwd: "/repo", status: "idle", model: "gpt-5.4", currentModeId: "safe" } }
              : { agent: { id: "sibling-2", title: "Build feature (continued)", provider: "codex", workspaceId: "ws-1", cwd: "/repo", status: "idle", model: "gpt-5.4", currentModeId: "safe" } },
          send: sendSpy,
          timeline: { refetch: async () => ({ entries: [] }) },
        }),
        create: createSpy,
      },
      workspaces: {
        ref: () => ({ agents: { create: createSpy } }),
      },
      providers: {
        listModels: async () => ({ models: [{ id: "gpt-5.4", isDefault: true }] }),
      },
    } as never;

    const result = await continueInNewAgent({
      paseo: fakePaseo,
      sourceAgentId: "src-1",
      timeline: [
        { type: "user_message", text: "Old initial prompt" },
        { type: "assistant_message", text: "Old answer" },
        { type: "user_message", text: "New follow-up after return" },
      ] as never,
      why: "info hit its usage limit",
      previous: "ChatGPT",
      bind: async () => undefined,
      reuse: { agentId: "sibling-2", lastHandoffCount: 2 },
    });

    expect(result.reused).toBe(true);
    expect(result.agentId).toBe("sibling-2");
    expect(createSpy).not.toHaveBeenCalled();
    expect(sendSpy).toHaveBeenCalledTimes(1);
    const sentPrompt = String((sendSpy.mock.calls[0] as unknown[] | undefined)?.[0] ?? "");
    expect(sentPrompt).toContain("New follow-up after return");
    expect(sentPrompt).not.toContain("Old initial prompt");
  });
});
