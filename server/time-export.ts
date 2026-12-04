import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { formatDurationMs, formatHms } from "../shared/format";
import { FAMILY_LABEL } from "../shared/model";
import { formatTokensCompact } from "../shared/opencodex";
import { formatUsd } from "../shared/pricing";
import type { TimeExportFormat, TimeExportGranularity, TimeExportResult, TimeReport, TurnRecord } from "../shared/time-model";
import { exportsDir } from "./paths";

const UTF8_BOM = "\uFEFF";

export function escapeCsvCell(value: string | number | null | undefined): string {
  const text = value === null || value === undefined ? "" : String(value);
  if (/[",\n\r]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

function csvRow(cells: ReadonlyArray<string | number | null | undefined>): string {
  return cells.map(escapeCsvCell).join(",");
}

function mdCell(value: string): string {
  return value.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

export function formatTimeCsv(
  report: TimeReport,
  records: readonly TurnRecord[],
  granularity: TimeExportGranularity,
): { content: string; rowCount: number } {
  const lines: string[] = [];
  if (granularity === "raw") {
    lines.push(
      csvRow([
        "started_at",
        "ended_at",
        "project_name",
        "project_root",
        "family",
        "model",
        "account_label",
        "agent_id",
        "outcome",
        "duration_sec",
        "duration_hms",
        "input_tokens",
        "output_tokens",
        "cache_read_tokens",
        "cache_write_tokens",
        "total_tokens",
        "estimated_cost_usd",
      ]),
    );
    for (const rec of records) {
      lines.push(
        csvRow([
          new Date(rec.startedAtMs).toISOString(),
          new Date(rec.endedAtMs).toISOString(),
          rec.projectName,
          rec.projectRoot,
          rec.family,
          rec.model ?? "default",
          rec.accountLabel ?? "Default",
          rec.agentId,
          rec.outcome,
          Math.round(rec.durationMs / 1_000),
          formatHms(rec.durationMs),
          rec.inputTokens ?? 0,
          rec.outputTokens ?? 0,
          rec.cacheReadTokens ?? 0,
          rec.cacheWriteTokens ?? 0,
          rec.totalTokens ?? 0,
          rec.estimatedCostUsd ?? 0,
        ]),
      );
    }
    return { content: `${UTF8_BOM}${lines.join("\r\n")}\r\n`, rowCount: records.length };
  }

  lines.push(
    csvRow([
      "range_from",
      "range_to",
      "group_name",
      "project_name",
      "project_root",
      "family",
      "account_label",
      "turns",
      "active_turn_sec",
      "active_turn_hms",
      "wall_clock_sec",
      "wall_clock_hms",
      "total_tokens",
      "estimated_cost_usd",
    ]),
  );
  let rows = 0;
  for (const project of report.projects) {
    for (const account of project.byAccount) {
      lines.push(
        csvRow([
          report.range.from ?? "all",
          report.range.to ?? "now",
          project.groupName ?? "",
          project.projectName,
          project.projectRoot,
          account.family,
          account.accountLabel,
          account.turnCount,
          Math.round(account.activeTurnMs / 1_000),
          formatHms(account.activeTurnMs),
          Math.round(account.wallClockMs / 1_000),
          formatHms(account.wallClockMs),
          account.totalTokens,
          account.estimatedCostUsd,
        ]),
      );
      rows += 1;
    }
  }
  return { content: `${UTF8_BOM}${lines.join("\r\n")}\r\n`, rowCount: rows };
}

export function formatTimeJson(
  report: TimeReport,
  records: readonly TurnRecord[],
  granularity: TimeExportGranularity,
): { content: string; rowCount: number } {
  const payload = granularity === "raw" ? { ...report, records } : report;
  const rowCount = granularity === "raw" ? records.length : report.projects.length;
  return { content: `${JSON.stringify(payload, null, 2)}\n`, rowCount };
}

/** Generates a clean executive/client Markdown report ready for weekly updates, Notion, or summaries. */
export function formatTimeMarkdown(report: TimeReport): { content: string; rowCount: number } {
  const rangeLabel = report.range.from && report.range.to ? `${report.range.from} ~ ${report.range.to}` : report.range.preset;
  const failPct = report.totals.turnCount > 0 ? Math.round((report.totals.failedTurnCount / report.totals.turnCount) * 1000) / 10 : 0;

  const lines: string[] = [
    `# AI Project Usage Report (${rangeLabel})`,
    "",
    `- **Generated**: ${report.generatedAt} (${report.timeZone})`,
    `- **Total Wall-Clock Time (dedup)**: ${formatDurationMs(report.totals.wallClockMs)} (${formatHms(report.totals.wallClockMs)})`,
    `- **Total Active AI Turn Time**: ${formatDurationMs(report.totals.activeTurnMs)} (${report.totals.turnCount} turns, avg ${formatDurationMs(report.totals.avgTurnMs)}/turn)`,
    `- **Failed Turns / Wasted Time**: ${report.totals.failedTurnCount} (${failPct}%, ${formatDurationMs(report.totals.wastedTurnMs)})`,
    ...(report.totals.codingMs > 0
      ? [
          `- **Editor Coding (Keyboard)**: ${formatDurationMs(report.totals.codingMs)} · **Combined Total (dedup)**: ${formatDurationMs(report.totals.totalWorkMs)}`,
        ]
      : []),
    ...(report.totals.totalTokens > 0
      ? [
          `- **Tokens & Est. API Cost**: ${formatTokensCompact(report.totals.totalTokens)} (~${formatUsd(report.totals.estimatedCostUsd)}${report.totals.cacheSavingsUsd > 0 ? ` · ${formatUsd(report.totals.cacheSavingsUsd)} saved by cache` : ""})`,
        ]
      : []),
    "",
  ];

  if (report.groups.length > 0) {
    lines.push("## Client / Task Groups", "");
    lines.push("| Group | Projects | Wall-Clock | Active AI | Turns |");
    lines.push("|---|---:|---:|---:|---:|");
    for (const g of report.groups) {
      lines.push(
        `| ${mdCell(g.groupName)} | ${g.projectCount} | ${formatDurationMs(g.wallClockMs)} | ${formatDurationMs(g.activeTurnMs)} | ${g.turnCount} |`,
      );
    }
    lines.push("");
  }

  lines.push("## By Project", "");
  if (report.projects.length === 0) {
    lines.push("_No recorded turns in this period._", "");
  } else {
    lines.push("| Project | Group | Wall-Clock | Active AI | Turns | Fail % | Tokens | Est. Cost | Accounts |");
    lines.push("|---|---|---:|---:|---:|---:|---:|---:|---|");
    for (const p of report.projects) {
      const pFail = p.turnCount > 0 ? `${Math.round((p.failedTurnCount / p.turnCount) * 100)}%` : "0%";
      const accSummary = p.byAccount.map((a) => `${FAMILY_LABEL[a.family]}:${a.accountLabel}`).join(", ");
      lines.push(
        `| ${mdCell(p.projectName)} | ${mdCell(p.groupName ?? "-")} | ${formatDurationMs(p.wallClockMs)} | ${formatDurationMs(p.activeTurnMs)} | ${p.turnCount} | ${pFail} | ${p.totalTokens > 0 ? formatTokensCompact(p.totalTokens) : "-"} | ${p.totalTokens > 0 ? formatUsd(p.estimatedCostUsd) : "-"} | ${mdCell(accSummary)} |`,
      );
    }
    lines.push("");
  }

  if (report.byModel.length > 0) {
    lines.push("## By Model (Efficiency)", "");
    lines.push("| Provider | Model | Active AI | Turns | Avg Turn | Success % | Tokens | Est. Cost |");
    lines.push("|---|---|---:|---:|---:|---:|---:|---:|");
    for (const m of report.byModel) {
      lines.push(
        `| ${FAMILY_LABEL[m.family]} | ${mdCell(m.model)} | ${formatDurationMs(m.activeTurnMs)} | ${m.turnCount} | ${formatDurationMs(m.avgTurnMs)} | ${m.successRatePct}% | ${m.totalTokens > 0 ? formatTokensCompact(m.totalTokens) : "-"} | ${m.totalTokens > 0 ? formatUsd(m.estimatedCostUsd) : "-"} |`,
      );
    }
    lines.push("");
  }

  if (report.byDay.length > 0) {
    lines.push("## Daily Summary", "");
    lines.push("| Date | Wall-Clock | Active AI | Turns |");
    lines.push("|---|---:|---:|---:|");
    for (const d of report.byDay) {
      lines.push(`| ${d.date} | ${formatDurationMs(d.wallClockMs)} | ${formatDurationMs(d.activeTurnMs)} | ${d.turnCount} |`);
    }
    lines.push("");
  }

  return { content: `${lines.join("\n")}\n`, rowCount: report.projects.length };
}

export async function buildTimeExport(options: {
  report: TimeReport;
  records: readonly TurnRecord[];
  format: TimeExportFormat;
  granularity: TimeExportGranularity;
  saveToDisk: boolean;
  outputDir?: () => string;
}): Promise<TimeExportResult> {
  const stamp = options.report.generatedAt.replace(/[:.]/g, "-").slice(0, 19);
  const ext = options.format === "csv" ? "csv" : options.format === "markdown" ? "md" : "json";
  const filename = `paseo-time-${options.report.range.preset}-${options.granularity}-${stamp}.${ext}`;
  const mimeType =
    options.format === "csv"
      ? "text/csv;charset=utf-8"
      : options.format === "markdown"
        ? "text/markdown;charset=utf-8"
        : "application/json;charset=utf-8";

  const { content, rowCount } =
    options.format === "csv"
      ? formatTimeCsv(options.report, options.records, options.granularity)
      : options.format === "markdown"
        ? formatTimeMarkdown(options.report)
        : formatTimeJson(options.report, options.records, options.granularity);

  let savedPath: string | null = null;
  if (options.saveToDisk) {
    const dir = (options.outputDir ?? exportsDir)();
    await mkdir(dir, { recursive: true, mode: 0o700 });
    savedPath = join(dir, filename);
    await writeFile(savedPath, content, { encoding: "utf8", mode: 0o600 });
  }

  return { filename, mimeType, content, savedPath, rowCount };
}
