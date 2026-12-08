import { useTranslation } from "@getpaseo/plugin/client";
import { copyText, useToast } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Text, View } from "react-native";
import { formatAge, formatPercent, formatPlan, formatResetIn } from "../shared/format";
import {
  matchOpenCodexProviderKey,
  type OpenCodexCredits,
  type OpenCodexProviderStatus,
  type OpenCodexQuotaWindow,
  type StateView,
} from "../shared/model";
import { formatTokensCompact } from "../shared/opencodex";
import { formatUsd } from "../shared/pricing";
import { refreshOpenCodexStatus } from "../shared/rpc";
import { describe, type AccountsStore } from "./store";
import { messages } from "./translations";
import { Badge, Button, Card, Dot, ProgressBar, TABULAR_NUMS, toneColor, useText, type Theme } from "./ui";

function barTone(pct: number): "ok" | "warning" | "danger" {
  return pct >= 90 ? "danger" : pct >= 70 ? "warning" : "ok";
}

function providerTone(p: OpenCodexProviderStatus): "ok" | "warning" | "danger" | "off" {
  if (!p.active) return "off";
  if (p.peakUsedPercent !== null && p.peakUsedPercent >= 95) return "danger";
  if ((p.accountCount > 0 && p.readyAccountCount === 0) || (p.peakUsedPercent !== null && p.peakUsedPercent >= 75)) {
    return "warning";
  }
  return "ok";
}

function formatCreditsLine(credits: OpenCodexCredits): string {
  if (credits.unit === "usd") {
    const used = `$${credits.used.toFixed(2)}`;
    if (credits.unlimited) return `${used} (unlimited)`;
    return `${used} / $${credits.limit.toFixed(2)}`;
  }
  if (credits.unlimited) return `${Math.round(credits.used)} credits`;
  return `${Math.round(credits.used)} / ${Math.round(credits.limit)} credits`;
}

function QuotaWindowList({
  theme,
  windows,
  barHeight = 5,
}: {
  theme: Theme;
  windows: readonly OpenCodexQuotaWindow[];
  barHeight?: number;
}) {
  const text = useText(theme);
  return (
    <View style={{ gap: 5 }}>
      {windows.map((w) => {
        const reset = formatResetIn(w.resetsAt);
        return (
          <View key={`${w.label}:${w.displayOnly ? "disp" : "act"}`} style={{ gap: 2 }}>
            <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
              <Text style={[text.small, { opacity: w.displayOnly ? 0.75 : 1 }]} numberOfLines={1}>
                {w.label}
              </Text>
              <Text style={[text.small, TABULAR_NUMS]}>
                {formatPercent(w.usedPercent)}
                {reset ? ` · ${reset}` : ""}
              </Text>
            </View>
            <ProgressBar theme={theme} percent={w.usedPercent} color={toneColor(theme, barTone(w.usedPercent))} height={barHeight} />
          </View>
        );
      })}
    </View>
  );
}

export function OpenCodexStatusCard({
  theme,
  state,
  store,
}: {
  theme: Theme;
  state: StateView;
  store: AccountsStore;
}) {
  const text = useText(theme);
  const toast = useToast();
  const { t } = useTranslation(messages);
  const [refreshing, setRefreshing] = useState(false);

  const isGateway = state.opencodexConnection === "gateway";
  const expectedSource = isGateway ? "remote-gateway" : "local-cli";
  const ocx = state.opencodexStatus?.source === expectedSource ? state.opencodexStatus : null;

  const refreshStatus = async () => {
    setRefreshing(true);
    try {
      await store.rpc(refreshOpenCodexStatus, { forceRefresh: true });
    } catch (error) {
      toast.error(describe(error));
    } finally {
      setRefreshing(false);
    }
  };

  const copyStartCommand = () => {
    void copyText("ocx start")
      .then(() => toast.show(t("cliCommandCopied"), { variant: "success" }))
      .catch((error) => toast.error(describe(error)));
  };

  const versionLabel = ocx?.cliVersion
    ? ocx.cliVersion.startsWith("v")
      ? ocx.cliVersion
      : `v${ocx.cliVersion}`
    : null;
  const roleLabel =
    ocx?.runtimeRole === "hub"
      ? t("opencodexRoleHub")
      : ocx?.runtimeRole === "client" || ocx?.runtimeRole === "child"
        ? t("opencodexRoleRemote")
        : null;

  return (
    <Card theme={theme}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <Text style={text.heading}>{isGateway ? t("opencodexGatewayStatusTitle") : t("opencodexStatusTitle")}</Text>
          {isGateway ? (
            !state.opencodexConfigured ? (
              <Badge theme={theme} label={t("opencodexGatewayNotConfigured")} tone="muted" />
            ) : ocx ? (
              <Badge
                theme={theme}
                label={ocx.proxyRunning ? t("opencodexGatewayConnected") : t("opencodexGatewayDisconnected")}
                tone={ocx.proxyRunning ? "ok" : "danger"}
              />
            ) : null
          ) : ocx ? (
            <Badge
              theme={theme}
              label={!ocx.available ? t("cliNotFound") : ocx.proxyRunning ? t("opencodexProxyRunning") : t("opencodexProxyStopped")}
              tone={!ocx.available ? "danger" : ocx.proxyRunning ? "ok" : "warning"}
            />
          ) : null}
          {versionLabel ? <Badge theme={theme} label={versionLabel} tone="muted" /> : null}
          {roleLabel ? <Badge theme={theme} label={roleLabel} tone="accent" /> : null}
        </View>
        {!isGateway || state.opencodexConfigured ? (
          <Button
            theme={theme}
            size="small"
            icon="RefreshCw"
            busy={refreshing}
            label={t("refresh")}
            onPress={() => void refreshStatus()}
          />
        ) : null}
      </View>

      {isGateway && !state.opencodexConfigured ? (
        <Text style={text.small}>{t("opencodexGatewaySetupHint")}</Text>
      ) : !ocx ? (
        <Text style={text.muted}>{t("opencodexStatusLoading")}</Text>
      ) : !isGateway && !ocx.available ? (
        <Text style={text.small}>{t("opencodexCliMissingHint")}</Text>
      ) : (
        <View style={{ gap: 10 }}>
          {!isGateway && !ocx.proxyRunning ? (
            <View
              style={{
                padding: 10,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: theme.colors.border,
                backgroundColor: theme.colors.surface0,
                gap: 6,
              }}
            >
              <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <Text style={[text.small, { flex: 1, minWidth: 180 }]}>{t("opencodexProxyStoppedHint")}</Text>
                <Button
                  theme={theme}
                  size="small"
                  icon="Copy"
                  label={t("opencodexCopyStartCmd")}
                  onPress={copyStartCommand}
                />
              </View>
              {ocx.proxyMessage ? (
                <Text style={text.small} numberOfLines={2}>
                  {ocx.proxyMessage}
                </Text>
              ) : null}
            </View>
          ) : null}

          {ocx.error ? (
            <Text style={[text.small, { color: isGateway && !ocx.proxyRunning ? theme.colors.statusDanger : theme.colors.statusWarning }]} numberOfLines={2}>
              {ocx.error}
            </Text>
          ) : null}

          {isGateway && !ocx.proxyRunning ? null : ocx.providers.length === 0 ? (
            <Text style={text.muted}>{isGateway ? t("opencodexGatewayNoProviders") : t("opencodexNoProviders")}</Text>
          ) : (
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
              {ocx.providers.map((provider) => {
                const providerAccounts = ocx.accounts.filter((a) => a.provider === provider.name);
                const providerUsage =
                  state.opencodexTelemetry?.providers.find((u) => matchOpenCodexProviderKey(u.provider, provider.name)) ??
                  null;
                return (
                  <View key={provider.name} style={{ flexBasis: "48%", flexGrow: 1, minWidth: 260 }}>
                    <Card theme={theme} padding={12}>
                      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap", flex: 1, minWidth: 140 }}>
                          <Dot color={toneColor(theme, providerTone(provider))} />
                          <Text style={text.strong} numberOfLines={1}>
                            {provider.label ?? provider.name}
                          </Text>
                          {provider.isDefault ? <Badge theme={theme} label={t("defaultBadge")} tone="accent" /> : null}
                          {provider.authMode ? <Badge theme={theme} label={provider.authMode} tone="muted" /> : null}
                        </View>
                        {providerAccounts.length > 0 ? (
                          <Badge
                            theme={theme}
                            label={`${provider.readyAccountCount}/${providerAccounts.length}`}
                            tone={provider.readyAccountCount > 0 ? "ok" : "warning"}
                          />
                        ) : provider.modelCount > 0 ? (
                          <Badge
                            theme={theme}
                            label={`${provider.modelCount} ${t("opencodexModelsCountSuffix")}`}
                            tone="muted"
                          />
                        ) : null}
                      </View>

                      {provider.windows.length > 0 ? <QuotaWindowList theme={theme} windows={provider.windows} /> : null}

                      {provider.credits || provider.claudeExtraUsage ? (
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                          {provider.credits ? (
                            <Text style={[text.small, TABULAR_NUMS]}>{formatCreditsLine(provider.credits)}</Text>
                          ) : null}
                          {provider.claudeExtraUsage ? (
                            <Badge
                              theme={theme}
                              label={`${t("extraPrefix")}: ${provider.claudeExtraUsage}`}
                              tone={provider.claudeExtraUsage === "exhausted" ? "danger" : provider.claudeExtraUsage === "enabled" ? "ok" : "muted"}
                            />
                          ) : null}
                        </View>
                      ) : null}

                      {providerAccounts.length > 0 ? (
                        <View style={{ gap: 8 }}>
                          {providerAccounts.map((acc) => {
                            const accTone = acc.needsReauth || (acc.peakUsedPercent !== null && acc.peakUsedPercent >= 100)
                              ? "danger"
                              : acc.paused
                                ? "off"
                                : acc.validationPending || (acc.peakUsedPercent !== null && acc.peakUsedPercent >= 75)
                                  ? "warning"
                                  : "ok";
                            const planLabel = formatPlan(acc.plan);
                            return (
                              <View
                                key={`${acc.provider}:${acc.id}`}
                                style={{
                                  paddingTop: 6,
                                  borderTopWidth: 1,
                                  borderTopColor: theme.colors.border,
                                  gap: 4,
                                }}
                              >
                                <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 120 }}>
                                    <Dot color={toneColor(theme, accTone)} size={7} />
                                    <Text style={text.strong} numberOfLines={1}>
                                      {acc.label}
                                    </Text>
                                    {planLabel ? <Badge theme={theme} label={planLabel} tone="muted" /> : null}
                                  </View>
                                  <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexWrap: "wrap" }}>
                                    {acc.active ? <Badge theme={theme} label={t("opencodexActiveBadge")} tone="ok" /> : null}
                                    {acc.paused ? (
                                      <Badge
                                        theme={theme}
                                        label={acc.pauseReason ? `${t("opencodexPausedBadge")}: ${acc.pauseReason}` : t("opencodexPausedBadge")}
                                        tone="warning"
                                      />
                                    ) : null}
                                    {acc.needsReauth ? <Badge theme={theme} label={t("opencodexReauthBadge")} tone="danger" /> : null}
                                    {acc.validationPending ? <Badge theme={theme} label={t("opencodexPendingBadge")} tone="warning" /> : null}
                                  </View>
                                </View>

                                {acc.windows.length > 0 ? (
                                  <QuotaWindowList theme={theme} windows={acc.windows} barHeight={4} />
                                ) : acc.quotaUnavailable ? (
                                  <Text style={text.small}>
                                    {t("opencodexQuotaUnavailable")}
                                    {acc.quotaFailure ? ` (${acc.quotaFailure})` : ""}
                                  </Text>
                                ) : acc.quotaUnknownReason ? (
                                  <Text style={text.small}>
                                    {t("opencodexQuotaUnknown")} ({acc.quotaUnknownReason})
                                  </Text>
                                ) : acc.credits ? (
                                  <Text style={[text.small, TABULAR_NUMS]}>{formatCreditsLine(acc.credits)}</Text>
                                ) : (
                                  <Text style={text.small}>{t("noUsageYet")}</Text>
                                )}
                              </View>
                            );
                          })}
                        </View>
                      ) : !isGateway && ocx.proxyRunning && provider.windows.length === 0 ? (
                        <Text style={text.small}>{t("opencodexNoAccounts")}</Text>
                      ) : null}

                      {state.opencodexTelemetry ? (
                        <View
                          style={{
                            paddingTop: 6,
                            borderTopWidth: 1,
                            borderTopColor: theme.colors.border,
                            flexDirection: "row",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 6,
                            flexWrap: "wrap",
                          }}
                        >
                          <Badge theme={theme} label={state.opencodexTelemetry.range} tone="muted" />
                          {providerUsage ? (
                            <Text style={[text.small, TABULAR_NUMS, { flex: 1, textAlign: "right" }]}>
                              {providerUsage.requests} req · {formatTokensCompact(providerUsage.totalTokens)} tok
                              {providerUsage.cacheHitRatePct !== null ? ` · ${providerUsage.cacheHitRatePct}% cache` : ""}
                              {providerUsage.estimatedCostUsd !== null
                                ? ` · ~${formatUsd(providerUsage.estimatedCostUsd)}`
                                : ""}
                            </Text>
                          ) : (
                            <Text style={[text.small, { flex: 1, textAlign: "right" }]}>
                              {t("opencodexNoProviderUsage")}
                            </Text>
                          )}
                        </View>
                      ) : null}
                    </Card>
                  </View>
                );
              })}
            </View>
          )}

          {ocx.notes.length > 0 ? (
            <View style={{ gap: 2 }}>
              {ocx.notes.slice(0, 3).map((note, idx) => (
                <Text key={idx} style={text.small} numberOfLines={2}>
                  · {note}
                </Text>
              ))}
            </View>
          ) : null}

          <Text style={text.small}>
            {t("updatedPrefix")} {formatAge(ocx.updatedAt)}
            {ocx.proxyUrl ? ` · ${ocx.proxyUrl}` : ""}
          </Text>
        </View>
      )}
    </Card>
  );
}
