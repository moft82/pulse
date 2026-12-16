import { useTranslation } from "@getpaseo/plugin/client";
import { Icon, copyText, useToast } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Text, View } from "react-native";
import { formatVersionNumber, pickExecutableInstallOption, type CliToolId } from "../shared/cli-tools";
import { formatStandupDigest } from "../shared/digest";
import { formatDurationMs } from "../shared/format";
import { FAMILY_HEADING, FAMILY_LABEL, type AccountView, type Family, type StateView } from "../shared/model";
import { policyOf } from "../shared/policy";
import { formatTokensCompact } from "../shared/opencodex";
import { formatUsd } from "../shared/pricing";
import { resolveProviderIconId } from "../shared/provider-icons";
import { getTimeReport, linkCliPath, refreshUsage } from "../shared/rpc";
import { AccountCard } from "./account-card";
import { AddAccountModal, ConfirmAccountModal, RenameModal } from "./accounts-modals";
import { RecentActivitySection } from "./activity-section";
import { CliDoctorCard, CliInstallModal, useCliDirectAction } from "./cli-setup";
import { ProviderIcon } from "./provider-icon";
import { formatLocalMachineShareLine } from "./quota-window-row";
import { describe, visibleFamilies, type AccountsStore } from "./store";
import { messages } from "./translations";
import { Badge, Button, Card, Dot, TABULAR_NUMS, useText, type Theme } from "./ui";

export function AccountsTab({
  theme,
  state,
  store,
  onNavigate,
}: {
  theme: Theme;
  state: StateView;
  store: AccountsStore;
  onNavigate?: (tab: "time" | "projects") => void;
}) {
  const text = useText(theme);
  const toast = useToast();
  const { t } = useTranslation(messages);
  const { isInstalling, isUpdating, runDirectInstall, runDirectUpdate } = useCliDirectAction(
    state,
    store,
    (toolId, mode) => setSetupTarget({ toolId, mode }),
  );
  const [loginTarget, setLoginTarget] = useState<{ family: Family; accountId?: string; label?: string } | null>(null);
  const [refreshingId, setRefreshingId] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [copyingDigest, setCopyingDigest] = useState(false);
  const [renaming, setRenaming] = useState<AccountView | null>(null);
  const [confirming, setConfirming] = useState<{ account: AccountView; action: "remove" | "signout" } | null>(null);
  const [setupTarget, setSetupTarget] = useState<{ toolId: CliToolId; mode: "install" | "update" } | null>(null);
  const [linkingFamily, setLinkingFamily] = useState<string | null>(null);
  const families = visibleFamilies(state);
  const setupTool = setupTarget
    ? state.cliEnvironment?.tools.find((tool) => tool.id === setupTarget.toolId) ?? null
    : null;
  const readyAccounts = state.accounts.filter((a) => a.status === "ready").length;
  const personal = state.personalUsage;
  const todayUsage = personal?.today ?? {
    wallClockMs: state.todayWallClockMs,
    activeTurnMs: state.todayActiveTurnMs,
    turnCount: 0,
    actualTokens: 0,
    cachedTokens: 0,
    totalTokens: 0,
    estimatedCostUsd: 0,
  };
  const weekUsage = personal?.week ?? null;

  const copyTodayDigest = async () => {
    setCopyingDigest(true);
    try {
      const report = await store.rpc(getTimeReport, { preset: "today" }, { skipStateRefresh: true });
      await copyText(formatStandupDigest(report));
      toast.show(t("digestCopied"), { variant: "success" });
    } catch (error) {
      toast.error(describe(error));
    } finally {
      setCopyingDigest(false);
    }
  };

  const runManualRefresh = async (account: AccountView) => {
    setRefreshingId(account.id);
    try {
      const res = await store.rpc(refreshUsage, { accountId: account.id });
      if (res.refreshed > 0) toast.show(t("usageRefreshedToast").replace("{label}", account.label), { variant: "success" });
      else toast.show(res.skipped[0] ?? t("usageCooldownSkipped"), { variant: "info" });
    } catch (error) {
      toast.error(describe(error));
    } finally {
      setRefreshingId(null);
    }
  };

  const quickLinkCli = async (toolId: CliToolId, path: string) => {
    setLinkingFamily(toolId);
    try {
      await store.rpc(linkCliPath, { toolId, path });
      toast.show(t("cliPathLinked"), { variant: "success" });
    } catch (error) {
      toast.error(describe(error));
    } finally {
      setLinkingFamily(null);
    }
  };

  const renderFamilySection = (family: Family) => {
    const policy = policyOf(family);
    const accounts = state.accounts.filter((a) => a.family === family);
    const installed = state.installed.includes(family);
    const cliTool = state.cliEnvironment?.tools.find((tool) => tool.id === family);
    const formattedVersion = formatVersionNumber(cliTool?.version);
    const latestVersion = formatVersionNumber(cliTool?.latestVersion);
    const installing = cliTool ? isInstalling(cliTool.id) : false;
    const canDirectInstall = Boolean(cliTool && pickExecutableInstallOption(cliTool));
    const updating = cliTool ? isUpdating(cliTool.id) : false;
    const iconId = resolveProviderIconId(family);
    const nextUpId = state.nextUp[family];

    return (
      <View key={family} style={{ flexBasis: "48%", flexGrow: 1, minWidth: 340, gap: 8 }}>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            {iconId ? <ProviderIcon id={iconId} size={16} theme={theme} /> : null}
            <Text style={text.heading}>{FAMILY_HEADING[family]}</Text>
            {cliTool?.status === "outside_path" && !installed ? (
              <Badge theme={theme} label={t("cliOutsidePathBadge")} tone="warning" />
            ) : !installed ? (
              <Badge theme={theme} label={t("cliNotFound")} tone="muted" />
            ) : formattedVersion ? (
              <Badge theme={theme} label={formattedVersion} tone="ok" />
            ) : null}
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            {cliTool && (updating || (cliTool.updateAvailable === true && cliTool.updateOptions.length > 0)) ? (
              <Button
                theme={theme}
                size="small"
                tone="primary"
                icon="ArrowUpCircle"
                busy={updating}
                label={updating ? t("cliUpdatingBadge") : latestVersion ? `${t("cliUpdateBtn")} (${latestVersion})` : t("cliUpdateBtn")}
                onPress={() => void runDirectUpdate(cliTool)}
              />
            ) : null}
            {cliTool && (installing || (!installed && cliTool.status === "missing")) ? (
              <Button
                theme={theme}
                size="small"
                tone="primary"
                icon="Download"
                busy={installing}
                label={installing ? t("cliInstallingBadge") : canDirectInstall ? t("cliInstallBtn") : t("cliInstallSetup")}
                onPress={() => void runDirectInstall(cliTool)}
              />
            ) : policy.supportsMultiAccount && (installed || cliTool?.status === "outside_path") ? (
              <Button
                theme={theme}
                size="small"
                tone="primary"
                icon="Plus"
                label={t("addAccount")}
                disabled={!installed}
                onPress={() => setLoginTarget({ family })}
              />
            ) : null}
          </View>
        </View>

        {accounts.length === 0 ? (
          <Card theme={theme}>
            {installed ? (
              <Text style={text.muted}>{t("noAccountsDetected").replace("{provider}", FAMILY_LABEL[family])}</Text>
            ) : cliTool?.status === "outside_path" && cliTool.resolvedPath ? (
              <View style={{ gap: 8 }}>
                <Text style={text.muted}>
                  {t("cliOutsidePathCardHint")} {cliTool.resolvedPath}
                </Text>
                <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
                  <Button
                    theme={theme}
                    size="small"
                    tone="primary"
                    icon="Link"
                    busy={linkingFamily === family}
                    label={t("cliLinkPath")}
                    onPress={() => void quickLinkCli(family, cliTool.resolvedPath!)}
                  />
                  <Button
                    theme={theme}
                    size="small"
                    icon="Download"
                    label={t("cliInstallSetup")}
                    onPress={() => setSetupTarget({ toolId: family, mode: "install" })}
                  />
                </View>
              </View>
            ) : (
              <View style={{ gap: 8 }}>
                <Text style={text.muted}>{t("cliMissingCardHint")}</Text>
                {cliTool ? (
                  <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
                    <Button
                      theme={theme}
                      size="small"
                      tone="primary"
                      icon="Download"
                      busy={installing}
                      label={installing ? t("cliInstallingBadge") : canDirectInstall ? t("cliInstallBtn") : t("cliInstallSetup")}
                      onPress={() => void runDirectInstall(cliTool)}
                    />
                    {canDirectInstall || installing ? (
                      <Button
                        theme={theme}
                        size="small"
                        icon={installing ? "FileText" : "Terminal"}
                        label={installing ? t("cliViewLog") : t("cliInstallSetup")}
                        onPress={() => setSetupTarget({ toolId: family, mode: "install" })}
                      />
                    ) : null}
                  </View>
                ) : null}
              </View>
            )}
          </Card>
        ) : (
          <View style={{ gap: 8 }}>
            {accounts.map((account) => (
              <AccountCard
                key={account.id}
                theme={theme}
                account={account}
                isNextUp={accounts.length > 1 && nextUpId === account.id}
                expanded={expandedId === account.id}
                onToggleExpand={() => setExpandedId((cur) => (cur === account.id ? null : account.id))}
                store={store}
                refreshing={refreshingId === account.id}
                onRefresh={() => void runManualRefresh(account)}
                onSignIn={() => setLoginTarget({ family: account.family, accountId: account.id, label: account.label })}
                onRename={() => setRenaming(account)}
                onConfirm={(action) => setConfirming({ account, action })}
              />
            ))}
          </View>
        )}
      </View>
    );
  };

  return (
    <View style={{ gap: 16 }}>
      {state.warnings.map((warning, i) => (
        <Card key={i} theme={theme} padding={10}>
          <Text style={[text.small, { color: theme.colors.statusWarning }]}>{warning}</Text>
        </Card>
      ))}

      {/* Personal Usage Strip (Today & This Week) */}
      <Card theme={theme} padding={12}>
        <View style={{ gap: 10 }}>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <Icon name="Clock" size={14} color={theme.colors.accent} />
                <Text style={text.strong}>{t("myUsageTitle")}</Text>
              </View>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <Dot color={readyAccounts > 0 ? theme.colors.statusSuccess : theme.colors.statusWarning} size={7} />
                <Text style={[text.small, TABULAR_NUMS]}>
                  {t("overviewProvidersReady")}: {readyAccounts}/{state.accounts.length}
                </Text>
              </View>
              {state.activeTurnCount > 0 ? (
                <Badge theme={theme} label={`${state.activeTurnCount} ${t("liveLabel")}`} tone="ok" />
              ) : null}
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
              <Button
                theme={theme}
                size="small"
                tone="primary"
                icon="Copy"
                busy={copyingDigest}
                label={t("copyDailyDigest")}
                onPress={() => void copyTodayDigest()}
              />
              {onNavigate ? (
                <Button
                  theme={theme}
                  size="small"
                  icon="BarChart2"
                  label={t("viewDetails")}
                  onPress={() => onNavigate("time")}
                />
              ) : null}
            </View>
          </View>

          <View style={{ flexDirection: "row", gap: 10, flexWrap: "wrap" }}>
            <View
              style={{
                flex: 1,
                minWidth: 200,
                backgroundColor: theme.colors.surface0,
                borderColor: theme.colors.border,
                borderWidth: 1,
                borderRadius: 8,
                paddingHorizontal: 10,
                paddingVertical: 8,
                gap: 2,
              }}
            >
              <Text style={text.small}>{t("todayUsageTitle")}</Text>
              <Text style={[text.strong, TABULAR_NUMS]}>
                {formatDurationMs(todayUsage.wallClockMs)}
                {todayUsage.totalTokens > 0
                  ? ` · ${formatTokensCompact(todayUsage.actualTokens)} ${t("actualTokensShort")}`
                  : ""}
              </Text>
              <Text style={[text.small, TABULAR_NUMS]}>
                {t("activeShort")} {formatDurationMs(todayUsage.activeTurnMs)} · {todayUsage.turnCount} {t("turnsUnit")}
                {todayUsage.totalTokens > 0
                  ? ` · ${t("totalTokensShort")} ${formatTokensCompact(todayUsage.totalTokens)} · ~${formatUsd(todayUsage.estimatedCostUsd)}`
                  : ""}
              </Text>
              {personal?.hasRemoteDevices && personal.localToday ? (
                <Text style={[text.small, TABULAR_NUMS]}>
                  {formatLocalMachineShareLine({
                    local: personal.localToday,
                    combined: todayUsage,
                    thisMachineLabel: t("thisMachineLabel"),
                    actualTokensShort: t("actualTokensShort"),
                  })}
                </Text>
              ) : null}
            </View>

            {weekUsage ? (
              <View
                style={{
                  flex: 1,
                  minWidth: 200,
                  backgroundColor: theme.colors.surface0,
                  borderColor: theme.colors.border,
                  borderWidth: 1,
                  borderRadius: 8,
                  paddingHorizontal: 10,
                  paddingVertical: 8,
                  gap: 2,
                }}
              >
                <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
                  <Text style={text.small}>{t("weekUsageTitle")}</Text>
                  {personal?.weekFromDate && personal?.weekToDate ? (
                    <Text style={[text.small, TABULAR_NUMS]}>
                      {personal.weekFromDate.slice(5)} ~ {personal.weekToDate.slice(5)}
                    </Text>
                  ) : null}
                </View>
                <Text style={[text.strong, TABULAR_NUMS]}>
                  {formatDurationMs(weekUsage.wallClockMs)}
                  {weekUsage.totalTokens > 0
                    ? ` · ${formatTokensCompact(weekUsage.actualTokens)} ${t("actualTokensShort")}`
                    : ""}
                </Text>
                <Text style={[text.small, TABULAR_NUMS]}>
                  {t("activeShort")} {formatDurationMs(weekUsage.activeTurnMs)} · {weekUsage.turnCount} {t("turnsUnit")}
                  {weekUsage.totalTokens > 0
                    ? ` · ${t("totalTokensShort")} ${formatTokensCompact(weekUsage.totalTokens)} · ~${formatUsd(weekUsage.estimatedCostUsd)}`
                    : ""}
                </Text>
                {personal?.hasRemoteDevices && personal.localWeek ? (
                  <Text style={[text.small, TABULAR_NUMS]}>
                    {formatLocalMachineShareLine({
                      local: personal.localWeek,
                      combined: weekUsage,
                      thisMachineLabel: t("thisMachineLabel"),
                      actualTokensShort: t("actualTokensShort"),
                    })}
                  </Text>
                ) : null}
              </View>
            ) : null}
          </View>
        </View>
      </Card>

      <CliDoctorCard
        theme={theme}
        state={state}
        store={store}
        onOpenSetup={(toolId, mode) => setSetupTarget({ toolId, mode })}
      />

      {/* 2x2 Provider Grid: Row 1 = Claude | Codex, Row 2 = Antigravity | Grok */}
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "flex-start", gap: 14 }}>
        {families.map(renderFamilySection)}
      </View>

      <RecentActivitySection theme={theme} state={state} />

      {setupTool && setupTarget ? (
        <CliInstallModal
          theme={theme}
          tool={setupTool}
          mode={setupTarget.mode}
          state={state}
          store={store}
          onClose={() => setSetupTarget(null)}
        />
      ) : null}

      {loginTarget ? (
        <AddAccountModal
          theme={theme}
          family={loginTarget.family}
          accountId={loginTarget.accountId}
          accountLabel={loginTarget.label}
          state={state}
          store={store}
          onClose={() => setLoginTarget(null)}
        />
      ) : null}
      {renaming ? (
        <RenameModal theme={theme} account={renaming} store={store} onClose={() => setRenaming(null)} />
      ) : null}
      {confirming ? (
        <ConfirmAccountModal
          theme={theme}
          account={confirming.account}
          action={confirming.action}
          store={store}
          onClose={() => setConfirming(null)}
        />
      ) : null}
    </View>
  );
}
