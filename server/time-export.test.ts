import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { TurnRecord } from "../shared/time-model";
import { buildTimeExport, escapeCsvCell, formatTimeCsv, formatTimeJson } from "./time-export";
import { aggregateTimeReport } from "./time-tracker";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("time-export", () => {
  it("escapes CSV cells containing commas, quotes, and newlines", () => {
    expect(escapeCsvCell("plain")).toBe("plain");
    expect(escapeCsvCell('a, "b"')).toBe('"a, ""b"""');
    expect(escapeCsvCell("line1\nline2")).toBe('"line1\nline2"');
  });

  it("exports UTF-8 BOM CSV and valid JSON files", async () => {
    const base = Date.UTC(2026, 11, 1, 9, 0, 0);
    const records: TurnRecord[] = [
      {
        id: "r1",
        projectId: "p1",
        projectName: "합성데이터, 프로젝트",
        projectRoot: "/work/synth",
        workspaceId: "ws1",
        agentId: "ag1",
        provider: "claude",
        family: "claude",
        model: "claude-opus-4-6",
        accountId: "c1",
        accountLabel: "Work Claude",
        startedAtMs: base,
        endedAtMs: base + 125_000,
        durationMs: 125_000,
        outcome: "completed",
        background: false,
      },
    ];
    const report = aggregateTimeReport(records, { preset: "today" }, { nowMs: base + 300_000, timeZone: "UTC" });

    const csv = formatTimeCsv(report, records, "summary");
    expect(csv.content.startsWith("\uFEFF")).toBe(true);
    expect(csv.content).toContain('"합성데이터, 프로젝트"');
    expect(csv.content).toContain("00:02:05");
    expect(csv.rowCount).toBe(1);

    const json = formatTimeJson(report, records, "raw");
    const parsed = JSON.parse(json.content) as { records: TurnRecord[]; totals: { activeTurnMs: number } };
    expect(parsed.records).toHaveLength(1);
    expect(parsed.totals.activeTurnMs).toBe(125_000);

    const dir = await mkdtemp(join(tmpdir(), "paseo-export-test-"));
    tempDirs.push(dir);
    const saved = await buildTimeExport({
      report,
      records,
      format: "csv",
      granularity: "summary",
      saveToDisk: true,
      outputDir: () => dir,
    });
    expect(saved.savedPath).not.toBeNull();
    expect(await readFile(saved.savedPath!, "utf8")).toBe(csv.content);
  });
});
