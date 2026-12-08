import { useSettings, useTranslation } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Switch, Text, View } from "react-native";
import { formatAge, formatDurationMs, formatPercent, formatResetIn } from "../shared/format";
import type { StateView } from "../shared/model";
import { preferences } from "../shared/preferences";
import { linkCliPath, refreshUsage } from "../shared/rpc";
import { describe, type AccountsStore } from "./store";
import { messages } from "./translations";
import { Badge, Button, Card, ProgressBar, TABULAR_NUMS, toneColor, useText, type Theme } from "./ui";

function agyBarTone(usedPercent: number): "ok" | "warning" | "danger" {
  return usedPercent >= 90 ? "danger" : usedPercent >= 70 ? "warning" : "ok";
}

export function AgyQuotaCard({
  theme,
  state,
  store,
  todayAgyMs,
}: {
  theme: Theme;
  state: StateView;
  store: AccountsStore;
  todayAgyMs?: number;
}) {
  const text = useText(theme);
  const toast = useToast();
  const { t } = useTranslation(messages);
  const settings = useSettings(preferences);
  const [refreshing, setRefreshing] = useState(false);
  const [linking, setLinking] = useState(false);
  const autoRefreshEnabled = settings.status === "ready" ? settings.values.agyAutoRefresh : false;

  const toggleAutoRefresh = (next: boolean) => {
    if (settings.status !== "ready") return;
    void settings
      .save({ ...settings.values, agyAutoRefresh: next }, settings.revision)
      .catch((error: unknown) => toast.error(describe(error)));
  };

  const agyAccount = state.accounts.find((a) => a.family === "agy") ?? null;
  const installed = state.installed.includes("agy");
  const cliTool = state.cliEnvironment?.tools.find((tool) => tool.id === "agy") ?? null;
  const outsidePath = cliTool?.status === "outside_path" && !installed ? cliTool.resolvedPath : null;

  const runManualCheck = async () => {
    setRefreshing(true);
    try {
      const res = await store.rpc(refreshUsage, { family: "agy" });
      if (res.refreshed > 0) {
        toast.show(`Refreshed usage for ${t("agyCardTitle")}`, { variant: "success" });
      } else {
        toast.show(res.skipped[0] ?? "Cooldown active (60s)", { variant: "info" });
      }
    } catch (error) {
      toast.error(describe(error));
    } finally {
      setRefreshing(false);
    }
  };

  const quickLink = async (path: string) => {
    setLinking(true);
    try {
      await store.rpc(linkCliPath, { toolId: "agy", path });
      toast.show(t("cliPathLinked"), { variant: "success" });
    } catch (error) {
      toast.error(describe(error));
    } finally {
      setLinking(false);
    }
  };

  const windows = agyAccount?.usage?.windows ?? [];
  const usageError = agyAccount?.usage?.error ?? null;
  const fetchedAt = agyAccount?.usage?.fetchedAt ?? null;
  const canQuery = installed || agyAccount !== null || outsidePath !== null;

  return (
    <Card theme={theme}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <Text style={text.heading}>{t("agyCardTitle")}</Text>
          {outsidePath ? (
            <Badge theme={theme} label={t("cliOutsidePathBadge")} tone="warning" />
          ) : !installed ? (
            <Badge theme={theme} label={t("cliNotFound")} tone="muted" />
          ) : cliTool?.version ? (
            <Badge theme={theme} label={cliTool.version} tone="ok" />
          ) : null}
          <Badge
            theme={theme}
            label={autoRefreshEnabled ? t("agyAutoRefreshBadge") : t("manualRefresh")}
            tone={autoRefreshEnabled ? "ok" : "accent"}
          />
          {typeof todayAgyMs === "number" && todayAgyMs >= 1_000 ? (
            <Badge theme={theme} label={`${t("presetToday")}: ${formatDurationMs(todayAgyMs)}`} tone="muted" />
          ) : null}
        </View>

        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          {outsidePath ? (
            <Button
              theme={theme}
              size="small"
              icon="Link"
              busy={linking}
              label={t("cliLinkPath")}
              onPress={() => void quickLink(outsidePath)}
            />
          ) : null}
          <Button
            theme={theme}
            size="small"
            tone="primary"
            icon="RefreshCw"
            busy={refreshing}
            disabled={!canQuery}
            label={t("agyQueryAction")}
            onPress={() => void runManualCheck()}
          />
        </View>
      </View>

      <Text style={text.small}>{t("agyCardHint")}</Text>

      {settings.status === "ready" ? (
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
            paddingHorizontal: 10,
            paddingVertical: 7,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: theme.colors.border,
            backgroundColor: theme.colors.surface0,
          }}
        >
          <Text style={text.small}>{t("settingsAgyAutoRefresh")}</Text>
          <Switch
            accessibilityLabel={t("settingsAgyAutoRefresh")}
            value={autoRefreshEnabled}
            onValueChange={toggleAutoRefresh}
            trackColor={{ false: theme.colors.surface2, true: theme.colors.accent }}
            thumbColor={theme.colors.surface0}
          />
        </View>
      ) : null}

      {windows.length > 0 ? (
        <View style={{ gap: 8 }}>
          {windows.map((w) => {
            const reset = formatResetIn(w.resetsAt);
            return (
              <View key={w.id} style={{ gap: 3 }}>
                <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                  <Text style={text.strong} numberOfLines={1}>
                    {w.label}
                  </Text>
                  <Text style={[text.small, TABULAR_NUMS]}>
                    {formatPercent(w.usedPercent)}
                    {reset ? ` · ${reset}` : ""}
                  </Text>
                </View>
                <ProgressBar
                  theme={theme}
                  percent={w.usedPercent}
                  color={toneColor(theme, agyBarTone(w.usedPercent))}
                  height={5}
                />
              </View>
            );
          })}
          {fetchedAt ? (
            <Text style={text.small}>
              {t("updatedPrefix")} {formatAge(fetchedAt)}
            </Text>
          ) : null}
        </View>
      ) : usageError ? (
        <Text style={[text.small, { color: theme.colors.statusWarning }]}>{usageError}</Text>
      ) : (
        <Text style={text.small}>{t("agyNotCheckedYet")}</Text>
      )}
    </Card>
  );
}
