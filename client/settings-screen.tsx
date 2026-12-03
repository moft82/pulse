import { useSettings, useTranslation, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import {
  ScrollView,
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { Text, View } from "react-native";
import type { Family } from "../shared/model";
import { preferences } from "../shared/preferences";
import { testAlert, testOpenCodexGateway } from "../shared/rpc";
import { describe, type AccountsStore } from "./store";
import { messages } from "./translations";
import { useText } from "./ui";

const FALLBACK_PRESETS: ReadonlyArray<{ label: string; value: string; order: Family[] }> = [
  { label: "Claude → Codex → Antigravity → Grok", value: "claude,codex,agy,grok", order: ["claude", "codex", "agy", "grok"] },
  { label: "Codex → Claude → Antigravity → Grok", value: "codex,claude,agy,grok", order: ["codex", "claude", "agy", "grok"] },
  { label: "Antigravity → Claude → Codex → Grok", value: "agy,claude,codex,grok", order: ["agy", "claude", "codex", "grok"] },
  { label: "Grok → Claude → Codex → Antigravity", value: "grok,claude,codex,agy", order: ["grok", "claude", "codex", "agy"] },
];

export function PreferencesScreen({
  theme,
  store,
  onOpenAccounts,
}: PluginSurfaceProps & { store: AccountsStore; onOpenAccounts(): void }) {
  const text = useText(theme);
  const toast = useToast();
  const { t } = useTranslation(messages);
  const settings = useSettings(preferences);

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

  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, gap: 16 }}>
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
              <SettingsInput
                label={t("settingsOpencodexUrl")}
                hint={t("settingsOpencodexUrlHint")}
                initialValue={values.opencodexUrl}
                placeholder="http://192.168.0.10:10100"
                onChangeText={(opencodexUrl) => update({ opencodexUrl })}
              />
              <SettingsInput
                label={t("settingsOpencodexApiKey")}
                hint={t("settingsOpencodexApiKeyHint")}
                initialValue={values.opencodexApiKey}
                placeholder="ocx-..."
                onChangeText={(opencodexApiKey) => update({ opencodexApiKey })}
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
                      { url: values.opencodexUrl.trim(), apiKey: values.opencodexApiKey.trim() },
                      { skipStateRefresh: true },
                    )
                    .then((res) =>
                      toast.show(`OpenCodex connected (${res.modelCount} model(s))`, { variant: "success" }),
                    )
                    .catch((error: unknown) => toast.error(describe(error)))
                }
              />
            </>
          ) : null}
        </SettingsCard>
      </SettingsSection>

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
    </ScrollView>
  );
}
