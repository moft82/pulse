import { useTranslation } from "@getpaseo/plugin/client";
import { copyText, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { formatStandupDigest } from "../shared/digest";
import { formatDurationMs } from "../shared/format";
import { FAMILY_LABEL, matchOpenCodexProviderKey, type StateView } from "../shared/model";
import { formatTokensCompact, type OpenCodexRange } from "../shared/opencodex";
import { formatUsd } from "../shared/pricing";
import { getTimeReport, refreshOpenCodexTelemetry, setActiveOpenCodexProfile } from "../shared/rpc";
import { resolveProviderIconId } from "../shared/provider-icons";
import { sliceActualTokens, type TimeReport } from "../shared/time-model";
import { AgyQuotaCard } from "./agy-quota-card";
import { OpenCodexStatusCard } from "./opencodex-status-card";
import { ProviderIcon } from "./provider-icon";
import { formatLocalMachineShareLine } from "./quota-window-row";
import { describe, type AccountsStore } from "./store";
import { messages } from "./translations";
import { Badge, Button, Card, ProgressBar, SegmentedTabs, TABULAR_NUMS, useText, type Theme } from "./ui";

export function OverviewTab({
  theme,
  state,
  store,
  onNavigate,
}: {
  theme: Theme;
  state: StateView;
  store: AccountsStore;
  onNavigate(tab: "time" | "projects"): void;
}) {
  const text = useText(theme);
  const toast = useToast();
  const { t } = useTranslation(messages);
  const [todayReport, setTodayReport] = useState<TimeReport | null>(null);
  const [weekReport, setWeekReport] = useState<TimeReport | null>(null);
  const [copying, setCopying] = useState(false);
  const [refreshingOcx, setRefreshingOcx] = useState(false);
  const [ocxRange, setOcxRange] = useState<OpenCodexRange>("7d");
  const [selectedOcxProvider, setSelectedOcxProvider] = useState<string>("all");

  useEffect(() => {
    if (state.opencodexTelemetry?.range) {
      setOcxRange(state.opencodexTelemetry.range);
    }
  }, [state.opencodexTelemetry?.range]);

  useEffect(() => {
    if (
      selectedOcxProvider !== "all" &&
      !state.opencodexTelemetry?.providers.some((p) => matchOpenCodexProviderKey(p.provider, selectedOcxProvider))
    ) {
      setSelectedOcxProvider("all");
    }
  }, [selectedOcxProvider, state.opencodexTelemetry?.providers]);

  const loadReports = useCallback(async () => {
    try {
      const [today, week] = await Promise.all([
        store.rpc(getTimeReport, { preset: "today" }, { skipStateRefresh: true }),
        store.rpc(getTimeReport, { preset: "week" }, { skipStateRefresh: true }),
      ]);
      setTodayReport(today);
      setWeekReport(week);
    } catch {
      // Non-fatal on initial mount; live state KPIs still render.
    }
  }, [store]);

  useEffect(() => {
    void loadReports();
  }, [loadReports]);

  const copyDigest = async (report: TimeReport | null, label: string) => {
    if (!report) return;
    setCopying(true);
    try {
      const digest = formatStandupDigest(report);
      await copyText(digest);
      toast.show(`${label} — ${t("digestCopied")}`, { variant: "success" });
    } catch (error) {
      toast.error(describe(error));
    } finally {
      setCopying(false);
    }
  };

  const todayWall = todayReport?.totals.wallClockMs ?? state.todayWallClockMs;
  const todayActive = todayReport?.totals.activeTurnMs ?? state.todayActiveTurnMs;
  const todayTurns = todayReport?.totals.turnCount ?? state.personalUsage?.today.turnCount ?? 0;
  const todayTotalTokens = todayReport?.totals.totalTokens ?? state.personalUsage?.today.totalTokens ?? 0;
  const todayActualTokens = todayReport
    ? sliceActualTokens(todayReport.totals)
    : (state.personalUsage?.today.actualTokens ?? 0);
  const todayCost = todayReport?.totals.estimatedCostUsd ?? state.personalUsage?.today.estimatedCostUsd ?? 0;

  const weekWall = weekReport?.totals.wallClockMs ?? state.personalUsage?.week.wallClockMs ?? 0;
  const weekActive = weekReport?.totals.activeTurnMs ?? state.personalUsage?.week.activeTurnMs ?? 0;
  const weekTurns = weekReport?.totals.turnCount ?? state.personalUsage?.week.turnCount ?? 0;
  const weekTotalTokens = weekReport?.totals.totalTokens ?? state.personalUsage?.week.totalTokens ?? 0;
  const weekActualTokens = weekReport
    ? sliceActualTokens(weekReport.totals)
    : (state.personalUsage?.week.actualTokens ?? 0);
  const weekCost = weekReport?.totals.estimatedCostUsd ?? state.personalUsage?.week.estimatedCostUsd ?? 0;
  const weekRangeLabel =
    weekReport?.range.from && weekReport?.range.to
      ? `${weekReport.range.from.slice(5)} ~ ${weekReport.range.to.slice(5)}`
      : state.personalUsage?.weekFromDate && state.personalUsage?.weekToDate
        ? `${state.personalUsage.weekFromDate.slice(5)} ~ ${state.personalUsage.weekToDate.slice(5)}`
        : null;
  const maxTodayProjectMs = todayReport ? Math.max(1, ...todayReport.projects.map((p) => p.wallClockMs)) : 1;

  const refreshOcx = async (targetRange: OpenCodexRange = ocxRange) => {
    setRefreshingOcx(true);
    try {
      await store.rpc(refreshOpenCodexTelemetry, { range: targetRange });
    } catch (error) {
      toast.error(describe(error));
    } finally {
      setRefreshingOcx(false);
    }
  };

  const changeOcxRange = (nextRange: OpenCodexRange) => {
    setOcxRange(nextRange);
    void refreshOcx(nextRange);
  };

  const ocxTel = state.opencodexTelemetry;
  const isOcxGateway = state.opencodexConnection === "gateway";
  const expectedOcxSource = isOcxGateway ? "remote-gateway" : "local-cli";
  const ocxStatus = state.opencodexStatus?.source === expectedOcxSource ? state.opencodexStatus : null;
  const ocxProvidersCount = ocxStatus?.providers.length ?? 0;
  const ocxAccountsCount = ocxStatus?.accounts.length ?? 0;
  const ocxReadyAccounts =
    ocxStatus?.accounts.filter(
      (a) => !a.paused && !a.needsReauth && !a.validationPending && (a.peakUsedPercent === null || a.peakUsedPercent < 100),
    ).length ?? 0;
  const activeOcxProfile = state.opencodexProfiles.find((p) => p.id === state.activeOpencodexProfileId) ?? null;

  return (
    <View style={{ gap: 14 }}>
      {/* Hero Telemetry KPIs */}
      <View style={{ flexDirection: "row", gap: 10, flexWrap: "wrap" }}>
        <View style={{ flex: 1, minWidth: 165 }}>
          <Card theme={theme} padding={12}>
            <Text style={text.small}>{t("todayUsageTitle")}</Text>
            <Text style={[text.title, TABULAR_NUMS]}>
              {formatDurationMs(todayWall)}
              {todayTotalTokens > 0 ? ` · ${formatTokensCompact(todayActualTokens)} ${t("actualTokensShort")}` : ""}
            </Text>
            <Text style={[text.small, TABULAR_NUMS]}>
              {t("activeShort")} {formatDurationMs(todayActive)} · {todayTurns} {t("turnsUnit")}
              {todayTotalTokens > 0 ? ` · ~${formatUsd(todayCost)}` : ""}
              {state.activeTurnCount > 0 ? ` · ${state.activeTurnCount} ${t("liveLabel")}` : ""}
            </Text>
            {state.personalUsage?.hasRemoteDevices && state.personalUsage.localToday ? (
              <Text style={[text.small, TABULAR_NUMS]}>
                {formatLocalMachineShareLine({
                  local: state.personalUsage.localToday,
                  combined: state.personalUsage.today,
                  thisMachineLabel: t("thisMachineLabel"),
                  actualTokensShort: t("actualTokensShort"),
                })}
              </Text>
            ) : null}
          </Card>
        </View>
        <View style={{ flex: 1, minWidth: 165 }}>
          <Card theme={theme} padding={12}>
            <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
              <Text style={text.small}>{t("weekUsageTitle")}</Text>
              {weekRangeLabel ? <Text style={[text.small, TABULAR_NUMS]}>{weekRangeLabel}</Text> : null}
            </View>
            <Text style={[text.title, TABULAR_NUMS]}>
              {formatDurationMs(weekWall)}
              {weekTotalTokens > 0 ? ` · ${formatTokensCompact(weekActualTokens)} ${t("actualTokensShort")}` : ""}
            </Text>
            <Text style={[text.small, TABULAR_NUMS]}>
              {t("activeShort")} {formatDurationMs(weekActive)} · {weekTurns} {t("turnsUnit")}
              {weekTotalTokens > 0
                ? ` · ${t("totalTokensShort")} ${formatTokensCompact(weekTotalTokens)} · ~${formatUsd(weekCost)}`
                : ""}
            </Text>
            {state.personalUsage?.hasRemoteDevices && state.personalUsage.localWeek ? (
              <Text style={[text.small, TABULAR_NUMS]}>
                {formatLocalMachineShareLine({
                  local: state.personalUsage.localWeek,
                  combined: state.personalUsage.week,
                  thisMachineLabel: t("thisMachineLabel"),
                  actualTokensShort: t("actualTokensShort"),
                })}
              </Text>
            ) : null}
          </Card>
        </View>
        <View style={{ flex: 1, minWidth: 150 }}>
          <Card theme={theme} padding={12}>
            {isOcxGateway ? (
              <>
                <Text style={text.small}>{t("opencodexKpiTitle")}</Text>
                <Text style={[text.title, TABULAR_NUMS]}>
                  {!state.opencodexConfigured || !ocxStatus
                    ? "—"
                    : ocxProvidersCount > 0
                      ? `${ocxProvidersCount} ${t("opencodexProvidersCountSuffix")}`
                      : `${state.opencodexModels.length} ${t("opencodexModelsCountSuffix")}`}
                </Text>
                <Text style={[text.small, TABULAR_NUMS]} numberOfLines={1}>
                  {!state.opencodexConfigured
                    ? t("opencodexGatewayNotConfigured")
                    : !ocxStatus
                      ? t("opencodexStatusLoading")
                      : ocxStatus.proxyRunning
                        ? t("opencodexGatewayConnected")
                        : t("opencodexGatewayDisconnected")}
                </Text>
              </>
            ) : (
              <>
                <Text style={text.small}>{t("opencodexKpiTitle")}</Text>
                <Text style={[text.title, TABULAR_NUMS]}>
                  {!ocxStatus
                    ? "—"
                    : ocxAccountsCount > 0
                      ? `${ocxReadyAccounts} / ${ocxAccountsCount}`
                      : `${ocxProvidersCount} ${t("opencodexProvidersCountSuffix")}`}
                </Text>
                <Text style={[text.small, TABULAR_NUMS]} numberOfLines={1}>
                  {!ocxStatus
                    ? t("opencodexStatusLoading")
                    : !ocxStatus.available
                      ? t("cliNotFound")
                      : ocxStatus.proxyRunning
                        ? `${t("opencodexProxyRunning")} · ${ocxProvidersCount} ${t("opencodexProvidersCountSuffix")}`
                        : t("opencodexProxyStopped")}
                </Text>
              </>
            )}
          </Card>
        </View>
      </View>

      {/* Quick Standup Digest bar */}
      <Card theme={theme} padding={12}>
        <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <View style={{ flex: 1, minWidth: 180, gap: 2 }}>
            <Text style={text.strong}>{t("standupDigestTitle")}</Text>
            <Text style={text.small}>{t("standupDigestDesc")}</Text>
          </View>
          <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
            <Button
              theme={theme}
              size="small"
              tone="primary"
              icon="Copy"
              busy={copying}
              disabled={!todayReport}
              label={t("copyDailyDigest")}
              onPress={() => void copyDigest(todayReport, t("presetToday"))}
            />
            <Button
              theme={theme}
              size="small"
              icon="Copy"
              busy={copying}
              disabled={!weekReport}
              label={t("copyWeeklyDigest")}
              onPress={() => void copyDigest(weekReport, t("presetWeek"))}
            />
          </View>
        </View>
      </Card>

      {/* OpenCodex Gateway & Telemetry Card */}
      <Card theme={theme}>
          <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <ProviderIcon id="ocx" size={16} theme={theme} />
              <Text style={text.heading}>{t("opencodexCardTitle")}</Text>
              <Badge
                theme={theme}
                label={
                  !isOcxGateway
                    ? t("opencodexLocalSource")
                    : activeOcxProfile
                      ? activeOcxProfile.name
                      : t("opencodexGatewaySource")
                }
                tone={isOcxGateway && (activeOcxProfile || state.opencodexConfigured) ? "accent" : "muted"}
              />
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <SegmentedTabs<OpenCodexRange>
                theme={theme}
                variant="subtle"
                value={ocxRange}
                options={[
                  { id: "today", label: t("presetToday") },
                  { id: "7d", label: t("preset7d") },
                  { id: "30d", label: t("preset30d") },
                  { id: "all", label: t("presetAll") },
                ]}
                onChange={changeOcxRange}
              />
              <Button
                theme={theme}
                size="small"
                icon="RefreshCw"
                busy={refreshingOcx}
                label={t("refresh")}
                onPress={() => void refreshOcx()}
              />
            </View>
          </View>

          {isOcxGateway && state.opencodexProfiles.length > 0 ? (
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              {state.opencodexProfiles.map((prof) => {
                const isAct = prof.id === state.activeOpencodexProfileId;
                return (
                  <Pressable
                    key={prof.id}
                    onPress={() =>
                      void store
                        .rpc(setActiveOpenCodexProfile, { profileId: isAct ? null : prof.id })
                        .then(() => store.rpc(refreshOpenCodexTelemetry, { range: ocxRange }))
                        .catch((e) => toast.error(describe(e)))
                    }
                  >
                    <Badge theme={theme} label={isAct ? `${prof.name} · ${t("opencodexActiveBadge")}` : prof.name} tone={isAct ? "ok" : "muted"} />
                  </Pressable>
                );
              })}
            </View>
          ) : null}

          {ocxTel && ocxTel.requests > 0 ? (
            <View style={{ gap: 10 }}>
              {/* Overall summary */}
              <View style={{ flexDirection: "row", gap: 12, flexWrap: "wrap" }}>
                <Text style={[text.small, TABULAR_NUMS]}>
                  {t("opencodexRequestsLabel")}: {ocxTel.requests}
                  {ocxTel.failedRequests > 0 ? ` (${ocxTel.failedRequests} fail)` : ""}
                </Text>
                <Text style={[text.small, TABULAR_NUMS]}>
                  {t("opencodexTokensLabel")}: {formatTokensCompact(ocxTel.totalTokens)}
                </Text>
                {ocxTel.cacheHitRatePct !== null ? (
                  <Text style={[text.small, TABULAR_NUMS]}>
                    {t("opencodexCacheLabel")}: {ocxTel.cacheHitRatePct}%
                  </Text>
                ) : null}
                {ocxTel.avgTtftMs !== null ? (
                  <Text style={[text.small, TABULAR_NUMS]}>
                    {t("opencodexTtftLabel")}: {ocxTel.avgTtftMs}ms
                  </Text>
                ) : null}
                {ocxTel.estimatedCostUsd !== null ? (
                  <Text style={[text.small, TABULAR_NUMS]}>~{formatUsd(ocxTel.estimatedCostUsd)}</Text>
                ) : null}
              </View>

              {/* Usage by Provider */}
              {ocxTel.providers.length > 0 ? (
                <View style={{ gap: 6 }}>
                  <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <Text style={text.strong}>{t("opencodexUsageByProviderTitle")}</Text>
                    <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
                      <Button
                        theme={theme}
                        size="small"
                        tone={selectedOcxProvider === "all" ? "primary" : "secondary"}
                        label={t("opencodexAllProviders")}
                        onPress={() => setSelectedOcxProvider("all")}
                      />
                      {ocxTel.providers.map((p) => {
                        const isSel = matchOpenCodexProviderKey(p.provider, selectedOcxProvider);
                        return (
                          <Button
                            key={p.provider}
                            theme={theme}
                            size="small"
                            tone={isSel ? "primary" : "secondary"}
                            label={p.provider}
                            onPress={() => setSelectedOcxProvider(isSel ? "all" : p.provider)}
                          />
                        );
                      })}
                    </View>
                  </View>

                  <View style={{ gap: 6 }}>
                    {ocxTel.providers.map((p) => {
                      const selected =
                        selectedOcxProvider !== "all" && matchOpenCodexProviderKey(p.provider, selectedOcxProvider);
                      const providerIconId = resolveProviderIconId(p.provider);
                      return (
                        <Pressable
                          key={p.provider}
                          onPress={() => setSelectedOcxProvider(selected ? "all" : p.provider)}
                          style={{
                            padding: 10,
                            borderRadius: 8,
                            borderWidth: 1,
                            borderColor: selected ? theme.colors.accent : theme.colors.border,
                            backgroundColor: selected ? theme.colors.surface2 : theme.colors.surface0,
                            gap: 5,
                          }}
                        >
                          <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                              {providerIconId ? <ProviderIcon id={providerIconId} size={14} theme={theme} /> : null}
                              <Badge theme={theme} label={p.provider} tone={selected ? "accent" : "ok"} />
                              {p.modelCount > 0 ? (
                                <Badge theme={theme} label={`${p.modelCount} ${t("opencodexModelsCountSuffix")}`} tone="muted" />
                              ) : null}
                              {p.sharePct !== null ? (
                                <Badge theme={theme} label={`${p.sharePct}% ${t("opencodexShareSuffix")}`} tone="muted" />
                              ) : null}
                            </View>
                            <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                              <Text style={[text.strong, TABULAR_NUMS]}>
                                {formatTokensCompact(p.totalTokens)} {t("tokensTotalLabel")} · {p.requests} req
                                {p.failedRequests > 0 ? ` (${p.failedRequests} fail)` : ""}
                              </Text>
                              {p.estimatedCostUsd !== null ? (
                                <Text style={[text.strong, TABULAR_NUMS]}>~{formatUsd(p.estimatedCostUsd)}</Text>
                              ) : null}
                            </View>
                          </View>

                          {p.sharePct !== null ? (
                            <ProgressBar theme={theme} percent={p.sharePct} color={theme.colors.accent} height={4} />
                          ) : null}

                          <View style={{ flexDirection: "row", gap: 10, flexWrap: "wrap" }}>
                            <Text style={[text.small, TABULAR_NUMS]}>
                              in {formatTokensCompact(p.inputTokens)} · out {formatTokensCompact(p.outputTokens)} · cache{" "}
                              {formatTokensCompact(p.cachedInputTokens)}
                            </Text>
                            {p.cacheHitRatePct !== null ? (
                              <Text style={[text.small, TABULAR_NUMS]}>
                                {t("opencodexCacheLabel")}: {p.cacheHitRatePct}%
                              </Text>
                            ) : null}
                            {p.throughputTps !== null ? (
                              <Text style={[text.small, TABULAR_NUMS]}>
                                {t("opencodexThroughputLabel")}: {p.throughputTps} tok/s
                              </Text>
                            ) : p.avgTtftMs !== null ? (
                              <Text style={[text.small, TABULAR_NUMS]}>
                                {t("opencodexTtftLabel")}: {p.avgTtftMs}ms
                              </Text>
                            ) : null}
                          </View>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>
              ) : null}

              {/* Models breakdown (filtered by selected provider when chosen) */}
              {(() => {
                const visibleModels =
                  selectedOcxProvider === "all"
                    ? ocxTel.models.slice(0, 6)
                    : ocxTel.models
                        .filter((m) => matchOpenCodexProviderKey(m.provider, selectedOcxProvider))
                        .slice(0, 10);
                if (visibleModels.length === 0) return null;
                return (
                  <View style={{ gap: 4 }}>
                    <Text style={text.small}>
                      {t("opencodexModelsBreakdownTitle")}
                      {selectedOcxProvider !== "all" ? ` · ${selectedOcxProvider}` : ""}
                    </Text>
                    {visibleModels.map((m) => {
                      const modelIconId = resolveProviderIconId(m.provider);
                      return (
                        <View key={`${m.provider}:${m.model}`} style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 140 }}>
                            {modelIconId ? <ProviderIcon id={modelIconId} size={13} theme={theme} /> : null}
                            <Badge theme={theme} label={m.provider} tone="accent" />
                            <Text style={text.strong} numberOfLines={1}>
                              {m.model}
                            </Text>
                          </View>
                          <Text style={[text.small, TABULAR_NUMS]}>
                            {formatTokensCompact(m.totalTokens)} tok · {m.requests} req
                            {m.cacheHitRatePct !== null ? ` · ${m.cacheHitRatePct}% cache` : ""}
                            {m.estimatedCostUsd !== null ? ` · ~${formatUsd(m.estimatedCostUsd)}` : ""}
                          </Text>
                        </View>
                      );
                    })}
                  </View>
                );
              })()}
            </View>
          ) : (
            <Text style={text.small}>{t("opencodexNoData")}</Text>
          )}

          {state.opencodexModels.length > 0 ? (
            <View style={{ gap: 4 }}>
              <Text style={text.small}>
                {t("opencodexModelsLabel")} ({state.opencodexModels.length})
              </Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {state.opencodexModels.slice(0, 10).map((m) => (
                  <Badge key={m.id} theme={theme} label={m.id} tone="muted" />
                ))}
                {state.opencodexModels.length > 10 ? (
                  <Badge theme={theme} label={`+${state.opencodexModels.length - 10}`} tone="muted" />
                ) : null}
              </View>
            </View>
          ) : null}
        </Card>

      {/* OpenCodex Runtime Status + Manual Antigravity Quota */}
      <View style={{ gap: 14 }}>
        <OpenCodexStatusCard theme={theme} state={state} store={store} />
        <AgyQuotaCard
          theme={theme}
          state={state}
          store={store}
          todayAgyMs={todayReport?.byFamily.find((f) => f.family === "agy")?.wallClockMs}
        />
      </View>

      {/* Today's Projects */}
      <Card theme={theme}>
        <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
          <Text style={text.heading}>{t("overviewTodayProjects")}</Text>
          <Pressable onPress={() => onNavigate("time")}>
            <Text style={[text.small, { color: theme.colors.accent }]}>{t("openFullReport")}</Text>
          </Pressable>
        </View>
        {!todayReport || todayReport.projects.length === 0 ? (
          <Text style={text.muted}>{t("noTurnsYet")}</Text>
        ) : (
          <View style={{ gap: 8 }}>
            {todayReport.projects.slice(0, 5).map((p) => (
              <View key={p.projectId} style={{ gap: 4 }}>
                <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
                    <Text style={text.strong} numberOfLines={1}>
                      {p.projectName}
                    </Text>
                    {p.groupName ? <Badge theme={theme} label={p.groupName} tone="accent" /> : null}
                  </View>
                  <Text style={[text.small, TABULAR_NUMS]}>
                    {t("wallShort")} {formatDurationMs(p.wallClockMs)} · {t("activeShort")} {formatDurationMs(p.activeTurnMs)} ({p.turnCount})
                  </Text>
                </View>
                <ProgressBar theme={theme} percent={(p.wallClockMs / maxTodayProjectMs) * 100} color={theme.colors.accent} height={5} />
              </View>
            ))}
          </View>
        )}
      </Card>

      {/* 7-day Model Efficiency Snapshot */}
      {weekReport && weekReport.byModel.length > 0 ? (
        <Card theme={theme}>
          <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
            <Text style={text.heading}>{t("modelEfficiencyTitle")} (7d)</Text>
            <Pressable onPress={() => onNavigate("time")}>
              <Text style={[text.small, { color: theme.colors.accent }]}>{t("openFullReport")}</Text>
            </Pressable>
          </View>
          <View style={{ gap: 8 }}>
            {weekReport.byModel.slice(0, 5).map((m) => (
              <View key={`${m.family}:${m.model}`} style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 140 }}>
                  {resolveProviderIconId(m.family) ? (
                    <ProviderIcon id={resolveProviderIconId(m.family)!} size={14} theme={theme} />
                  ) : null}
                  <Badge theme={theme} label={FAMILY_LABEL[m.family]} tone="accent" />
                  <Text style={text.strong} numberOfLines={1}>
                    {m.model}
                  </Text>
                </View>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                  <Text style={[text.small, TABULAR_NUMS]}>
                    {formatDurationMs(m.activeTurnMs)} · {t("avgShort")} {formatDurationMs(m.avgTurnMs)} ({m.turnCount})
                  </Text>
                  <Badge
                    theme={theme}
                    label={`${m.successRatePct}%`}
                    tone={m.successRatePct >= 95 ? "ok" : m.successRatePct >= 80 ? "warning" : "danger"}
                  />
                </View>
              </View>
            ))}
          </View>
        </Card>
      ) : null}
    </View>
  );
}
