import { useTranslation } from "@getpaseo/plugin/client";
import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { formatDurationMs } from "../shared/format";
import { formatTokensCompact } from "../shared/opencodex";
import { formatUsd } from "../shared/pricing";
import type { HourTimeSlice, RecentHourTimeSlice, TimeRangePreset } from "../shared/time-model";
import { messages } from "./translations";
import { Badge, Card, SegmentedTabs, TABULAR_NUMS, useText, type Theme } from "./ui";

interface NormalizedHourSlot {
  key: string;
  shortLabel: string;
  rangeLabel: string;
  activeTurnMs: number;
  wallClockMs: number;
  turnCount: number;
  actualTokens: number;
  cachedTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
}

function padHour(h: number): string {
  return String(h).padStart(2, "0");
}

function nextHourLabel(h: number): string {
  return h === 23 ? "24:00" : `${padHour(h + 1)}:00`;
}

export function HourlyUsageCard({
  theme,
  preset,
  byHour,
  recentHours,
}: {
  theme: Theme;
  preset: TimeRangePreset;
  byHour: readonly HourTimeSlice[];
  recentHours: readonly RecentHourTimeSlice[];
}) {
  const text = useText(theme);
  const { t } = useTranslation(messages);
  const canShowRecent = preset !== "today" && recentHours.length > 0;
  const [mode, setMode] = useState<"clock" | "recent">("clock");
  const [metric, setMetric] = useState<"time" | "tokens">("time");
  const [selectedKey, setSelectedKey] = useState<string | null>(null);

  const effectiveMode: "clock" | "recent" = canShowRecent ? mode : "clock";

  useEffect(() => {
    setSelectedKey(null);
  }, [preset, effectiveMode]);

  const slots: NormalizedHourSlot[] =
    effectiveMode === "recent"
      ? recentHours.map((r) => {
          const hh = padHour(r.hour);
          return {
            key: `recent:${r.hourKey}`,
            shortLabel: hh,
            rangeLabel: `${r.date.slice(5)} ${hh}:00–${nextHourLabel(r.hour)}`,
            activeTurnMs: r.activeTurnMs,
            wallClockMs: r.wallClockMs,
            turnCount: r.turnCount,
            actualTokens: r.actualTokens,
            cachedTokens: r.cachedTokens,
            totalTokens: r.totalTokens,
            estimatedCostUsd: r.estimatedCostUsd,
          };
        })
      : byHour.map((h) => {
          const hh = padHour(h.hour);
          return {
            key: `clock:${h.hour}`,
            shortLabel: hh,
            rangeLabel: `${hh}:00–${nextHourLabel(h.hour)}`,
            activeTurnMs: h.activeTurnMs,
            wallClockMs: h.wallClockMs,
            turnCount: h.turnCount,
            actualTokens: h.actualTokens,
            cachedTokens: h.cachedTokens,
            totalTokens: h.totalTokens,
            estimatedCostUsd: h.estimatedCostUsd,
          };
        });

  const hasAnyTokens = slots.some((s) => s.totalTokens > 0);
  const effectiveMetric: "time" | "tokens" = metric === "tokens" && hasAnyTokens ? "tokens" : "time";

  const valueOf = (s: NormalizedHourSlot): number =>
    effectiveMetric === "tokens"
      ? s.actualTokens > 0
        ? s.actualTokens
        : s.totalTokens
      : s.wallClockMs > 0
        ? s.wallClockMs
        : s.activeTurnMs;

  const activeSlots = slots.filter((s) => s.wallClockMs > 0 || s.activeTurnMs > 0 || s.turnCount > 0 || s.totalTokens > 0);
  const peakSlot = slots.reduce<NormalizedHourSlot | null>((best, cur) => {
    if (!best) return cur;
    return valueOf(cur) > valueOf(best) ? cur : best;
  }, null);
  const maxVal = Math.max(1, ...slots.map(valueOf));

  const selectedSlot =
    (selectedKey ? slots.find((s) => s.key === selectedKey) : null) ??
    peakSlot ??
    null;

  const tickIndices =
    slots.length >= 24 ? [0, 6, 12, 18, 23] : slots.length > 1 ? [0, Math.floor((slots.length - 1) / 2), slots.length - 1] : [0];

  return (
    <Card theme={theme}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <Text style={text.heading}>{t("hourlyUsageTitle")}</Text>
          {activeSlots.length > 0 ? (
            <Badge theme={theme} label={`${activeSlots.length} ${t("activeHoursLabel")}`} tone="muted" />
          ) : null}
          {peakSlot && valueOf(peakSlot) > 0 ? (
            <Badge
              theme={theme}
              label={`${t("peakHourLabel")} ${peakSlot.shortLabel}:00 · ${
                effectiveMetric === "tokens"
                  ? `${formatTokensCompact(valueOf(peakSlot))} ${t("actualTokensShort")}`
                  : formatDurationMs(valueOf(peakSlot))
              }`}
              tone="accent"
            />
          ) : null}
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          {canShowRecent ? (
            <SegmentedTabs<"clock" | "recent">
              theme={theme}
              variant="subtle"
              value={effectiveMode}
              options={[
                { id: "clock", label: t("hourlyByClock") },
                { id: "recent", label: t("hourlyRecent24h") },
              ]}
              onChange={setMode}
            />
          ) : null}
          {hasAnyTokens ? (
            <SegmentedTabs<"time" | "tokens">
              theme={theme}
              variant="subtle"
              value={effectiveMetric}
              options={[
                { id: "time", label: t("metricTime") },
                { id: "tokens", label: t("metricTokens") },
              ]}
              onChange={setMetric}
            />
          ) : null}
        </View>
      </View>

      {slots.length === 0 || activeSlots.length === 0 ? (
        <Text style={text.muted}>{t("noHourlyData")}</Text>
      ) : (
        <View style={{ gap: 8 }}>
          <View style={{ flexDirection: "row", alignItems: "flex-end", height: 84, gap: 3, paddingTop: 8 }}>
            {slots.map((slot) => {
              const val = valueOf(slot);
              const ratio = maxVal > 0 ? val / maxVal : 0;
              const barH = val > 0 ? Math.max(4, Math.round(ratio * 72)) : 2;
              const isSelected = selectedSlot?.key === slot.key;
              return (
                <Pressable
                  key={slot.key}
                  onPress={() => setSelectedKey(slot.key)}
                  style={{ flex: 1, height: "100%", justifyContent: "flex-end", alignItems: "center" }}
                >
                  <View
                    style={{
                      width: "100%",
                      height: barH,
                      borderRadius: 3,
                      backgroundColor: isSelected
                        ? theme.colors.accent
                        : val > 0
                          ? theme.colors.statusSuccess
                          : theme.colors.surface2,
                      opacity: val > 0 ? (isSelected ? 1 : 0.72) : 0.55,
                    }}
                  />
                </Pressable>
              );
            })}
          </View>

          <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
            {tickIndices.map((idx) => (
              <Text key={`tick-${idx}`} style={[text.small, TABULAR_NUMS]}>
                {slots[idx]?.shortLabel ?? ""}
              </Text>
            ))}
          </View>

          {selectedSlot ? (
            <View
              style={{
                backgroundColor: theme.colors.surface0,
                borderColor: theme.colors.border,
                borderWidth: 1,
                borderRadius: 8,
                paddingHorizontal: 10,
                paddingVertical: 8,
                gap: 3,
              }}
            >
              <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <Text style={[text.strong, TABULAR_NUMS]}>{selectedSlot.rangeLabel}</Text>
                <Text style={[text.small, TABULAR_NUMS]}>
                  {selectedSlot.turnCount} {t("turnsUnit")}
                  {selectedSlot.totalTokens > 0 ? ` · ~${formatUsd(selectedSlot.estimatedCostUsd)}` : ""}
                </Text>
              </View>
              <Text style={[text.small, TABULAR_NUMS]}>
                {t("wallShort")} {formatDurationMs(selectedSlot.wallClockMs)} · {t("activeShort")} {formatDurationMs(selectedSlot.activeTurnMs)}
                {selectedSlot.totalTokens > 0
                  ? ` · ${t("actualTokensShort")} ${formatTokensCompact(selectedSlot.actualTokens)} · ${t("cachedTokensShort")} ${formatTokensCompact(selectedSlot.cachedTokens)} (${t("totalTokensShort")} ${formatTokensCompact(selectedSlot.totalTokens)})`
                  : ""}
              </Text>
            </View>
          ) : null}
        </View>
      )}
    </Card>
  );
}
