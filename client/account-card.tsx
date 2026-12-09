import { useTranslation } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  accountSubtitle,
  folderName,
  formatAge,
  formatExtra,
  formatPercent,
  formatPlan,
  formatResetIn,
  roomTone,
} from "../shared/format";
import { type AccountPriority, type AccountView } from "../shared/model";
import { policyOf } from "../shared/policy";
import {
  clearAccountLimit,
  redeemReset,
  setAccountEnabled,
  setAccountPriority,
  setDefaultAccount,
} from "../shared/rpc";
import { describe, type AccountsStore } from "./store";
import { messages } from "./translations";
import { Badge, Button, Card, Dot, ProgressBar, SegmentedTabs, Sparkline, TABULAR_NUMS, toneColor, useText, type Theme } from "./ui";

export function AccountCard({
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
