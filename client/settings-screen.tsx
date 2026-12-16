import { useSettings, useTranslation, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import {
  Modal,
  ScrollView,
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
  TextInput,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Text, View } from "react-native";
import {
  openCodexGatewayOrigin,
  otelEndpointOrigin,
  resolveBoundOpenCodexApiKey,
  resolveBoundOtelHeaders,
  resolveBoundSyncToken,
  resolveOpenCodexConnectionMode,
  syncServerOrigin,
  type Family,
} from "../shared/model";
import { preferences } from "../shared/preferences";
import {
  exportOtelBatch,
  removeOpenCodexProfile,
  setActiveOpenCodexProfile,
  syncNow,
  testAlert,
  testOpenCodexGateway,
  testOtelConnection,
  testSyncConnection,
  upsertOpenCodexProfile,
} from "../shared/rpc";
import { HostContextBanner } from "./host-badge";
import { describe, useStore, type AccountsStore } from "./store";
import { messages } from "./translations";
import { Badge, Button, ModalFooter, useText } from "./ui";

const FALLBACK_PRESETS: ReadonlyArray<{ label: string; value: string; order: Family[] }> = [
  { label: "Claude → Codex → Antigravity → Grok", value: "claude,codex,agy,grok", order: ["claude", "codex", "agy", "grok"] },
  { label: "Codex → Claude → Antigravity → Grok", value: "codex,claude,agy,grok", order: ["codex", "claude", "agy", "grok"] },
  { label: "Antigravity → Claude → Codex → Grok", value: "agy,claude,codex,grok", order: ["agy", "claude", "codex", "grok"] },
  { label: "Grok → Claude → Codex → Antigravity", value: "grok,claude,codex,agy", order: ["grok", "claude", "codex", "agy"] },
];

export function PreferencesScreen({
  theme,
  host,
  store,
  onOpenAccounts,
}: PluginSurfaceProps & { store: AccountsStore; onOpenAccounts(): void }) {
  const text = useText(theme);
  const toast = useToast();
  const { t } = useTranslation(messages);
  const settings = useSettings(preferences);
  const { state } = useStore(store);
  const [profileModalOpen, setProfileModalOpen] = useState(false);
  const [profileName, setProfileName] = useState("");
  const [savingProfile, setSavingProfile] = useState(false);

  if (settings.status !== "ready") {
    return (
      <View style={{ padding: 16 }}>
        <Text style={text.muted}>
          {settings.status === "error" ? `${t("settingsLoadError")}: ${settings.error}` : t("settingsLoading")}
        </Text>
      </View>
    );
  }

  const values = settings.values;
  const revision = settings.revision;
  const update = (patch: Partial<typeof values>) => {
    void settings.save({ ...values, ...patch }, revision).catch((error: unknown) => toast.error(describe(error)));
  };

  const switchThresholds = [
    { label: t("settingsSwitchOff"), value: "100" },
    { label: "95%", value: "95" },
    { label: t("settingsSwitchRecommended"), value: "92" },
    { label: "85%", value: "85" },
    { label: "80%", value: "80" },
  ];

  const currentFallbackKey = values.fallbackOrder.join(",");
  const matchedFallback = FALLBACK_PRESETS.find((p) => p.value === currentFallbackKey)?.value ?? FALLBACK_PRESETS[0]!.value;
  const connectionMode = resolveOpenCodexConnectionMode(
    values.opencodexConnection,
    Boolean(values.opencodexUrl.trim() || state?.activeOpencodexProfileId),
  );
  const currentUrlOrigin = openCodexGatewayOrigin(values.opencodexUrl);
  const effectivePrefsApiKey = resolveBoundOpenCodexApiKey({
    targetUrl: values.opencodexUrl,
    key: values.opencodexApiKey,
    keyOrigin: values.opencodexApiKeyOrigin,
    fallbackUrl: values.opencodexUrl,
  });
  const displayedApiKey = !values.opencodexApiKeyOrigin && !currentUrlOrigin ? values.opencodexApiKey : effectivePrefsApiKey;
  const currentSyncOrigin = syncServerOrigin(values.syncUrl);
  const effectiveSyncToken = resolveBoundSyncToken({
    targetUrl: values.syncUrl,
    token: values.syncApiToken,
    tokenOrigin: values.syncApiTokenOrigin,
    fallbackUrl: values.syncUrl,
  });
  const displayedSyncToken = !values.syncApiTokenOrigin && !currentSyncOrigin ? values.syncApiToken : effectiveSyncToken;
  const currentOtelOrigin = otelEndpointOrigin(values.otelEndpoint);
  const effectiveOtelHeaders = resolveBoundOtelHeaders({
    targetEndpoint: values.otelEndpoint,
    headers: values.otelHeaders,
    headersOrigin: values.otelHeadersOrigin,
    fallbackEndpoint: values.otelEndpoint,
  });
  const displayedOtelHeaders = !values.otelHeadersOrigin && !currentOtelOrigin ? values.otelHeaders : effectiveOtelHeaders;
  const localOcxStatus = state?.opencodexStatus?.source === "local-cli" ? state.opencodexStatus : null;

  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, gap: 16 }}>
      <HostContextBanner theme={theme} host={host} hostInfo={state?.hostInfo} connected={Boolean(state)} />
      <SettingsSection title={t("settingsSectionMode")}>
        <SettingsCard>
          <SettingsSelect
            label={t("settingsOperatingMode")}
            hint={t("settingsOperatingModeHint")}
            value={values.operatingMode}
            options={[
              { label: t("settingsModeDirect"), value: "direct" },
              { label: t("settingsModeOpencodex"), value: "opencodex" },
            ]}
            onValueChange={(val) => update({ operatingMode: val === "opencodex" ? "opencodex" : "direct" })}
          />
          {values.operatingMode === "opencodex" ? (
            <>
              <SettingsSelect
                label={t("settingsOpencodexConnection")}
                hint={t("settingsOpencodexConnectionHint")}
                value={connectionMode}
                options={[
                  { label: t("settingsOpencodexConnLocal"), value: "local" },
                  { label: t("settingsOpencodexConnGateway"), value: "gateway" },
                ]}
                onValueChange={(val) => update({ opencodexConnection: val === "gateway" ? "gateway" : "local" })}
              />
              {connectionMode === "gateway" ? (
                <>
                  <SettingsInput
                    label={t("settingsOpencodexUrl")}
                    hint={t("settingsOpencodexUrlHint")}
                    initialValue={values.opencodexUrl}
                    placeholder="http://192.168.0.10:10100"
                    onChangeText={(opencodexUrl) =>
                      update({
                        opencodexUrl,
                        opencodexApiKeyOrigin:
                          values.opencodexApiKeyOrigin ||
                          (values.opencodexApiKey.trim() ? (openCodexGatewayOrigin(values.opencodexUrl) ?? "") : ""),
                      })
                    }
                  />
                  <SettingsInput
                    key={currentUrlOrigin ?? "no-origin"}
                    label={t("settingsOpencodexApiKey")}
                    hint={t("settingsOpencodexApiKeyHint")}
                    initialValue={displayedApiKey}
                    placeholder="ocx-..."
                    onChangeText={(opencodexApiKey) =>
                      update({
                        opencodexApiKey,
                        opencodexApiKeyOrigin: opencodexApiKey.trim()
                          ? (openCodexGatewayOrigin(values.opencodexUrl) ?? "")
                          : "",
                      })
                    }
                  />
                  <SettingsAction
                    label={t("settingsOpencodexTest")}
                    hint={t("settingsOpencodexTestHint")}
                    actionLabel={t("settingsOpencodexTestAction")}
                    disabled={!values.opencodexUrl.trim()}
                    onPress={() =>
                      void store
                        .rpc(
                          testOpenCodexGateway,
                          { url: values.opencodexUrl.trim(), apiKey: effectivePrefsApiKey },
                          { skipStateRefresh: true },
                        )
                        .then((res) => {
                          const topNames = res.models.slice(0, 3).map((m) => m.id).join(", ");
                          toast.show(
                            topNames
                              ? `OpenCodex connected (${res.modelCount}: ${topNames})`
                              : `OpenCodex connected (${res.modelCount} model(s))`,
                            { variant: "success" },
                          );
                        })
                        .catch((error: unknown) => toast.error(describe(error)))
                    }
                  />
                  <SettingsAction
                    label={t("opencodexSaveProfileAction")}
                    hint={t("opencodexSaveProfileHint")}
                    actionLabel={t("opencodexSaveProfileAction")}
                    disabled={!values.opencodexUrl.trim()}
                    onPress={() => {
                      setProfileName("");
                      setProfileModalOpen(true);
                    }}
                  />
                </>
              ) : (
                <View
                  style={{
                    paddingHorizontal: 14,
                    paddingVertical: 10,
                    flexDirection: "row",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 8,
                    flexWrap: "wrap",
                  }}
                >
                  <Text style={[text.small, { flex: 1, minWidth: 180 }]}>{t("settingsOpencodexLocalSummary")}</Text>
                  {localOcxStatus ? (
                    <Badge
                      theme={theme}
                      label={
                        !localOcxStatus.available
                          ? t("cliNotFound")
                          : localOcxStatus.proxyRunning
                            ? t("opencodexProxyRunning")
                            : t("opencodexProxyStopped")
                      }
                      tone={!localOcxStatus.available ? "danger" : localOcxStatus.proxyRunning ? "ok" : "warning"}
                    />
                  ) : null}
                </View>
              )}
            </>
          ) : null}
        </SettingsCard>
      </SettingsSection>

      {values.operatingMode === "opencodex" && connectionMode === "gateway" && (state?.opencodexProfiles.length ?? 0) > 0 ? (
        <SettingsSection title={t("opencodexProfilesTitle")}>
          <SettingsCard>
            <View style={{ gap: 10 }}>
              {state?.opencodexProfiles.map((prof) => {
                const isActive = prof.id === state.activeOpencodexProfileId;
                return (
                  <View
                    key={prof.id}
                    style={{
                      flexDirection: "row",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 8,
                      flexWrap: "wrap",
                      paddingVertical: 4,
                    }}
                  >
                    <View style={{ flex: 1, minWidth: 160, gap: 2 }}>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                        <Text style={text.strong}>{prof.name}</Text>
                        {isActive ? <Badge theme={theme} label={t("opencodexActiveBadge")} tone="ok" /> : null}
                        {prof.hasApiKey ? <Badge theme={theme} label={t("opencodexKeySetBadge")} tone="accent" /> : null}
                      </View>
                      <Text style={text.small} numberOfLines={1}>
                        {prof.url}
                      </Text>
                    </View>
                    <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
                      {!isActive ? (
                        <Button
                          theme={theme}
                          size="small"
                          tone="primary"
                          label={t("opencodexUseAction")}
                          onPress={() =>
                            void store
                              .rpc(setActiveOpenCodexProfile, { profileId: prof.id })
                              .then(() => toast.show(`${prof.name} active`, { variant: "success" }))
                              .catch((error: unknown) => toast.error(describe(error)))
                          }
                        />
                      ) : null}
                      <Button
                        theme={theme}
                        size="small"
                        label={t("settingsOpencodexTestAction")}
                        onPress={() =>
                          void store
                            .rpc(testOpenCodexGateway, { url: prof.url, profileId: prof.id }, { skipStateRefresh: true })
                            .then((res) => toast.show(`${prof.name}: ${res.modelCount} model(s)`, { variant: "success" }))
                            .catch((error: unknown) => toast.error(describe(error)))
                        }
                      />
                      <Button
                        theme={theme}
                        size="small"
                        tone="danger"
                        label={t("opencodexDeleteAction")}
                        onPress={() =>
                          void store
                            .rpc(removeOpenCodexProfile, { profileId: prof.id })
                            .catch((error: unknown) => toast.error(describe(error)))
                        }
                      />
                    </View>
                  </View>
                );
              })}
            </View>
          </SettingsCard>
        </SettingsSection>
      ) : null}

      <Modal title={t("opencodexSaveProfileModalTitle")} open={profileModalOpen} onOpenChange={(open) => !open && setProfileModalOpen(false)}>
        <Modal.Content>
          <View style={{ gap: 12 }}>
            <Text style={text.small}>{t("opencodexProfileNameLabel")}</Text>
            <TextInput
              value={profileName}
              onChangeText={setProfileName}
              placeholder="Office Router"
              maxLength={60}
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
            <Text style={text.small} numberOfLines={1}>
              {values.opencodexUrl.trim()}
            </Text>
            <ModalFooter>
              <Button theme={theme} label={t("cancel")} disabled={savingProfile} onPress={() => setProfileModalOpen(false)} />
              <Button
                theme={theme}
                tone="primary"
                busy={savingProfile}
                disabled={!profileName.trim() || !values.opencodexUrl.trim()}
                label={t("save")}
                onPress={() => {
                  setSavingProfile(true);
                  void store
                    .rpc(upsertOpenCodexProfile, {
                      name: profileName.trim(),
                      url: values.opencodexUrl.trim(),
                      apiKey: effectivePrefsApiKey,
                      activate: true,
                    })
                    .then(() => {
                      setProfileModalOpen(false);
                      toast.show(`Saved ${profileName.trim()}`, { variant: "success" });
                    })
                    .catch((error: unknown) => toast.error(describe(error)))
                    .finally(() => setSavingProfile(false));
                }}
              />
            </ModalFooter>
          </View>
        </Modal.Content>
      </Modal>

      {values.operatingMode === "direct" ? (
      <SettingsSection title={t("settingsSectionRouting")}>
        <SettingsCard>
          <SettingsSwitch
            label={t("settingsAutoSwitch")}
            hint={t("settingsAutoSwitchHint")}
            value={values.autoSwitch}
            onValueChange={(autoSwitch) => update({ autoSwitch })}
          />
          <SettingsSwitch
            label={t("settingsAutoContinue")}
            hint={t("settingsAutoContinueHint")}
            value={values.autoContinue}
            onValueChange={(autoContinue) => update({ autoContinue })}
          />
          <SettingsSwitch
            label={t("settingsMoveOnDefault")}
            hint={t("settingsMoveOnDefaultHint")}
            value={values.moveAgentsOnDefaultChange}
            onValueChange={(moveAgentsOnDefaultChange) => update({ moveAgentsOnDefaultChange })}
          />
          <SettingsSwitch
            label={t("settingsBalanceNew")}
            hint={t("settingsBalanceNewHint")}
            value={values.balanceNewAgents}
            onValueChange={(balanceNewAgents) => update({ balanceNewAgents })}
          />
          <SettingsSwitch
            label={t("settingsForkOther")}
            hint={t("settingsForkOtherHint")}
            value={values.forkOtherProvider}
            onValueChange={(forkOtherProvider) => update({ forkOtherProvider })}
          />
          <SettingsSelect
            label={t("settingsFallbackOrder")}
            hint={t("settingsFallbackOrderHint")}
            value={matchedFallback}
            options={FALLBACK_PRESETS.map((p) => ({ label: p.label, value: p.value }))}
            onValueChange={(val) => {
              const found = FALLBACK_PRESETS.find((p) => p.value === val);
              if (found) update({ fallbackOrder: found.order });
            }}
          />
          <SettingsSelect
            label={t("settingsSwitchAt")}
            hint={t("settingsSwitchAtHint")}
            value={String(values.switchAt)}
            options={switchThresholds}
            onValueChange={(val) => update({ switchAt: Number(val) })}
          />
        </SettingsCard>
      </SettingsSection>
      ) : null}

      <SettingsSection title={t("settingsSectionTimeUi")}>
        <SettingsCard>
          <SettingsSwitch
            label={t("settingsIncludeBg")}
            hint={t("settingsIncludeBgHint")}
            value={values.includeBackgroundAgents}
            onValueChange={(includeBackgroundAgents) => update({ includeBackgroundAgents })}
          />
          <SettingsSwitch
            label={t("settingsShowPill")}
            hint={t("settingsShowPillHint")}
            value={values.showComposerPill}
            onValueChange={(showComposerPill) => update({ showComposerPill })}
          />
          <SettingsSwitch
            label={t("settingsAgyAutoRefresh")}
            hint={t("settingsAgyAutoRefreshHint")}
            value={values.agyAutoRefresh}
            onValueChange={(agyAutoRefresh) => update({ agyAutoRefresh })}
          />
          <SettingsAction
            label={t("settingsOpenDashboard")}
            hint={t("settingsOpenDashboardHint")}
            actionLabel={t("settingsOpenAction")}
            onPress={onOpenAccounts}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t("settingsSectionAlerts")}>
        <SettingsCard>
          <SettingsSwitch
            label={t("settingsNativeNotif")}
            hint={t("settingsNativeNotifHint")}
            value={values.nativeNotifications}
            onValueChange={(nativeNotifications) => update({ nativeNotifications })}
          />
          <SettingsInput
            label={t("settingsAlertUrl")}
            hint={t("settingsAlertUrlHint")}
            initialValue={values.alertUrl}
            placeholder="https://ntfy.sh/my-topic"
            onChangeText={(alertUrl) => update({ alertUrl })}
          />
          <SettingsAction
            label={t("settingsTestWebhook")}
            hint={t("settingsTestWebhookHint")}
            actionLabel={t("settingsSendTest")}
            disabled={!values.alertUrl.trim()}
            onPress={() =>
              void store
                .rpc(testAlert, { url: values.alertUrl.trim() }, { skipStateRefresh: true })
                .then(() => toast.show("Test alert sent", { variant: "success" }))
                .catch((error: unknown) => toast.error(describe(error)))
            }
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t("settingsSectionSync")}>
        <SettingsCard>
          <SettingsSwitch
            label={t("settingsSyncEnabled")}
            hint={t("settingsSyncEnabledHint")}
            value={values.syncEnabled}
            onValueChange={(syncEnabled) => update({ syncEnabled })}
          />
          {values.syncEnabled ? (
            <>
              <SettingsInput
                label={t("settingsSyncUrl")}
                hint={t("settingsSyncUrlHint")}
                initialValue={values.syncUrl}
                placeholder="https://sync.example.com"
                onChangeText={(syncUrl) =>
                  update({
                    syncUrl,
                    syncApiTokenOrigin:
                      values.syncApiTokenOrigin ||
                      (values.syncApiToken.trim() ? (syncServerOrigin(values.syncUrl) ?? "") : ""),
                  })
                }
              />
              <SettingsInput
                key={currentSyncOrigin ?? "no-sync-origin"}
                label={t("settingsSyncToken")}
                hint={t("settingsSyncTokenHint")}
                initialValue={displayedSyncToken}
                placeholder="pls_live_..."
                secureTextEntry
                onChangeText={(syncApiToken) =>
                  update({
                    syncApiToken,
                    syncApiTokenOrigin: syncApiToken.trim() ? (syncServerOrigin(values.syncUrl) ?? "") : "",
                  })
                }
              />
              <SettingsInput
                label={t("settingsSyncDeviceLabel")}
                hint={t("settingsSyncDeviceLabelHint")}
                initialValue={values.syncDeviceLabel}
                placeholder="MacBook Pro"
                onChangeText={(syncDeviceLabel) => update({ syncDeviceLabel })}
              />
              <SettingsSelect
                label={t("settingsSyncPrivacy")}
                hint={t("settingsSyncPrivacyHint")}
                value={values.syncPrivacyMode}
                options={[
                  { label: t("settingsSyncPrivacyStandard"), value: "standard" },
                  { label: t("settingsSyncPrivacyStrict"), value: "strict" },
                ]}
                onValueChange={(val) => update({ syncPrivacyMode: val === "strict" ? "strict" : "standard" })}
              />
              <SettingsAction
                label={t("settingsSyncTest")}
                hint={t("settingsSyncTestHint")}
                actionLabel={t("settingsOpencodexTestAction")}
                disabled={!values.syncUrl.trim() || !effectiveSyncToken}
                onPress={() =>
                  void store
                    .rpc(
                      testSyncConnection,
                      { url: values.syncUrl.trim(), apiToken: effectiveSyncToken },
                      { skipStateRefresh: true },
                    )
                    .then((res) =>
                      toast.show(
                        `${res.plan}${res.licensedOrg ? ` (${res.licensedOrg})` : ""} · ${res.userEmail}`,
                        { variant: "success" },
                      ),
                    )
                    .catch((error: unknown) => toast.error(describe(error)))
                }
              />
              <SettingsAction
                label={t("settingsSyncRun")}
                hint={t("settingsSyncRunHint")}
                actionLabel={t("settingsSyncRunAction")}
                disabled={!values.syncUrl.trim() || !effectiveSyncToken}
                onPress={() =>
                  void store
                    .rpc(syncNow, {})
                    .then((res) =>
                      toast.show(
                        `Synced +${res.pushedAccepted} / pulled ${res.pulledTurns} (${res.remoteDeviceCount} devices)`,
                        { variant: "success" },
                      ),
                    )
                    .catch((error: unknown) => toast.error(describe(error)))
                }
              />
              <View
                style={{
                  paddingHorizontal: 14,
                  paddingVertical: 10,
                  flexDirection: "row",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: 8,
                  flexWrap: "wrap",
                }}
              >
                <Text style={[text.small, { flex: 1, minWidth: 180 }]}>
                  {`${t("settingsSyncLastLabel")}: ${
                    state?.syncStatus?.lastSyncAt
                      ? `${state.syncStatus.lastSyncAt} · ${state.syncStatus.remoteTurnCount} remote turns`
                      : t("settingsSyncNever")
                  }${state?.syncStatus?.error ? ` (${state.syncStatus.error})` : ""}`}
                </Text>
                {state?.syncStatus?.plan ? (
                  <Badge
                    theme={theme}
                    label={
                      state.syncStatus.licensedOrg
                        ? `${state.syncStatus.plan} · ${state.syncStatus.licensedOrg}`
                        : state.syncStatus.plan
                    }
                    tone={state.syncStatus.error ? "danger" : "ok"}
                  />
                ) : null}
              </View>
            </>
          ) : null}
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t("settingsSectionTelemetry")}>
        <SettingsCard>
          <SettingsSwitch
            label={t("settingsOtelEnabled")}
            hint={t("settingsOtelEnabledHint")}
            value={values.otelEnabled}
            onValueChange={(otelEnabled) => update({ otelEnabled })}
          />
          {values.otelEnabled ? (
            <>
              <SettingsInput
                label={t("settingsOtelEndpoint")}
                hint={t("settingsOtelEndpointHint")}
                initialValue={values.otelEndpoint}
                placeholder="http://127.0.0.1:4318/v1/traces"
                onChangeText={(otelEndpoint) =>
                  update({
                    otelEndpoint,
                    otelHeadersOrigin:
                      values.otelHeadersOrigin ||
                      (values.otelHeaders.trim() ? (otelEndpointOrigin(values.otelEndpoint) ?? "") : ""),
                  })
                }
              />
              <SettingsInput
                key={currentOtelOrigin ?? "no-otel-origin"}
                label={t("settingsOtelHeaders")}
                hint={t("settingsOtelHeadersHint")}
                initialValue={displayedOtelHeaders}
                placeholder="Authorization=Bearer ..."
                secureTextEntry
                onChangeText={(otelHeaders) =>
                  update({
                    otelHeaders,
                    otelHeadersOrigin: otelHeaders.trim() ? (otelEndpointOrigin(values.otelEndpoint) ?? "") : "",
                  })
                }
              />
              <SettingsInput
                label={t("settingsOtelServiceName")}
                hint={t("settingsOtelServiceNameHint")}
                initialValue={values.otelServiceName}
                placeholder="paseo-pulse"
                onChangeText={(otelServiceName) => update({ otelServiceName })}
              />
              <SettingsAction
                label={t("settingsOtelTest")}
                hint={t("settingsOtelTestHint")}
                actionLabel={t("settingsOpencodexTestAction")}
                disabled={!values.otelEndpoint.trim()}
                onPress={() =>
                  void store
                    .rpc(
                      testOtelConnection,
                      { endpoint: values.otelEndpoint.trim(), headers: effectiveOtelHeaders },
                      { skipStateRefresh: true },
                    )
                    .then((res) =>
                      toast.show(`OTLP HTTP ${res.httpStatus} (${res.latencyMs}ms)`, { variant: "success" }),
                    )
                    .catch((error: unknown) => toast.error(describe(error)))
                }
              />
              <SettingsAction
                label={t("settingsOtelExport7d")}
                hint={t("settingsOtelExport7dHint")}
                actionLabel={t("settingsOtelExportAction")}
                disabled={!values.otelEndpoint.trim()}
                onPress={() =>
                  void store
                    .rpc(exportOtelBatch, { preset: "7d" })
                    .then((res) =>
                      toast.show(`Exported ${res.exported} turn(s) to OTLP`, { variant: "success" }),
                    )
                    .catch((error: unknown) => toast.error(describe(error)))
                }
              />
              <View
                style={{
                  paddingHorizontal: 14,
                  paddingVertical: 10,
                  flexDirection: "row",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: 8,
                  flexWrap: "wrap",
                }}
              >
                <Text style={[text.small, { flex: 1, minWidth: 180 }]}>
                  {`${t("settingsOtelLastLabel")}: ${state?.otelStatus?.exportedCount ?? 0} sent / ${state?.otelStatus?.failedCount ?? 0} failed${
                    state?.otelStatus?.lastExportAt ? ` · ${state.otelStatus.lastExportAt}` : ""
                  }${state?.otelStatus?.lastError ? ` (${state.otelStatus.lastError})` : ""}`}
                </Text>
                {state?.otelStatus?.configured ? (
                  <Badge
                    theme={theme}
                    label={state.otelStatus.endpointOrigin ?? "OTLP"}
                    tone={state.otelStatus.lastError ? "danger" : "ok"}
                  />
                ) : null}
              </View>
            </>
          ) : null}
          <View style={{ paddingHorizontal: 14, paddingVertical: 8 }}>
            <Text style={text.small}>{t("settingsPromHint")}</Text>
          </View>
        </SettingsCard>
      </SettingsSection>
    </ScrollView>
  );
}
