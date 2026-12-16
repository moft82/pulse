import { useSettings, useTranslation, type PluginHostProps } from "@getpaseo/plugin/client";
import { Modal, SettingsCard, SettingsSwitch, useToast } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Text, View } from "react-native";
import {
  resolveBoundOpenCodexApiKey,
  resolveOpenCodexConnectionMode,
  type OpenCodexConnectionMode,
  type OperatingMode,
  type StateView,
} from "../shared/model";
import { preferences } from "../shared/preferences";
import { setActiveOpenCodexProfile, testOpenCodexGateway } from "../shared/rpc";
import { HostContextBanner } from "./host-badge";
import { describe, type AccountsStore } from "./store";
import { messages } from "./translations";
import { Badge, Button, Card, ModalFooter, SegmentedTabs, useText, type Theme } from "./ui";

const SWITCH_THRESHOLD_VALUES = ["100", "95", "92", "85", "80"] as const;

export function QuickSettingsModal({
  theme,
  host,
  state,
  store,
  onClose,
  onOpenAdvanced,
}: {
  theme: Theme;
  host?: PluginHostProps["host"];
  state: StateView | null;
  store: AccountsStore;
  onClose(): void;
  onOpenAdvanced?: () => void;
}) {
  const text = useText(theme);
  const toast = useToast();
  const { t } = useTranslation(messages);
  const settings = useSettings(preferences);
  const [testingGw, setTestingGw] = useState(false);

  const renderContent = () => {
    if (settings.status !== "ready") {
      return (
        <Text style={text.muted}>
          {settings.status === "error" ? `${t("settingsLoadError")}: ${settings.error}` : t("settingsLoading")}
        </Text>
      );
    }

    const values = settings.values;
    const revision = settings.revision;
    const update = (patch: Partial<typeof values>) => {
      void settings
        .save({ ...values, ...patch }, revision)
        .then(() => store.refresh({ fresh: true }))
        .catch((error: unknown) => toast.error(describe(error)));
    };

    const thresholdOptions = SWITCH_THRESHOLD_VALUES.map((v) => ({
      id: v,
      label: v === "92" ? "92%*" : `${v}%`,
    }));

    const profiles = state?.opencodexProfiles ?? [];
    const activeProfile = profiles.find((p) => p.id === state?.activeOpencodexProfileId) ?? null;
    const effectiveUrl = activeProfile?.url ?? values.opencodexUrl.trim();
    const connectionMode = resolveOpenCodexConnectionMode(
      values.opencodexConnection,
      Boolean(values.opencodexUrl.trim() || state?.activeOpencodexProfileId),
    );
    const localStatus = state?.opencodexStatus?.source === "local-cli" ? state.opencodexStatus : null;

    const effectivePrefsApiKey = resolveBoundOpenCodexApiKey({
      targetUrl: values.opencodexUrl,
      key: values.opencodexApiKey,
      keyOrigin: values.opencodexApiKeyOrigin,
      fallbackUrl: values.opencodexUrl,
    });

    const runGatewayTest = () => {
      if (!effectiveUrl) return;
      setTestingGw(true);
      void store
        .rpc(
          testOpenCodexGateway,
          activeProfile
            ? { url: activeProfile.url, profileId: activeProfile.id }
            : { url: values.opencodexUrl.trim(), apiKey: effectivePrefsApiKey },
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
        .finally(() => setTestingGw(false));
    };

    return (
      <View style={{ gap: 14 }}>
        <View style={{ gap: 6 }}>
          <Text style={text.heading}>{t("settingsOperatingMode")}</Text>
          <SegmentedTabs<OperatingMode>
            theme={theme}
            value={values.operatingMode}
            options={[
              { id: "direct", label: t("quickModeDirect") },
              { id: "opencodex", label: t("quickModeOpencodex") },
            ]}
            onChange={(operatingMode) => update({ operatingMode })}
          />
          <Text style={text.small}>{t("settingsOperatingModeHint")}</Text>
        </View>

        {values.operatingMode === "direct" ? (
          <>
            <SettingsCard>
              <SettingsSwitch
                label={t("settingsAutoSwitch")}
                value={values.autoSwitch}
                onValueChange={(autoSwitch) => update({ autoSwitch })}
              />
              <SettingsSwitch
                label={t("settingsAutoContinue")}
                value={values.autoContinue}
                onValueChange={(autoContinue) => update({ autoContinue })}
              />
              <SettingsSwitch
                label={t("settingsForkOther")}
                value={values.forkOtherProvider}
                onValueChange={(forkOtherProvider) => update({ forkOtherProvider })}
              />
              <SettingsSwitch
                label={t("settingsShowPill")}
                value={values.showComposerPill}
                onValueChange={(showComposerPill) => update({ showComposerPill })}
              />
              <SettingsSwitch
                label={t("settingsNativeNotif")}
                value={values.nativeNotifications}
                onValueChange={(nativeNotifications) => update({ nativeNotifications })}
              />
            </SettingsCard>

            <View style={{ gap: 6 }}>
              <Text style={text.strong}>{t("settingsSwitchAt")}</Text>
              <SegmentedTabs<string>
                theme={theme}
                variant="subtle"
                value={String(values.switchAt)}
                options={thresholdOptions}
                onChange={(val) => update({ switchAt: Number(val) })}
              />
            </View>
          </>
        ) : (
          <View style={{ gap: 10 }}>
            <View style={{ gap: 6 }}>
              <Text style={text.strong}>{t("settingsOpencodexConnection")}</Text>
              <SegmentedTabs<OpenCodexConnectionMode>
                theme={theme}
                variant="subtle"
                value={connectionMode}
                options={[
                  { id: "local", label: t("quickOpencodexConnLocal") },
                  { id: "gateway", label: t("quickOpencodexConnGateway") },
                ]}
                onChange={(opencodexConnection) => update({ opencodexConnection })}
              />
            </View>

            <Card theme={theme} padding={12}>
              {connectionMode === "local" ? (
                <View style={{ gap: 6 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                    <Text style={text.strong}>{t("quickOpencodexConnLocal")}</Text>
                    {localStatus ? (
                      <Badge
                        theme={theme}
                        label={
                          !localStatus.available
                            ? t("cliNotFound")
                            : localStatus.proxyRunning
                              ? t("opencodexProxyRunning")
                              : t("opencodexProxyStopped")
                        }
                        tone={!localStatus.available ? "danger" : localStatus.proxyRunning ? "ok" : "warning"}
                      />
                    ) : null}
                  </View>
                  <Text style={text.small}>{t("quickOpencodexLocalOnly")}</Text>
                </View>
              ) : (
                <>
                  {effectiveUrl ? (
                    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                      <View style={{ flex: 1, minWidth: 160, gap: 2 }}>
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                          <Text style={text.strong}>
                            {activeProfile ? activeProfile.name : t("settingsOpencodexUrl")}
                          </Text>
                          <Badge theme={theme} label={t("opencodexActiveBadge")} tone="ok" />
                        </View>
                        <Text style={text.small} numberOfLines={1}>
                          {effectiveUrl}
                        </Text>
                      </View>
                      <Button
                        theme={theme}
                        size="small"
                        busy={testingGw}
                        label={t("settingsOpencodexTestAction")}
                        onPress={runGatewayTest}
                      />
                    </View>
                  ) : (
                    <Text style={text.muted}>{t("quickOpencodexGatewayNotSet")}</Text>
                  )}

                  {profiles.length > 0 ? (
                    <View style={{ gap: 6, marginTop: 4 }}>
                      <Text style={text.small}>{t("opencodexProfilesTitle")}</Text>
                      {profiles.map((prof) => {
                        const isActive = prof.id === state?.activeOpencodexProfileId;
                        return (
                          <View
                            key={prof.id}
                            style={{
                              flexDirection: "row",
                              alignItems: "center",
                              justifyContent: "space-between",
                              gap: 8,
                              flexWrap: "wrap",
                              paddingVertical: 4,
                            }}
                          >
                            <View style={{ flex: 1, minWidth: 140 }}>
                              <Text style={text.body} numberOfLines={1}>
                                {prof.name} · {prof.url}
                              </Text>
                            </View>
                            {isActive ? (
                              <Badge theme={theme} label={t("opencodexActiveBadge")} tone="ok" />
                            ) : (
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
                            )}
                          </View>
                        );
                      })}
                    </View>
                  ) : null}
                </>
              )}
            </Card>

            <SettingsCard>
              <SettingsSwitch
                label={t("settingsNativeNotif")}
                value={values.nativeNotifications}
                onValueChange={(nativeNotifications) => update({ nativeNotifications })}
              />
            </SettingsCard>
          </View>
        )}
      </View>
    );
  };

  return (
    <Modal title={t("quickSettingsTitle")} open onOpenChange={(open) => !open && onClose()}>
      <Modal.Content>
        <View style={{ gap: 14 }}>
          <HostContextBanner theme={theme} host={host} hostInfo={state?.hostInfo} connected={Boolean(state)} />
          {renderContent()}
          <ModalFooter>
            {onOpenAdvanced ? (
              <Button
                theme={theme}
                icon="SlidersHorizontal"
                label={t("quickOpenAdvanced")}
                onPress={() => {
                  onClose();
                  onOpenAdvanced();
                }}
              />
            ) : null}
            <Button theme={theme} tone="primary" label={t("quickClose")} onPress={onClose} />
          </ModalFooter>
        </View>
      </Modal.Content>
    </Modal>
  );
}
