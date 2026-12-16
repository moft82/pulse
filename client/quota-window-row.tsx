import { useTranslation } from "@getpaseo/plugin/client";
import { Text, View } from "react-native";
import { formatDurationMs, formatPercent, formatResetIn } from "../shared/format";
import type { UsagePeriodSummary } from "../shared/model";
import { formatTokensCompact } from "../shared/opencodex";
import { formatUsd } from "../shared/pricing";
import type { MachineWindowQuota } from "../shared/quota-share";
import { messages } from "./translations";
import { Dot, ProgressBar, TABULAR_NUMS, toneColor, useText, type Theme } from "./ui";

export function formatLocalMachineShareLine(input: {
  local: UsagePeriodSummary;
  combined: UsagePeriodSummary;
  thisMachineLabel: string;
  actualTokensShort: string;
}): string {
  const denom =
    input.combined.actualTokens > 0
      ? input.combined.actualTokens
      : input.combined.totalTokens > 0
        ? input.combined.totalTokens
        : input.combined.wallClockMs;
  const numer =
    input.combined.actualTokens > 0
      ? input.local.actualTokens
      : input.combined.totalTokens > 0
        ? input.local.totalTokens
        : input.local.wallClockMs;
  const sharePct = denom > 0 ? Math.min(100, Math.round((numer / denom) * 100)) : 0;
  const tokStr =
    input.local.totalTokens > 0 ? ` · ${formatTokensCompact(input.local.actualTokens)} ${input.actualTokensShort}` : "";
  return `${input.thisMachineLabel}: ${formatDurationMs(input.local.wallClockMs)}${tokStr} (${sharePct}%)`;
}

function barTone(usedPercent: number): "ok" | "warning" | "danger" {
  return usedPercent >= 90 ? "danger" : usedPercent >= 70 ? "warning" : "ok";
}

function formatSubPercent(value: number): string {
  const clamped = Math.min(100, Math.max(0, value));
  if (clamped > 0 && clamped < 10) {
    return `${Math.round(clamped * 10) / 10}%`;
  }
  return formatPercent(clamped);
}

export function QuotaWindowRow({
  theme,
  label,
  usedPercent,
  resetsAt,
  machine,
  barHeight = 6,
  displayOnly = false,
  showResetPrefix = false,
  strongLabel = false,
}: {
  theme: Theme;
  label: string;
  usedPercent: number;
  resetsAt: string | null;
  machine?: MachineWindowQuota;
  barHeight?: number;
  displayOnly?: boolean;
  showResetPrefix?: boolean;
  strongLabel?: boolean;
}) {
  const text = useText(theme);
  const { t } = useTranslation(messages);
  const reset = formatResetIn(resetsAt);
  const barColor = toneColor(theme, barTone(usedPercent));

  const localParts: string[] = [];
  if (machine && machine.localTotalTokens > 0) {
    localParts.push(`${t("actualTokensShort")} ${formatTokensCompact(machine.localActualTokens)}`);
  }
  if (machine && machine.localWallClockMs > 0) {
    localParts.push(formatDurationMs(machine.localWallClockMs));
  }
  if (machine && machine.localEstimatedCostUsd > 0) {
    localParts.push(`~${formatUsd(machine.localEstimatedCostUsd)}`);
  }
  const localStats = localParts.length > 0 ? localParts.join(" · ") : null;

  const caption = (() => {
    if (!machine) return null;
    if (usedPercent <= 0 && machine.localTurnCount === 0) return null;
    const prefix = t("thisMachineLabel");

    if (machine.basis === "none") {
      if (usedPercent <= 0) return null;
      return `${prefix} 0% · ${t("otherDevicesLabel")} ${formatSubPercent(usedPercent)}`;
    }

    if (machine.basis === "gateway_share" || machine.basis === "synced_devices") {
      const mPct = machine.usedPercent ?? 0;
      const shareStr =
        machine.shareOfUsedPct !== null ? ` (${t("machineShareOfUsed")} ${formatSubPercent(machine.shareOfUsedPct)})` : "";
      const head = `${prefix} ~${formatSubPercent(mPct)}${shareStr}`;
      return localStats ? `${head} · ${localStats}` : head;
    }

    if (machine.basis === "tracked_delta" && machine.usedPercent !== null) {
      if (machine.isPartialSinceTracking) {
        const head = `${prefix} +${formatSubPercent(machine.usedPercent)} (${t("machineTrackedSince")})`;
        return localStats ? `${head} · ${localStats}` : head;
      }
      const shareStr =
        machine.shareOfUsedPct !== null ? ` (${t("machineShareOfUsed")} ${formatSubPercent(machine.shareOfUsedPct)})` : "";
      const head = `${prefix} ${formatSubPercent(machine.usedPercent)}${shareStr}`;
      return localStats ? `${head} · ${localStats}` : head;
    }

    // fallback: local_only
    const head = localStats ? `${prefix}: ${localStats}` : prefix;
    return `${head} · ${t("machineMeasuringShare")}`;
  })();

  return (
    <View style={{ gap: 3 }}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
        <Text style={[strongLabel ? text.strong : text.small, { opacity: displayOnly ? 0.75 : 1 }]} numberOfLines={1}>
          {label}
        </Text>
        <Text style={[text.small, TABULAR_NUMS]}>
          {formatPercent(usedPercent)}
          {reset ? (showResetPrefix ? ` · ${t("resetsPrefix")} ${reset}` : ` · ${reset}`) : ""}
        </Text>
      </View>
      <ProgressBar
        theme={theme}
        percent={usedPercent}
        color={barColor}
        height={barHeight}
        highlightPercent={machine?.usedPercent}
        highlightColor={theme.colors.accent}
      />
      {caption ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
          <Dot color={theme.colors.accent} size={5} />
          <Text style={[text.small, TABULAR_NUMS]} numberOfLines={1}>
            {caption}
          </Text>
        </View>
      ) : null}
    </View>
  );
}
