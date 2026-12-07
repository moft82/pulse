import { openExternalUrl, useTranslation } from "@getpaseo/plugin/client";
import { Icon, Modal, TextInput, copyText, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { type CliToolId } from "../shared/cli-tools";
import { formatStandupDigest } from "../shared/digest";
import { accountSubtitle, folderName, formatAge, formatDurationMs, formatExtra, formatPercent, formatPlan, formatResetIn, roomTone } from "../shared/format";
import { FAMILY_HEADING, FAMILY_LABEL, type AccountPriority, type AccountView, type Family, type StateView } from "../shared/model";
import { policyOf } from "../shared/policy";
import {
  cancelLogin,
  clearAccountLimit,
  getTimeReport,
  linkCliPath,
  redeemReset,
  refreshUsage,
  removeAccount,
  renameAccount,
  setAccountEnabled,
  setAccountPriority,
  setDefaultAccount,
  signOutAccount,
  startLogin,
  submitLoginCode,
} from "../shared/rpc";
import { CliDoctorCard, CliInstallModal } from "./cli-setup";
import { describe, visibleFamilies, type AccountsStore } from "./store";
import { messages } from "./translations";
import { Badge, Button, Card, Dot, ModalFooter, ProgressBar, SegmentedTabs, Sparkline, TABULAR_NUMS, toneColor, useText, type Theme } from "./ui";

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

function AccountCard({
  theme,
  account,
  isNextUp,
  expanded,
  onToggleExpand,
  store,
  refreshing,
  onRefresh,
  onSignIn,
  onRename,
  onConfirm,
}: {
  theme: Theme;
  account: AccountView;
  isNextUp: boolean;
  expanded: boolean;
  onToggleExpand(): void;
  store: AccountsStore;
  refreshing: boolean;
  onRefresh(): void;
  onSignIn(): void;
  onRename(): void;
  onConfirm(action: "remove" | "signout"): void;
}) {
  const text = useText(theme);
  const toast = useToast();
  const { t } = useTranslation(messages);
  const policy = policyOf(account.family);
  const subtitle = accountSubtitle(account);
  const plan = formatPlan(account.plan);
  const statusTone = roomTone(account);
  const [savingPriority, setSavingPriority] = useState(false);

  const priorityOptions: ReadonlyArray<{ id: AccountPriority; label: string }> = [
    { id: "first", label: t("priorityFirst") },
    { id: "normal", label: t("priorityNormal") },
    { id: "last", label: t("priorityLast") },
  ];

  const selectPriority = async (priority: AccountPriority) => {
    setSavingPriority(true);
    try {
      await store.rpc(setAccountPriority, { accountId: account.id, priority });
      const chosen = priorityOptions.find((opt) => opt.id === priority)?.label ?? priority;
      toast.show(`${account.label} · ${chosen}`, { variant: "success" });
    } catch (error) {
      toast.error(describe(error));
    } finally {
      setSavingPriority(false);
    }
  };

  const windows = account.usage?.windows ?? [];
  const displayedWindows = expanded ? windows : windows.slice(0, 2);
  const hiddenWindowCount = Math.max(0, windows.length - displayedWindows.length);

  return (
    <Card theme={theme}>
      {/* Compact header: click left area to expand/collapse, Refresh stays independent */}
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          onPress={onToggleExpand}
          style={({ pressed }) => ({
            flex: 1,
            minWidth: 0,
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            opacity: pressed ? 0.75 : 1,
          })}
        >
          <Icon name={expanded ? "ChevronDown" : "ChevronRight"} size={15} color={theme.colors.foregroundMuted} />
          <Dot color={toneColor(theme, statusTone)} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
              <Text style={text.strong} numberOfLines={1}>
                {account.label}
              </Text>
              {plan ? <Badge theme={theme} label={plan} tone="accent" /> : null}
              {account.isDefault && policy.supportsMultiAccount ? <Badge theme={theme} label={t("defaultBadge")} tone="ok" /> : null}
              {isNextUp ? <Badge theme={theme} label={t("nextUp")} tone="accent" /> : null}
              {policy.supportsBalancing && account.priority === "first" ? (
                <Badge theme={theme} label={t("priorityBadgeFirst")} tone="accent" />
              ) : null}
              {policy.supportsBalancing && account.priority === "last" ? (
                <Badge theme={theme} label={t("priorityBadgeLast")} tone="muted" />
              ) : null}
              {account.status === "limited" ? <Badge theme={theme} label={t("limitedBadge")} tone="danger" /> : null}
              {account.status === "signed_out" ? <Badge theme={theme} label={t("signedOutBadge")} tone="warning" /> : null}
              {account.status === "disabled" ? <Badge theme={theme} label={t("disabledBadge")} tone="muted" /> : null}
            </View>
            {subtitle ? (
              <Text style={text.small} numberOfLines={1}>
                {subtitle}
              </Text>
            ) : null}
          </View>
        </Pressable>

        {account.status === "signed_out" && policy.supportsMultiAccount ? (
          <Button
            theme={theme}
            size="small"
            tone="primary"
            icon="LogIn"
            label={t("signIn")}
            onPress={onSignIn}
          />
        ) : (
          <Button
            theme={theme}
            size="small"
            icon="RefreshCw"
            busy={refreshing}
            label={refreshing ? t("checking") : t("refresh")}
            disabled={account.status === "signed_out"}
            onPress={onRefresh}
          />
        )}
      </View>

      {/* Usage windows summary (top 2 when collapsed, all when expanded) */}
      {windows.length > 0 ? (
        <View style={{ gap: 6 }}>
          {displayedWindows.map((w) => {
            const reset = formatResetIn(w.resetsAt);
            const barColor = toneColor(theme, w.usedPercent >= 90 ? "danger" : w.usedPercent >= 70 ? "warning" : "ok");
            return (
              <View key={w.id} style={{ gap: 3 }}>
                <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 8 }}>
                  <Text style={text.small}>{w.label}</Text>
                  <Text style={[text.small, TABULAR_NUMS]}>
                    {formatPercent(w.usedPercent)}
                    {reset ? ` · ${t("resetsPrefix")} ${reset}` : ""}
                  </Text>
                </View>
                <ProgressBar theme={theme} percent={w.usedPercent} color={barColor} />
              </View>
            );
          })}

          {hiddenWindowCount > 0 ? (
            <Pressable onPress={onToggleExpand}>
              <Text style={[text.small, { color: theme.colors.accent }]}>
                {t("showAllWindows")} (+{hiddenWindowCount})
              </Text>
            </Pressable>
          ) : null}

          {!expanded && account.forecast?.runsOutLabel ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
              <Badge theme={theme} label={`${t("forecastRunsOut")} ${account.forecast.runsOutLabel}`} tone="warning" />
              <Text style={text.small}>{account.forecast.windowLabel}</Text>
            </View>
          ) : null}
        </View>
      ) : (
        <Text style={text.small}>
          {account.usage?.error ?? (policy.refreshPolicy === "manual" ? t("clickRefreshQuota") : t("noUsageYet"))}
        </Text>
      )}

      {/* Expanded detail: forecast, 7-day trend, linked agents/folders, 3-way priority selector, and actions */}
      {expanded ? (
        <View style={{ borderTopWidth: 1, borderTopColor: theme.colors.border, paddingTop: 10, gap: 12 }}>
          {account.forecast ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
              <Badge
                theme={theme}
                label={
                  account.forecast.runsOutLabel
                    ? `${t("forecastRunsOut")} ${account.forecast.runsOutLabel}`
                    : t("forecastOnTrack")
                }
                tone={account.forecast.runsOutLabel ? "warning" : "ok"}
              />
              <Text style={text.small}>{account.forecast.windowLabel}</Text>
            </View>
          ) : null}

          {account.trend.some((p) => p !== null) ? (
            <View style={{ gap: 4 }}>
              <Text style={text.small}>{t("trend7d")}</Text>
              <Sparkline theme={theme} points={account.trend} />
            </View>
          ) : null}

          {account.usage ? (
            <Text style={[text.small, TABULAR_NUMS]}>
              {t("updatedPrefix")} {formatAge(account.usage.fetchedAt)}
              {account.usage.extra ? ` · ${t("extraPrefix")}: ${formatExtra(account.usage.extra)}` : ""}
            </Text>
          ) : null}

          {account.folders.length > 0 ? (
            <View style={{ gap: 4 }}>
              <Text style={text.small}>{t("pinnedFoldersSection")}</Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {account.folders.map((folder) => (
                  <Badge key={folder} theme={theme} label={folderName(folder)} tone="muted" />
                ))}
              </View>
            </View>
          ) : null}

          {policy.supportsBalancing && account.status !== "signed_out" ? (
            <View style={{ gap: 6 }}>
              <Text style={text.small}>{t("priorityLabel")}</Text>
              <SegmentedTabs
                theme={theme}
                value={account.priority}
                disabled={savingPriority}
                options={priorityOptions}
                onChange={(priority) => void selectPriority(priority)}
              />
            </View>
          ) : null}

          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            {policy.supportsMultiAccount && !account.isDefault && account.status !== "signed_out" ? (
              <Button
                theme={theme}
                size="small"
                icon="Star"
                label={t("setDefault")}
                onPress={() =>
                  void store
                    .rpc(setDefaultAccount, { accountId: account.id })
                    .then((res) => {
                      const moved = res.reopened.length + res.deferred.length;
                      toast.show(
                        moved > 0 ? `Default set (${moved} agent(s) updating)` : `Default set to ${account.label}`,
                        { variant: "success" },
                      );
                    })
                    .catch((e) => toast.error(describe(e)))
                }
              />
            ) : null}
            {policy.supportsMultiAccount ? (
              <Button
                theme={theme}
                size="small"
                icon={account.disabled ? "CirclePlay" : "CirclePause"}
                label={account.disabled ? t("enable") : t("disable")}
                onPress={() =>
                  void store
                    .rpc(setAccountEnabled, { accountId: account.id, enabled: account.disabled })
                    .then((res) => {
                      const moved = res.reopened.length + res.deferred.length;
                      toast.show(
                        `${account.label} ${account.disabled ? "enabled" : "disabled"}${moved > 0 ? ` · ${moved} agent(s) moved` : ""}`,
                        { variant: "success" },
                      );
                    })
                    .catch((e) => toast.error(describe(e)))
                }
              />
            ) : null}
            <Button theme={theme} size="small" icon="Pencil" label={t("rename")} onPress={onRename} />
            {account.status === "limited" ? (
              <Button
                theme={theme}
                size="small"
                icon="CircleCheck"
                label={t("clearLimit")}
                onPress={() => void store.rpc(clearAccountLimit, { accountId: account.id }).catch((e) => toast.error(describe(e)))}
              />
            ) : null}
            {account.usage?.resets?.usableNow ? (
              <Button
                theme={theme}
                size="small"
                tone="primary"
                icon="TimerReset"
                label={`Use reset (${account.usage.resets.available})`}
                onPress={() =>
                  void store
                    .rpc(redeemReset, { accountId: account.id })
                    .then((r) => toast.show(r.message, { variant: r.outcome === "reset" ? "success" : "info" }))
                    .catch((e) => toast.error(describe(e)))
                }
              />
            ) : null}
            {account.kind === "managed" ? (
              <Button theme={theme} size="small" tone="danger" icon="Trash2" label={t("remove")} onPress={() => onConfirm("remove")} />
            ) : policy.supportsMultiAccount && account.status !== "signed_out" ? (
              <Button theme={theme} size="small" icon="LogOut" label={t("signOut")} onPress={() => onConfirm("signout")} />
            ) : null}
          </View>
        </View>
      ) : null}
    </Card>
  );
}

function RenameModal({ theme, account, store, onClose }: { theme: Theme; account: AccountView; store: AccountsStore; onClose(): void }) {
  const { t } = useTranslation(messages);
  const toast = useToast();
  const [label, setLabel] = useState(account.label);
  const [saving, setSaving] = useState(false);

  const save = async () => {
    if (!label.trim()) return;
    setSaving(true);
    try {
      await store.rpc(renameAccount, { accountId: account.id, label: label.trim() });
      toast.show(`Renamed to ${label.trim()}`, { variant: "success" });
      onClose();
    } catch (error) {
      toast.error(describe(error));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal title={t("renameTitle")} open onOpenChange={(open) => !open && onClose()}>
      <Modal.Content>
        <View style={{ gap: 12 }}>
          <TextInput
            value={label}
            onChangeText={setLabel}
            maxLength={40}
            style={{
              color: theme.colors.foreground,
              backgroundColor: theme.colors.surface0,
              borderColor: theme.colors.border,
              borderWidth: 1,
              borderRadius: 8,
              paddingHorizontal: 10,
              paddingVertical: 8,
            }}
          />
          <ModalFooter>
            <Button theme={theme} label={t("cancel")} disabled={saving} onPress={onClose} />
            <Button theme={theme} tone="primary" busy={saving} label={t("save")} disabled={!label.trim()} onPress={() => void save()} />
          </ModalFooter>
        </View>
      </Modal.Content>
    </Modal>
  );
}

function ConfirmAccountModal({
  theme,
  account,
  action,
  store,
  onClose,
}: {
  theme: Theme;
  account: AccountView;
  action: "remove" | "signout";
  store: AccountsStore;
  onClose(): void;
}) {
  const text = useText(theme);
  const { t } = useTranslation(messages);
  const toast = useToast();
  const [busy, setBusy] = useState(false);

  const run = async () => {
    setBusy(true);
    try {
      if (action === "remove") {
        await store.rpc(removeAccount, { accountId: account.id });
        toast.show(`Removed ${account.label}`, { variant: "success" });
      } else {
        await store.rpc(signOutAccount, { accountId: account.id });
        toast.show(`Signed out ${account.label}`, { variant: "success" });
      }
      onClose();
    } catch (error) {
      toast.error(describe(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={action === "remove" ? t("confirmRemoveTitle") : t("confirmSignOutTitle")} open onOpenChange={(open) => !open && onClose()}>
      <Modal.Content>
        <View style={{ gap: 12 }}>
          <Text style={text.body}>
            {action === "remove"
              ? `Remove "${account.label}" (${FAMILY_LABEL[account.family]}) from Paseo Pulse? Any bound agents will fall back to the default account.`
              : `Sign out "${account.label}" (${FAMILY_LABEL[account.family]})? You can sign in again later.`}
          </Text>
          <ModalFooter>
            <Button theme={theme} label={t("cancel")} disabled={busy} onPress={onClose} />
            <Button theme={theme} tone="danger" busy={busy} label={t("confirmAction")} onPress={() => void run()} />
          </ModalFooter>
        </View>
      </Modal.Content>
    </Modal>
  );
}

function AddAccountModal({
  theme,
  family,
  accountId,
  accountLabel,
  state,
  store,
  onClose,
}: {
  theme: Theme;
  family: Family;
  accountId?: string;
  accountLabel?: string;
  state: StateView;
  store: AccountsStore;
  onClose(): void;
}) {
  const text = useText(theme);
  const toast = useToast();
  const [loginId, setLoginId] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);

  const login = state.logins.find((l) => l.id === loginId) ?? null;

  useEffect(() => {
    if (!loginId) return;
    return store.watchClosely();
  }, [loginId, store]);

  useEffect(() => {
    if (login?.step === "done") {
      toast.show(`Connected ${accountLabel ?? FAMILY_LABEL[family]}`, { variant: "success" });
      onClose();
    }
  }, [login?.step, accountLabel, family, onClose, toast]);

  const begin = async (method: "browser" | "code") => {
    setBusy(true);
    try {
      const started = await store.rpc(startLogin, { family, method, ...(accountId ? { accountId } : {}) });
      setLoginId(started.id);
    } catch (error) {
      toast.error(describe(error));
    } finally {
      setBusy(false);
    }
  };

  const sendCode = async () => {
    if (!loginId || !code.trim()) return;
    setBusy(true);
    try {
      await store.rpc(submitLoginCode, { loginId, code: code.trim() });
      setCode("");
    } catch (error) {
      toast.error(describe(error));
    } finally {
      setBusy(false);
    }
  };

  const cancel = async () => {
    if (loginId) await store.rpc(cancelLogin, { loginId }).catch(() => undefined);
    onClose();
  };

  const activeUrl = login?.codeUrl ?? login?.url ?? null;

  return (
    <Modal
      title={accountLabel ? `Sign in · ${accountLabel} (${FAMILY_LABEL[family]})` : `Add ${FAMILY_LABEL[family]} account`}
      open
      onOpenChange={(open) => !open && void cancel()}
    >
      <Modal.Content>
        {!login ? (
          <View style={{ gap: 12 }}>
            <Text style={text.body}>
              Sign in with the official {FAMILY_LABEL[family]} CLI in an isolated credential home.
            </Text>
            {policyOf(family).policyNote ? <Text style={text.small}>{policyOf(family).policyNote}</Text> : null}
            <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
              {state.browserSignIn ? (
                <Button theme={theme} tone="primary" label="Browser sign-in" disabled={busy} onPress={() => void begin("browser")} />
              ) : null}
              <Button theme={theme} tone={state.browserSignIn ? "secondary" : "primary"} label="Code / Device sign-in" disabled={busy} onPress={() => void begin("code")} />
            </View>
          </View>
        ) : (
          <View style={{ gap: 12 }}>
            <Text style={text.strong}>Status: {login.step}</Text>
            {login.message ? <Text style={text.muted}>{login.message}</Text> : null}
            {login.userCode ? (
              <Card theme={theme} padding={10}>
                <Text style={text.small}>Device code</Text>
                <Text style={[text.title, { letterSpacing: 2 }]}>{login.userCode}</Text>
                <Button
                  theme={theme}
                  size="small"
                  label="Copy code"
                  onPress={() => void copyText(login.userCode!).then(() => toast.show("Copied code", { variant: "success" }))}
                />
              </Card>
            ) : null}
            {activeUrl ? (
              <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
                <Button theme={theme} tone="primary" label="Open sign-in link" onPress={() => void openExternalUrl(activeUrl)} />
                <Button
                  theme={theme}
                  label="Copy link"
                  onPress={() => void copyText(activeUrl).then(() => toast.show("Copied link", { variant: "success" }))}
                />
              </View>
            ) : null}
            {login.codeUrl ? (
              <View style={{ gap: 8 }}>
                <TextInput
                  value={code}
                  onChangeText={setCode}
                  placeholder="Paste authorization code…"
                  placeholderTextColor={theme.colors.foregroundMuted}
                  style={{
                    color: theme.colors.foreground,
                    backgroundColor: theme.colors.surface0,
                    borderColor: theme.colors.border,
                    borderWidth: 1,
                    borderRadius: 8,
                    paddingHorizontal: 10,
                    paddingVertical: 8,
                  }}
                />
                <Button theme={theme} tone="primary" label="Submit code" disabled={busy || !code.trim()} onPress={() => void sendCode()} />
              </View>
            ) : null}
            <Pressable onPress={() => void cancel()}>
              <Text style={text.muted}>Cancel sign-in</Text>
            </Pressable>
          </View>
        )}
      </Modal.Content>
    </Modal>
  );
}
