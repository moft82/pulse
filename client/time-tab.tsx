import { useTranslation } from "@getpaseo/plugin/client";
import { TextInput, copyText, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { formatStandupDigest } from "../shared/digest";
import { formatDurationMs } from "../shared/format";
import { FAMILIES, FAMILY_LABEL, type Family } from "../shared/model";
import { formatTokensCompact } from "../shared/opencodex";
import { formatUsd } from "../shared/pricing";
import { exportTimeReport, getTimeReport, sendTimeReportWebhook } from "../shared/rpc";
import type { ProjectTimeBreakdown, TimeExportFormat, TimeExportGranularity, TimeRangePreset, TimeReport } from "../shared/time-model";
import { describe, useStore, type AccountsStore } from "./store";
import { messages } from "./translations";
import { Badge, Button, Card, ProgressBar, SegmentedTabs, TABULAR_NUMS, useText, type Theme } from "./ui";
import { triggerWebDownload } from "./web";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function TimeTab({ theme, store }: { theme: Theme; store: AccountsStore }) {
  const text = useText(theme);
  const toast = useToast();
  const { t } = useTranslation(messages);
  const { state } = useStore(store);
  const [preset, setPreset] = useState<TimeRangePreset>("7d");
  const [customFrom, setCustomFrom] = useState("");
  const [customTo, setCustomTo] = useState("");
  const [familyFilter, setFamilyFilter] = useState<Family | "all">("all");
  const [groupFilter, setGroupFilter] = useState<string>("all");
  const [granularity, setGranularity] = useState<TimeExportGranularity>("summary");
  const [report, setReport] = useState<TimeReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [expandedProject, setExpandedProject] = useState<string | null>(null);

  const isOpenCodex = state?.operatingMode === "opencodex";
  const filterFamilies = isOpenCodex ? FAMILIES.filter((f) => f !== "agy") : FAMILIES;

  useEffect(() => {
    if (isOpenCodex && familyFilter === "agy") setFamilyFilter("all");
  }, [isOpenCodex, familyFilter]);

  const presets: ReadonlyArray<{ id: TimeRangePreset; label: string }> = [
    { id: "today", label: t("presetToday") },
    { id: "7d", label: t("preset7d") },
    { id: "30d", label: t("preset30d") },
    { id: "month", label: t("presetMonth") },
    { id: "all", label: t("presetAll") },
    { id: "custom", label: t("presetCustom") },
  ];

  const buildFilter = useCallback(() => {
    const validFrom = preset === "custom" && DATE_RE.test(customFrom.trim()) ? customFrom.trim() : undefined;
    const validTo = preset === "custom" && DATE_RE.test(customTo.trim()) ? customTo.trim() : undefined;
    return {
      preset,
      ...(validFrom ? { from: validFrom } : {}),
      ...(validTo ? { to: validTo } : {}),
      ...(familyFilter === "all" ? {} : { family: familyFilter }),
      ...(groupFilter === "all" ? {} : { groupId: groupFilter }),
    };
  }, [preset, customFrom, customTo, familyFilter, groupFilter]);

  const load = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      try {
        const next = await store.rpc(getTimeReport, buildFilter(), { skipStateRefresh: true });
        setReport(next);
      } catch (error) {
        if (!silent) toast.error(describe(error));
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [buildFilter, store, toast],
  );

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!report || report.totals.inFlightCount === 0) return;
    const timer = setInterval(() => void load(true), 5_000);
    return () => clearInterval(timer);
  }, [report?.totals.inFlightCount, load]);

  const handleExport = async (format: TimeExportFormat) => {
    setExporting(true);
    try {
      const res = await store.rpc(
        exportTimeReport,
        {
          filter: buildFilter(),
          format,
          granularity,
          saveToDisk: true,
        },
        { skipStateRefresh: true },
      );
      const downloaded = triggerWebDownload(res.filename, res.mimeType, res.content);
      if (downloaded) {
        toast.show(`Downloaded ${res.filename} (${res.rowCount} rows)`, { variant: "success" });
      } else {
        await copyText(res.content).catch(() => undefined);
        toast.show(
          res.savedPath ? `Saved to ${res.savedPath} & copied to clipboard` : `Copied ${res.filename} to clipboard`,
          { variant: "success" },
        );
      }
    } catch (error) {
      toast.error(describe(error));
    } finally {
      setExporting(false);
    }
  };

  const handleSendWebhook = async () => {
    setExporting(true);
    try {
      await store.rpc(sendTimeReportWebhook, { filter: buildFilter() }, { skipStateRefresh: true });
      toast.show("Sent Markdown time report to alert webhook", { variant: "success" });
    } catch (error) {
      toast.error(describe(error));
    } finally {
      setExporting(false);
    }
  };

  const maxProjectMs = report ? Math.max(1, ...report.projects.map((p) => Math.max(p.activeTurnMs, p.wallClockMs))) : 1;
  const maxDayMs = report ? Math.max(1, ...report.byDay.map((d) => Math.max(d.activeTurnMs, d.wallClockMs))) : 1;
  const projectGroups = state?.projectGroups ?? [];

  const customFromInvalid = preset === "custom" && customFrom.trim().length > 0 && !DATE_RE.test(customFrom.trim());
  const customToInvalid = preset === "custom" && customTo.trim().length > 0 && !DATE_RE.test(customTo.trim());

  const inputStyle = {
    color: theme.colors.foreground,
    backgroundColor: theme.colors.surface0,
    borderColor: theme.colors.border,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
    minWidth: 120,
    fontSize: 12,
  };

  return (
    <View style={{ gap: 14 }}>
      {/* Structured filter & export toolbar */}
      <Card theme={theme} padding={12}>
        <View style={{ gap: 10 }}>
          {/* Row 1: Period & Provider filters */}
          <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
            <SegmentedTabs<TimeRangePreset> theme={theme} variant="subtle" value={preset} options={presets} onChange={setPreset} />
            <Button theme={theme} size="small" icon="RefreshCw" busy={loading} label={t("refresh")} onPress={() => void load()} />
          </View>

          {preset === "custom" ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <Text style={text.small}>{t("dateFrom")}</Text>
              <TextInput value={customFrom} onChangeText={setCustomFrom} placeholder="YYYY-MM-DD" placeholderTextColor={theme.colors.foregroundMuted} style={inputStyle} />
              <Text style={text.small}>{t("dateTo")}</Text>
              <TextInput value={customTo} onChangeText={setCustomTo} placeholder="YYYY-MM-DD" placeholderTextColor={theme.colors.foregroundMuted} style={inputStyle} />
              <Button
                theme={theme}
                size="small"
                tone="primary"
                label={t("apply")}
                disabled={customFromInvalid || customToInvalid}
                onPress={() => void load()}
              />
              {customFromInvalid || customToInvalid ? (
                <Text style={[text.small, { color: theme.colors.statusWarning }]}>{t("invalidDateHint")}</Text>
              ) : null}
            </View>
          ) : null}

          <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <SegmentedTabs<Family | "all">
              theme={theme}
              variant="subtle"
              value={familyFilter}
              options={[
                { id: "all", label: t("allProviders") },
                ...filterFamilies.map((f) => ({ id: f, label: FAMILY_LABEL[f] })),
              ]}
              onChange={setFamilyFilter}
            />
            {projectGroups.length > 0 ? (
              <SegmentedTabs
                theme={theme}
                variant="subtle"
                value={groupFilter}
                options={[
                  { id: "all", label: t("allGroups") },
                  ...projectGroups.map((g) => ({ id: g.id, label: g.name })),
                ]}
                onChange={setGroupFilter}
              />
            ) : null}
          </View>

          {/* Row 2: Export bar separated by divider */}
          <View
            style={{
              borderTopWidth: 1,
              borderTopColor: theme.colors.border,
              paddingTop: 10,
              flexDirection: "row",
              justifyContent: "space-between",
              alignItems: "center",
              flexWrap: "wrap",
              gap: 8,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <Text style={text.small}>{t("exportLabel")}</Text>
              <SegmentedTabs<TimeExportGranularity>
                theme={theme}
                variant="subtle"
                value={granularity}
                options={[
                  { id: "summary", label: t("summaryExport") },
                  { id: "raw", label: t("rawExport") },
                ]}
                onChange={setGranularity}
              />
            </View>
            <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
              <Button
                theme={theme}
                size="small"
                tone="primary"
                icon="Copy"
                disabled={!report}
                label={t("copyDigest")}
                onPress={() => {
                  if (!report) return;
                  void copyText(formatStandupDigest(report))
                    .then(() => toast.show(t("digestCopied"), { variant: "success" }))
                    .catch((e) => toast.error(describe(e)));
                }}
              />
              <Button theme={theme} size="small" icon="FileText" busy={exporting} label="MD" disabled={!report} onPress={() => void handleExport("markdown")} />
              <Button theme={theme} size="small" icon="Download" busy={exporting} label="CSV" disabled={!report} onPress={() => void handleExport("csv")} />
              <Button theme={theme} size="small" icon="FileJson" busy={exporting} label="JSON" disabled={!report} onPress={() => void handleExport("json")} />
              <Button theme={theme} size="small" icon="Send" busy={exporting} label={t("sendWebhook")} disabled={!report} onPress={() => void handleSendWebhook()} />
            </View>
          </View>
        </View>
      </Card>

      {!report ? (
        <Card theme={theme}>
          <Text style={text.muted}>{loading ? t("loadingReport") : t("noDataAvailable")}</Text>
        </Card>
      ) : (
        <>
          {/* Summary KPI cards */}
          <View style={{ flexDirection: "row", gap: 10, flexWrap: "wrap" }}>
            <View style={{ flex: 1, minWidth: 140 }}>
              <Card theme={theme} padding={12}>
                <Text style={text.small}>{t("wallClockLabel")}</Text>
                <Text style={[text.title, TABULAR_NUMS]}>{formatDurationMs(report.totals.wallClockMs)}</Text>
                <Text style={[text.small, TABULAR_NUMS]}>
                  {report.totals.projectCount} {t("projectsUnit")}
                </Text>
              </Card>
            </View>
            <View style={{ flex: 1, minWidth: 140 }}>
              <Card theme={theme} padding={12}>
                <Text style={text.small}>{t("activeTurnLabel")}</Text>
                <Text style={[text.title, TABULAR_NUMS]}>{formatDurationMs(report.totals.activeTurnMs)}</Text>
                <Text style={[text.small, TABULAR_NUMS]}>
                  {report.totals.turnCount} {t("turnsUnit")} · {t("avgShort")} {formatDurationMs(report.totals.avgTurnMs)}
                </Text>
              </Card>
            </View>
            <View style={{ flex: 1, minWidth: 140 }}>
              <Card theme={theme} padding={12}>
                <Text style={text.small}>{t("avgAndLiveLabel")}</Text>
                <Text style={[text.title, TABULAR_NUMS]}>{formatDurationMs(report.totals.avgTurnMs)}</Text>
                <Text style={[text.small, TABULAR_NUMS]}>
                  {report.totals.inFlightCount} {t("liveLabel")} · {report.totals.failedTurnCount} {t("failLabel")} ({formatDurationMs(report.totals.wastedTurnMs)})
                </Text>
              </Card>
            </View>
            {report.totals.totalTokens > 0 ? (
              <View style={{ flex: 1, minWidth: 140 }}>
                <Card theme={theme} padding={12}>
                  <Text style={text.small}>{t("estApiCostLabel")}</Text>
                  <Text style={[text.title, TABULAR_NUMS]}>{formatUsd(report.totals.estimatedCostUsd)}</Text>
                  <Text style={[text.small, TABULAR_NUMS]}>
                    {formatTokensCompact(report.totals.totalTokens)} {t("tokensTotalLabel")}
                    {report.totals.cacheSavingsUsd > 0 ? ` · ${formatUsd(report.totals.cacheSavingsUsd)} ${t("cacheSavedShort")}` : ""}
                  </Text>
                </Card>
              </View>
            ) : null}
          </View>

          {/* Client / Task Groups summary */}
          {report.groups.length > 0 ? (
            <Card theme={theme}>
              <Text style={text.heading}>{t("groupsTitle")}</Text>
              <View style={{ gap: 8 }}>
                {report.groups.map((g) => (
                  <View key={g.groupId} style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text style={text.strong} numberOfLines={1}>
                        {g.groupName} ({g.projectCount})
                      </Text>
                      <Text style={text.small} numberOfLines={1}>
                        {g.projectNames.join(", ")}
                      </Text>
                    </View>
                    <View style={{ alignItems: "flex-end" }}>
                      <Text style={[text.strong, TABULAR_NUMS]}>{formatDurationMs(g.wallClockMs)}</Text>
                      <Text style={[text.small, TABULAR_NUMS]}>
                        {t("activeShort")} {formatDurationMs(g.activeTurnMs)} ({g.turnCount})
                      </Text>
                    </View>
                  </View>
                ))}
              </View>
            </Card>
          ) : null}

          {/* Model Efficiency Comparison */}
          {report.byModel.length > 0 ? (
            <Card theme={theme}>
              <Text style={text.heading}>{t("modelEfficiencyTitle")}</Text>
              <View style={{ gap: 8 }}>
                {report.byModel.map((m) => (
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
                        {m.failedTurnCount > 0 ? ` · ${m.failedTurnCount} ${t("failLabel")}` : ""}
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

          {/* Daily trend */}
          {report.byDay.length > 0 ? (
            <Card theme={theme}>
              <Text style={text.heading}>{t("dailyUsageTitle")}</Text>
              <View style={{ gap: 6 }}>
                {report.byDay.slice(-10).map((day) => (
                  <View key={day.date} style={{ gap: 3 }}>
                    <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
                      <Text style={[text.small, TABULAR_NUMS]}>{day.date}</Text>
                      <Text style={[text.small, TABULAR_NUMS]}>
                        {t("wallShort")} {formatDurationMs(day.wallClockMs)} · {t("activeShort")} {formatDurationMs(day.activeTurnMs)} ({day.turnCount})
                      </Text>
                    </View>
                    <ProgressBar theme={theme} percent={(day.wallClockMs / maxDayMs) * 100} color={theme.colors.accent} height={5} />
                  </View>
                ))}
              </View>
            </Card>
          ) : null}

          {/* Per-project ranking & drill-down */}
          <View style={{ gap: 8 }}>
            <Text style={text.heading}>{t("byProjectTitle")}</Text>
            {report.projects.length === 0 ? (
              <Card theme={theme}>
                <Text style={text.muted}>{t("noTurnsYet")}</Text>
              </Card>
            ) : (
              report.projects.map((project) => (
                <ProjectTimeCard
                  key={project.projectId}
                  theme={theme}
                  project={project}
                  maxMs={maxProjectMs}
                  expanded={expandedProject === project.projectId}
                  onToggle={() => setExpandedProject((cur) => (cur === project.projectId ? null : project.projectId))}
                />
              ))
            )}
          </View>
        </>
      )}
    </View>
  );
}

function ProjectTimeCard({
  theme,
  project,
  maxMs,
  expanded,
  onToggle,
}: {
  theme: Theme;
  project: ProjectTimeBreakdown;
  maxMs: number;
  expanded: boolean;
  onToggle(): void;
}) {
  const text = useText(theme);
  const { t } = useTranslation(messages);
  return (
    <Card theme={theme} padding={12}>
      <Pressable onPress={onToggle} style={{ gap: 6 }}>
        <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
              <Text style={text.strong} numberOfLines={1}>
                {project.projectName}
              </Text>
              {project.groupName ? <Badge theme={theme} label={project.groupName} tone="accent" /> : null}
            </View>
            <Text style={text.small} numberOfLines={1}>
              {project.projectRoot}
            </Text>
          </View>
          <View style={{ alignItems: "flex-end" }}>
            <Text style={[text.strong, TABULAR_NUMS]}>{formatDurationMs(project.wallClockMs)}</Text>
            <Text style={[text.small, TABULAR_NUMS]}>
              {t("activeShort")} {formatDurationMs(project.activeTurnMs)} · {t("avgShort")} {formatDurationMs(project.avgTurnMs)} ({project.turnCount})
            </Text>
          </View>
        </View>
        <ProgressBar theme={theme} percent={(project.wallClockMs / maxMs) * 100} color={theme.colors.accent} height={6} />
        {project.activeTurnMs > project.wallClockMs ? (
          <ProgressBar theme={theme} percent={(project.activeTurnMs / maxMs) * 100} color={theme.colors.statusSuccess} height={4} />
        ) : null}
      </Pressable>

      {expanded ? (
        <View style={{ borderTopWidth: 1, borderTopColor: theme.colors.border, paddingTop: 10, gap: 10 }}>
          <View style={{ gap: 6 }}>
            <Text style={text.small}>{t("byAccountTitle")}</Text>
            {project.byAccount.map((acc) => (
              <View key={`${acc.family}:${acc.accountId ?? "default"}`} style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  <Badge theme={theme} label={FAMILY_LABEL[acc.family]} tone="accent" />
                  <Text style={text.body}>{acc.accountLabel}</Text>
                </View>
                <Text style={[text.small, TABULAR_NUMS]}>
                  {t("wallShort")} {formatDurationMs(acc.wallClockMs)} · {t("activeShort")} {formatDurationMs(acc.activeTurnMs)} ({acc.turnCount})
                </Text>
              </View>
            ))}
          </View>

          {project.byModel.length > 0 ? (
            <View style={{ gap: 6 }}>
              <Text style={text.small}>{t("byModelTitle")}</Text>
              {project.byModel.map((m) => (
                <View key={`${m.family}:${m.model}`} style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                    <Badge theme={theme} label={FAMILY_LABEL[m.family]} tone="muted" />
                    <Text style={text.body}>{m.model}</Text>
                  </View>
                  <Text style={[text.small, TABULAR_NUMS]}>
                    {t("activeShort")} {formatDurationMs(m.activeTurnMs)} ({m.turnCount})
                  </Text>
                </View>
              ))}
            </View>
          ) : null}
        </View>
      ) : null}
    </Card>
  );
}
