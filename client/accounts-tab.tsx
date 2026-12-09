import { useTranslation } from "@getpaseo/plugin/client";
import { Icon, copyText, useToast } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Text, View } from "react-native";
import { type CliToolId } from "../shared/cli-tools";
import { formatStandupDigest } from "../shared/digest";
import { formatDurationMs } from "../shared/format";
import { FAMILY_HEADING, FAMILY_LABEL, type AccountView, type Family, type StateView } from "../shared/model";
import { policyOf } from "../shared/policy";
import { getTimeReport, linkCliPath, refreshUsage } from "../shared/rpc";
import { AccountCard } from "./account-card";
import { AddAccountModal, ConfirmAccountModal, RenameModal } from "./accounts-modals";
import { RecentActivitySection } from "./activity-section";
import { CliDoctorCard, CliInstallModal } from "./cli-setup";
import { describe, visibleFamilies, type AccountsStore } from "./store";
import { messages } from "./translations";
import { Badge, Button, Card, Dot, TABULAR_NUMS, useText, type Theme } from "./ui";

export function AccountsTab({ theme, state, store }: { theme: Theme; state: StateView; store: AccountsStore }) {
  const text = useText(theme);
  const toast = useToast();
  const { t } = useTranslation(messages);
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

  const policySummary = (family: Family): string | null => {
    if (family === "agy") return t("policyNoteAgy");
    if (family === "grok") return t("policyNoteGrok");
    return null;
  };

  const runManualRefresh = async (account: AccountView) => {
    setRefreshingId(account.id);
    try {
      const res = await store.rpc(refreshUsage, { accountId: account.id });
      if (res.refreshed > 0) toast.show(`Refreshed usage for ${account.label}`, { variant: "success" });
      else toast.show(res.skipped[0] ?? "Skipped (cooldown active)", { variant: "info" });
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
    const nextUpId = state.nextUp[family];
    const note = policySummary(family);

    return (
      <View key={family} style={{ flexBasis: "48%", flexGrow: 1, minWidth: 340, gap: 8 }}>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <Text style={text.heading}>{FAMILY_HEADING[family]}</Text>
            {cliTool?.status === "outside_path" && !installed ? (
              <Badge theme={theme} label={t("cliOutsidePathBadge")} tone="warning" />
            ) : !installed ? (
              <Badge theme={theme} label={t("cliNotFound")} tone="muted" />
            ) : cliTool?.version ? (
              <Badge theme={theme} label={cliTool.version} tone="ok" />
            ) : null}
            {policy.refreshPolicy === "manual" ? <Badge theme={theme} label={t("manualRefresh")} tone="accent" /> : null}
            {!policy.supportsSameFamilyFailover ? (
              <Badge theme={theme} label={policy.supportsMultiAccount ? t("contextOnly") : t("singleLogin")} tone="warning" />
            ) : null}
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            {cliTool?.updateAvailable === true && cliTool.updateOptions.length > 0 ? (
              <Button
                theme={theme}
                size="small"
                tone="primary"
                icon="ArrowUpCircle"
                label={cliTool.latestVersion ? `${t("cliUpdateBtn")} (${cliTool.latestVersion})` : t("cliUpdateBtn")}
                onPress={() => setSetupTarget({ toolId: family, mode: "update" })}
              />
            ) : null}
            {policy.supportsMultiAccount ? (
              <Button
                theme={theme}
                size="small"
                tone="primary"
                icon="Plus"
                label={family === "grok" ? t("addGrokProfile") : t("addAccount")}
                disabled={!installed}
                onPress={() => setLoginTarget({ family })}
              />
            ) : null}
          </View>
        </View>

        {note ? <Text style={text.small}>{note}</Text> : null}

        {accounts.length === 0 ? (
          <Card theme={theme}>
            {installed ? (
              <Text style={text.muted}>{`No ${FAMILY_LABEL[family]} accounts detected yet.`}</Text>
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
                      label={t("cliInstallSetup")}
                      onPress={() => setSetupTarget({ toolId: family, mode: "install" })}
                    />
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

      {/* Compact Pulse Telemetry Strip */}
      <Card theme={theme} padding={10}>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Icon name="Clock" size={14} color={theme.colors.accent} />
              <Text style={text.small}>{t("overviewTodayWall")}:</Text>
              <Text style={[text.strong, TABULAR_NUMS]}>{formatDurationMs(state.todayWallClockMs)}</Text>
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
          <Button
            theme={theme}
            size="small"
            tone="primary"
            icon="Copy"
            busy={copyingDigest}
            label={t("copyDailyDigest")}
            onPress={() => void copyTodayDigest()}
          />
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
