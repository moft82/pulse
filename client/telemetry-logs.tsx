import { useTranslation } from "@getpaseo/plugin/client";
import { TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { formatDurationMs } from "../shared/format";
import { FAMILY_LABEL } from "../shared/model";
import { formatTokensCompact } from "../shared/opencodex";
import { formatUsd } from "../shared/pricing";
import { resolveProviderIconId } from "../shared/provider-icons";
import { getTelemetryLogs } from "../shared/rpc";
import type { TelemetryLogEntry, TelemetryLogsResponse } from "../shared/telemetry";
import type { TimeFilter, TurnOutcome } from "../shared/time-model";
import { ProviderIcon } from "./provider-icon";
import { describe, type AccountsStore } from "./store";
import { messages } from "./translations";
import { Badge, Button, Card, SegmentedTabs, TABULAR_NUMS, useText, type Theme } from "./ui";

const PAGE_LIMIT = 50;

function formatLogTime(ms: number): string {
  const d = new Date(ms);
  const mon = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  return `${mon}-${day} ${hh}:${mm}:${ss}`;
}

function outcomeTone(outcome: TurnOutcome): "ok" | "danger" | "warning" {
  switch (outcome) {
    case "completed":
      return "ok";
    case "failed":
      return "danger";
    case "canceled":
    case "interrupted":
    default:
      return "warning";
  }
}

export function TelemetryLogsPanel({
  theme,
  store,
  filter,
  refreshNonce,
}: {
  theme: Theme;
  store: AccountsStore;
  filter: TimeFilter;
  refreshNonce: number;
}) {
  const text = useText(theme);
  const toast = useToast();
  const { t } = useTranslation(messages);
  const [outcomeFilter, setOutcomeFilter] = useState<TurnOutcome | "all">("all");
  const [modelFilter, setModelFilter] = useState<string>("all");
  const [searchInput, setSearchInput] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
  const [data, setData] = useState<TelemetryLogsResponse | null>(null);
  const [entries, setEntries] = useState<TelemetryLogEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const outcomeLabel = (outcome: TurnOutcome): string => {
    switch (outcome) {
      case "completed":
        return t("logsCompleted");
      case "failed":
        return t("logsFailed");
      case "canceled":
        return t("logsCanceled");
      case "interrupted":
        return t("logsInterrupted");
    }
  };

  const fetchLogs = useCallback(
    async (offset: number, append: boolean) => {
      if (append) setLoadingMore(true);
      else setLoading(true);
      try {
        const res = await store.rpc(
          getTelemetryLogs,
          {
            ...filter,
            ...(outcomeFilter === "all" ? {} : { outcome: outcomeFilter }),
            ...(modelFilter === "all" ? {} : { model: modelFilter }),
            ...(appliedSearch ? { search: appliedSearch } : {}),
            limit: PAGE_LIMIT,
            offset,
          },
          { skipStateRefresh: true },
        );
        setData(res);
        setEntries((prev) => (append ? [...prev, ...res.entries] : res.entries));
      } catch (error) {
        toast.error(describe(error));
      } finally {
        if (append) setLoadingMore(false);
        else setLoading(false);
      }
    },
    [filter, outcomeFilter, modelFilter, appliedSearch, store, toast],
  );

  useEffect(() => {
    void fetchLogs(0, false);
  }, [fetchLogs, refreshNonce]);

  const outcomeOptions: ReadonlyArray<{ id: TurnOutcome | "all"; label: string }> = [
    { id: "all", label: t("logsAllOutcomes") },
    { id: "completed", label: t("logsCompleted") },
    { id: "failed", label: t("logsFailed") },
    { id: "canceled", label: t("logsCanceled") },
    { id: "interrupted", label: t("logsInterrupted") },
  ];

  const models = data?.availableModels.slice(0, 6) ?? [];
  const summary = data?.summary;

  return (
    <View style={{ gap: 12 }}>
      {/* Outcome, model, and search filters */}
      <Card theme={theme} padding={12}>
        <View style={{ gap: 10 }}>
          <SegmentedTabs<TurnOutcome | "all">
            theme={theme}
            variant="subtle"
            value={outcomeFilter}
            options={outcomeOptions}
            onChange={setOutcomeFilter}
          />

          {models.length > 1 ? (
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              <Button
                theme={theme}
                size="small"
                tone={modelFilter === "all" ? "primary" : "secondary"}
                label={t("logsAllModels")}
                onPress={() => setModelFilter("all")}
              />
              {models.map((m) => (
                <Button
                  key={m}
                  theme={theme}
                  size="small"
                  tone={modelFilter === m ? "primary" : "secondary"}
                  label={m}
                  onPress={() => setModelFilter(m)}
                />
              ))}
            </View>
          ) : null}

          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <TextInput
              value={searchInput}
              onChangeText={setSearchInput}
              placeholder={t("logsSearchPlaceholder")}
              placeholderTextColor={theme.colors.foregroundMuted}
              style={{
                flex: 1,
                color: theme.colors.foreground,
                backgroundColor: theme.colors.surface0,
                borderColor: theme.colors.border,
                borderWidth: 1,
                borderRadius: 8,
                paddingHorizontal: 10,
                paddingVertical: 6,
                fontSize: 12,
              }}
            />
            <Button
              theme={theme}
              size="small"
              tone="primary"
              icon="Search"
              label={t("logsSearchBtn")}
              onPress={() => setAppliedSearch(searchInput.trim())}
            />
          </View>
        </View>
      </Card>

      {/* Latency & Reliability KPI row */}
      {summary ? (
        <View style={{ flexDirection: "row", gap: 10, flexWrap: "wrap" }}>
          <View style={{ flex: 1, minWidth: 140 }}>
            <Card theme={theme} padding={12}>
              <Text style={text.small}>{t("logsLatencyKpi")}</Text>
              <Text style={[text.title, TABULAR_NUMS]}>
                {formatDurationMs(summary.p50DurationMs)} / {formatDurationMs(summary.p95DurationMs)}
              </Text>
              <Text style={[text.small, TABULAR_NUMS]}>
                p99 {formatDurationMs(summary.p99DurationMs)} · max {formatDurationMs(summary.maxDurationMs)}
              </Text>
            </Card>
          </View>

          <View style={{ flex: 1, minWidth: 140 }}>
            <Card theme={theme} padding={12}>
              <Text style={text.small}>{t("logsErrorRateKpi")}</Text>
              <Text
                style={[
                  text.title,
                  TABULAR_NUMS,
                  { color: summary.errorRatePct >= 10 ? theme.colors.statusDanger : theme.colors.foreground },
                ]}
              >
                {summary.errorRatePct}%
              </Text>
              <Text style={[text.small, TABULAR_NUMS]}>
                {summary.failedCount}/{summary.totalCount} {t("failLabel")}
              </Text>
            </Card>
          </View>

          <View style={{ flex: 1, minWidth: 140 }}>
            <Card theme={theme} padding={12}>
              <Text style={text.small}>{t("logsCacheHitKpi")}</Text>
              <Text style={[text.title, TABULAR_NUMS]}>{summary.cacheHitRatePct}%</Text>
              <Text style={[text.small, TABULAR_NUMS]}>
                {formatUsd(summary.cacheSavingsUsd)} {t("cacheSavedShort")}
              </Text>
            </Card>
          </View>

          <View style={{ flex: 1, minWidth: 140 }}>
            <Card theme={theme} padding={12}>
              <Text style={text.small}>{t("logsThroughputKpi")}</Text>
              <Text style={[text.title, TABULAR_NUMS]}>{summary.avgTokensPerSec} tok/s</Text>
              <Text style={[text.small, TABULAR_NUMS]}>
                {data?.totalMatched ?? 0} {t("logsMatchedSuffix")}
              </Text>
            </Card>
          </View>
        </View>
      ) : null}

      {/* Turn / Request log rows */}
      {loading && entries.length === 0 ? (
        <Card theme={theme}>
          <Text style={text.muted}>{t("loadingReport")}</Text>
        </Card>
      ) : entries.length === 0 ? (
        <Card theme={theme}>
          <Text style={text.muted}>{t("logsNoEntries")}</Text>
        </Card>
      ) : (
        <Card theme={theme} padding={0}>
          {entries.map((entry, index) => {
            const expanded = expandedId === entry.id;
            return (
              <Pressable
                key={entry.id}
                onPress={() => setExpandedId((cur) => (cur === entry.id ? null : entry.id))}
                style={{
                  paddingHorizontal: 14,
                  paddingVertical: 10,
                  gap: 6,
                  borderTopWidth: index > 0 ? 1 : 0,
                  borderTopColor: theme.colors.border,
                  backgroundColor: expanded ? theme.colors.surface2 : "transparent",
                }}
              >
                <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap", flex: 1, minWidth: 180 }}>
                    <Text style={[text.small, TABULAR_NUMS]}>{formatLogTime(entry.endedAtMs)}</Text>
                    <Badge theme={theme} label={outcomeLabel(entry.outcome)} tone={outcomeTone(entry.outcome)} />
                    {resolveProviderIconId(entry.family) ? (
                      <ProviderIcon id={resolveProviderIconId(entry.family)!} size={14} theme={theme} />
                    ) : null}
                    <Badge theme={theme} label={FAMILY_LABEL[entry.family]} tone="accent" />
                    <Text style={text.strong} numberOfLines={1}>
                      {entry.model ?? entry.provider}
                    </Text>
                    <Text style={text.small} numberOfLines={1}>
                      {entry.projectName}
                    </Text>
                    {entry.groupName ? <Badge theme={theme} label={entry.groupName} tone="muted" /> : null}
                  </View>

                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <Text style={[text.strong, TABULAR_NUMS]}>{formatDurationMs(entry.durationMs)}</Text>
                    {entry.totalTokens > 0 ? (
                      <Text style={[text.small, TABULAR_NUMS]}>
                        {formatTokensCompact(entry.totalTokens)} {t("tokensTotalLabel")}
                      </Text>
                    ) : null}
                    {entry.estimatedCostUsd > 0 ? (
                      <Text style={[text.small, TABULAR_NUMS]}>{formatUsd(entry.estimatedCostUsd)}</Text>
                    ) : null}
                  </View>
                </View>

                {entry.errorMessage && !expanded ? (
                  <Text style={[text.small, { color: theme.colors.statusDanger }]} numberOfLines={1}>
                    {entry.errorMessage}
                  </Text>
                ) : null}

                {expanded ? (
                  <View style={{ borderTopWidth: 1, borderTopColor: theme.colors.border, paddingTop: 8, gap: 6 }}>
                    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
                      <Text style={[text.small, TABULAR_NUMS]}>
                        {`${t("logsTokIn")}: ${entry.inputTokens} · ${t("logsTokOut")}: ${entry.outputTokens} · ${t("logsTokCacheR")}: ${entry.cacheReadTokens} · ${t("logsTokCacheW")}: ${entry.cacheWriteTokens}`}
                        {entry.reasoningTokens > 0 ? ` · ${t("logsTokReason")}: ${entry.reasoningTokens}` : ""}
                      </Text>
                      {entry.tokensPerSec > 0 ? (
                        <Text style={[text.small, TABULAR_NUMS]}>{`${entry.tokensPerSec} tok/s`}</Text>
                      ) : null}
                      {entry.cacheSavingsUsd > 0 ? (
                        <Text style={[text.small, TABULAR_NUMS]}>
                          {`${formatUsd(entry.cacheSavingsUsd)} ${t("cacheSavedShort")}`}
                        </Text>
                      ) : null}
                    </View>
                    <Text style={text.small} numberOfLines={1}>
                      {[entry.accountLabel, entry.deviceLabel, entry.projectRoot, entry.id].filter(Boolean).join(" · ")}
                    </Text>
                    {entry.errorMessage ? (
                      <View
                        style={{
                          padding: 8,
                          borderRadius: 8,
                          borderWidth: 1,
                          borderColor: theme.colors.statusDanger,
                          backgroundColor: theme.colors.surface0,
                        }}
                      >
                        <Text style={[text.small, { color: theme.colors.statusDanger }]}>{entry.errorMessage}</Text>
                      </View>
                    ) : null}
                  </View>
                ) : null}
              </Pressable>
            );
          })}
        </Card>
      )}

      {data?.hasMore ? (
        <View style={{ alignItems: "center" }}>
          <Button
            theme={theme}
            size="small"
            busy={loadingMore}
            label={`${t("logsLoadMore")} (${entries.length}/${data.totalMatched})`}
            onPress={() => void fetchLogs(entries.length, true)}
          />
        </View>
      ) : null}
    </View>
  );
}
