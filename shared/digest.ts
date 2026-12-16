import { formatDurationMs } from "./format";
import { FAMILY_LABEL } from "./model";
import { formatTokensCompact } from "./opencodex";
import { formatUsd } from "./pricing";
import { sliceActualTokens, type TimeReport } from "./time-model";

/**
 * Generates a concise Markdown Standup / Daily-Weekly AI Digest ready to paste
 * into Slack, Notion, Linear, or GitHub updates.
 */
export function formatStandupDigest(report: TimeReport): string {
  const rangeLabel =
    report.range.from && report.range.to
      ? report.range.from === report.range.to
        ? report.range.from
        : `${report.range.from} ~ ${report.range.to}`
      : report.range.preset;
  const successRate =
    report.totals.turnCount > 0
      ? Math.round(((report.totals.turnCount - report.totals.failedTurnCount) / report.totals.turnCount) * 1000) / 10
      : 100;

  const lines: string[] = [
    `### Paseo Pulse — AI Work Digest (${rangeLabel})`,
    `- **Wall-Clock (dedup)**: ${formatDurationMs(report.totals.wallClockMs)} · **Active AI**: ${formatDurationMs(report.totals.activeTurnMs)} (${report.totals.turnCount} turns, avg ${formatDurationMs(report.totals.avgTurnMs)})`,
    `- **Reliability**: ${successRate}% success${report.totals.failedTurnCount > 0 ? ` (${report.totals.failedTurnCount} failed · ${formatDurationMs(report.totals.wastedTurnMs)} wasted)` : ""}`,
  ];

  if (report.totals.codingMs > 0) {
    const langTag =
      report.byLanguage.length > 0
        ? ` · Top: ${report.byLanguage
            .slice(0, 3)
            .map((l) => `${l.language} ${formatDurationMs(l.codingMs)}`)
            .join(", ")}`
        : "";
    lines.push(
      `- **Editor Coding (Keyboard)**: ${formatDurationMs(report.totals.codingMs)} · **Combined Total (dedup)**: ${formatDurationMs(report.totals.totalWorkMs)}${langTag}`,
    );
  }

  if (report.totals.totalTokens > 0) {
    const actualTokens = sliceActualTokens(report.totals);
    const actualTag =
      actualTokens !== report.totals.totalTokens ? ` · ${formatTokensCompact(actualTokens)} actual (excl. cache)` : "";
    lines.push(
      `- **Tokens & Est. API Cost**: ${formatTokensCompact(report.totals.totalTokens)} (~${formatUsd(report.totals.estimatedCostUsd)} API-equiv${report.totals.cacheSavingsUsd > 0 ? ` · ${formatUsd(report.totals.cacheSavingsUsd)} saved by cache` : ""}${actualTag})`,
    );
  }

  if (report.groups.length > 0) {
    lines.push("", "**By Group**");
    for (const g of report.groups.slice(0, 6)) {
      const costTag = g.totalTokens > 0 ? ` · ${formatTokensCompact(g.totalTokens)} (~${formatUsd(g.estimatedCostUsd)})` : "";
      lines.push(`- ${g.groupName}: ${formatDurationMs(g.wallClockMs)} wall / ${formatDurationMs(g.activeTurnMs)} AI (${g.turnCount} turns)${costTag}`);
    }
  }

  if (report.projects.length > 0) {
    lines.push("", "**By Project**");
    for (const p of report.projects.slice(0, 8)) {
      const groupTag = p.groupName ? ` [${p.groupName}]` : "";
      const costTag = p.totalTokens > 0 ? ` · ${formatTokensCompact(p.totalTokens)} (~${formatUsd(p.estimatedCostUsd)})` : "";
      const codingTag = p.codingMs > 0 ? ` · ${formatDurationMs(p.codingMs)} coding` : "";
      lines.push(`- **${p.projectName}**${groupTag}: ${formatDurationMs(p.wallClockMs)} wall / ${formatDurationMs(p.activeTurnMs)} AI (${p.turnCount} turns)${codingTag}${costTag}`);
    }
  }

  if (report.byModel.length > 0) {
    lines.push("", "**By Model**");
    for (const m of report.byModel.slice(0, 6)) {
      const costTag = m.totalTokens > 0 ? ` · ${formatTokensCompact(m.totalTokens)} · ~${formatUsd(m.estimatedCostUsd)}` : "";
      lines.push(
        `- ${FAMILY_LABEL[m.family]} · \`${m.model}\`: ${formatDurationMs(m.activeTurnMs)} (${m.turnCount} turns · avg ${formatDurationMs(m.avgTurnMs)} · ${m.successRatePct}% ok)${costTag}`,
      );
    }
  }

  return `${lines.join("\n")}\n`;
}
