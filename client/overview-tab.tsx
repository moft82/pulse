import { useTranslation } from "@getpaseo/plugin/client";
import { copyText, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { formatStandupDigest } from "../shared/digest";
import { formatDurationMs, formatPercent, peakUsage, roomLeft, roomTone } from "../shared/format";
import { FAMILY_LABEL, type Family, type StateView } from "../shared/model";
import { policyOf } from "../shared/policy";
import { getTimeReport } from "../shared/rpc";
import type { TimeReport } from "../shared/time-model";
import { describe, visibleFamilies, type AccountsStore } from "./store";
import { messages } from "./translations";
import { Badge, Button, Card, Dot, ProgressBar, TABULAR_NUMS, toneColor, useText, type Theme } from "./ui";

export function OverviewTab({
  theme,
  state,
  store,
  onNavigate,
}: {
  theme: Theme;
  state: StateView;
  store: AccountsStore;
  onNavigate(tab: "accounts" | "time" | "projects" | "agents"): void;
}) {
  const text = useText(theme);
  const toast = useToast();
  const { t } = useTranslation(messages);
  const [todayReport, setTodayReport] = useState<TimeReport | null>(null);
  const [weekReport, setWeekReport] = useState<TimeReport | null>(null);
  const [copying, setCopying] = useState(false);

  const loadReports = useCallback(async () => {
    try {
      const [today, week] = await Promise.all([
        store.rpc(getTimeReport, { preset: "today" }, { skipStateRefresh: true }),
        store.rpc(getTimeReport, { preset: "7d" }, { skipStateRefresh: true }),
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

  const activeFamilies: Family[] = visibleFamilies(state).filter(
    (f) => state.installed.includes(f) || state.accounts.some((a) => a.family === f),
  );
  const readyAccounts = state.accounts.filter((a) => a.status === "ready").length;
  const totalAccounts = state.accounts.length;
  const todayWall = todayReport?.totals.wallClockMs ?? state.todayWallClockMs;
  const todayActive = todayReport?.totals.activeTurnMs ?? 0;
  const todayTurns = todayReport?.totals.turnCount ?? 0;
  const maxTodayProjectMs = todayReport ? Math.max(1, ...todayReport.projects.map((p) => p.wallClockMs)) : 1;

  return (
    <View style={{ gap: 14 }}>
      {/* Hero Telemetry KPIs */}
      <View style={{ flexDirection: "row", gap: 10, flexWrap: "wrap" }}>
        <View style={{ flex: 1, minWidth: 150 }}>
          <Card theme={theme} padding={12}>
            <Text style={text.small}>{t("overviewTodayWall")}</Text>
            <Text style={[text.title, TABULAR_NUMS]}>{formatDurationMs(todayWall)}</Text>
            <Text style={[text.small, TABULAR_NUMS]}>
              {todayReport ? `${todayReport.totals.projectCount} ${t("projectsUnit")}` : `${state.activeTurnCount} ${t("liveLabel")}`}
            </Text>
          </Card>
        </View>
        <View style={{ flex: 1, minWidth: 150 }}>
          <Card theme={theme} padding={12}>
            <Text style={text.small}>{t("overviewTodayActive")}</Text>
            <Text style={[text.title, TABULAR_NUMS]}>{formatDurationMs(todayActive)}</Text>
            <Text style={[text.small, TABULAR_NUMS]}>
              {todayTurns} {t("turnsUnit")} · {state.activeTurnCount} {t("liveLabel")}
            </Text>
          </Card>
        </View>
        <View style={{ flex: 1, minWidth: 150 }}>
          <Card theme={theme} padding={12}>
            <Text style={text.small}>{t("overviewProvidersReady")}</Text>
            <Text style={[text.title, TABULAR_NUMS]}>
              {readyAccounts} / {totalAccounts}
            </Text>
            <Text style={[text.small, TABULAR_NUMS]}>
              {state.agents.length} {t("tabAgents")}
            </Text>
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
              onPress={() => void copyDigest(weekReport, t("preset7d"))}
            />
          </View>
        </View>
      </Card>

      {/* Provider Health & Quota Overview (hidden in OpenCodex gateway telemetry mode) */}
      {state.operatingMode !== "opencodex" ? (
      <View style={{ gap: 8 }}>
        <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
          <Text style={text.heading}>{t("overviewProviderHealth")}</Text>
          <Pressable onPress={() => onNavigate("accounts")}>
            <Text style={[text.small, { color: theme.colors.accent }]}>{t("viewAllAccounts")}</Text>
          </Pressable>
        </View>
        <View style={{ flexDirection: "row", gap: 10, flexWrap: "wrap" }}>
          {activeFamilies.map((family) => {
            const accounts = state.accounts.filter((a) => a.family === family);
            const policy = policyOf(family);
            const ready = accounts.filter((a) => a.status === "ready");
            const nextId = state.nextUp[family];
            const best =
              accounts.find((a) => a.id === nextId) ??
              ready.sort((a, b) => (roomLeft(b) ?? 50) - (roomLeft(a) ?? 50))[0] ??
              accounts[0];
            const peak = best?.usage ? peakUsage(best.usage.windows) : null;
            const tone = best ? roomTone(best) : "unknown";
            const usedPct = peak ? peak.usedPercent : 0;

            return (
              <Pressable key={family} onPress={() => onNavigate("accounts")} style={{ flexBasis: "48%", flexGrow: 1, minWidth: 260 }}>
                <Card theme={theme} padding={12}>
                  <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                      <Dot color={toneColor(theme, tone)} />
                      <Text style={text.strong}>{FAMILY_LABEL[family]}</Text>
                    </View>
                    <Badge theme={theme} label={`${ready.length}/${accounts.length}`} tone={ready.length > 0 ? "ok" : "warning"} />
                  </View>
                  {best ? (
                    <View style={{ gap: 4 }}>
                      <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 6 }}>
                        <Text style={text.small} numberOfLines={1}>
                          {best.label}
                        </Text>
                        <Text style={[text.small, TABULAR_NUMS]}>
                          {peak ? `${formatPercent(peak.usedPercent)} ${t("composerUsedSuffix")}` : policy.refreshPolicy === "manual" ? t("manualRefresh") : "-"}
                        </Text>
                      </View>
                      {peak ? (
                        <ProgressBar
                          theme={theme}
                          percent={usedPct}
                          color={toneColor(theme, usedPct >= 90 ? "danger" : usedPct >= 70 ? "warning" : "ok")}
                          height={5}
                        />
                      ) : null}
                    </View>
                  ) : (
                    <Text style={text.small}>{t("cliNotFound")}</Text>
                  )}
                </Card>
              </Pressable>
            );
          })}
        </View>
      </View>
      ) : null}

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
