import { useSettings, useTranslation } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Switch, Text, View } from "react-native";
import { formatVersionNumber, pickExecutableInstallOption } from "../shared/cli-tools";
import { formatAge, formatDurationMs } from "../shared/format";
import type { StateView } from "../shared/model";
import { preferences } from "../shared/preferences";
import { linkCliPath, refreshUsage } from "../shared/rpc";
import { CliInstallModal, useCliDirectAction } from "./cli-setup";
import { ProviderIcon } from "./provider-icon";
import { QuotaWindowRow } from "./quota-window-row";
import { describe, type AccountsStore } from "./store";
import { messages } from "./translations";
import { Badge, Button, Card, useText, type Theme } from "./ui";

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
  const [setupOpen, setSetupOpen] = useState(false);
  const { isInstalling, runDirectInstall } = useCliDirectAction(
    state,
    store,
    () => setSetupOpen(true),
  );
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
        toast.show(t("usageRefreshedToast").replace("{label}", t("agyCardTitle")), { variant: "success" });
      } else {
        toast.show(res.skipped[0] ?? t("agyCooldownActive"), { variant: "info" });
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

  const formattedVersion = formatVersionNumber(cliTool?.version);

  return (
    <Card theme={theme}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <ProviderIcon id="agy" size={16} theme={theme} />
          <Text style={text.heading}>{t("agyCardTitle")}</Text>
          {outsidePath ? (
            <Badge theme={theme} label={t("cliOutsidePathBadge")} tone="warning" />
          ) : !installed ? (
            <Badge theme={theme} label={t("cliNotFound")} tone="muted" />
          ) : formattedVersion ? (
            <Badge theme={theme} label={formattedVersion} tone="ok" />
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
          {!installed && !outsidePath && cliTool && (isInstalling("agy") || pickExecutableInstallOption(cliTool)) ? (
            <Button
              theme={theme}
              size="small"
              tone="primary"
              icon="Download"
              busy={isInstalling("agy")}
              label={isInstalling("agy") ? t("cliInstallingBadge") : t("cliInstallBtn")}
              onPress={() => void runDirectInstall(cliTool)}
            />
          ) : null}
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
          {windows.map((w) => (
            <QuotaWindowRow
              key={w.id}
              theme={theme}
              label={w.label}
              usedPercent={w.usedPercent}
              resetsAt={w.resetsAt}
              machine={w.machine}
              barHeight={5}
              strongLabel
            />
          ))}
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
      {setupOpen && cliTool ? (
        <CliInstallModal
          theme={theme}
          tool={cliTool}
          mode="install"
          state={state}
          store={store}
          onClose={() => setSetupOpen(false)}
        />
      ) : null}
    </Card>
  );
}
