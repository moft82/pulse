import { useTranslation, type PluginScreenProps } from "@getpaseo/plugin/client";
import { Loading, ScrollView } from "@getpaseo/plugin/client/ui";
import { useEffect, useState } from "react";
import { Text, View } from "react-native";
import { formatDurationMs } from "../shared/format";
import { AccountsTab } from "./accounts-tab";
import { HostIdentityPill } from "./host-badge";
import { OverviewTab } from "./overview-tab";
import { ProjectsTab } from "./projects-tab";
import { QuickSettingsModal } from "./quick-settings-modal";
import { VISIBLE_POLL_MS, useStore, type AccountsStore } from "./store";
import { TimeTab } from "./time-tab";
import { messages } from "./translations";
import { Badge, Button, Card, SegmentedTabs, TABULAR_NUMS, useText } from "./ui";

type TabId = "accounts" | "overview" | "time" | "projects";

const VALID_TABS: readonly TabId[] = ["accounts", "overview", "time", "projects"];

export function AccountsSurface({
  theme,
  host,
  params,
  store,
  onOpenSettings,
}: PluginScreenProps & { store: AccountsStore; onOpenSettings?: () => void }) {
  const text = useText(theme);
  const { t } = useTranslation(messages);
  const { state, error } = useStore(store);
  const initialTab = VALID_TABS.includes(params.tab as TabId) ? (params.tab as TabId) : "accounts";
  const [tab, setTab] = useState<TabId>(initialTab);
  const [syncing, setSyncing] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

  useEffect(() => {
    return store.watch(VISIBLE_POLL_MS);
  }, [store]);

  const isOpenCodex = state?.operatingMode === "opencodex";
  const activeTab: TabId = isOpenCodex
    ? tab === "accounts"
      ? "overview"
      : tab
    : tab === "overview"
      ? "accounts"
      : tab;

  useEffect(() => {
    if (activeTab !== tab) {
      setTab(activeTab);
    }
  }, [activeTab, tab]);

  if (!state && !error) return <Loading />;

  const tabs: ReadonlyArray<{ id: TabId; label: string; icon: string; count?: number }> = isOpenCodex
    ? [
        { id: "overview", label: t("tabOverview"), icon: "LayoutDashboard" },
        { id: "time", label: t("tabTime"), icon: "Clock" },
        { id: "projects", label: t("tabProjects"), icon: "FolderGit2" },
      ]
    : [
        { id: "accounts", label: t("tabAccounts"), icon: "Users", count: state?.accounts.length },
        { id: "time", label: t("tabTime"), icon: "Clock" },
        { id: "projects", label: t("tabProjects"), icon: "FolderGit2" },
      ];

  const syncAll = async () => {
    setSyncing(true);
    try {
      await store.refresh({ refreshUsage: true, fresh: true });
    } finally {
      setSyncing(false);
    }
  };

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.colors.surface0 }}
      contentContainerStyle={{ padding: 16, gap: 16, maxWidth: 960, width: "100%", alignSelf: "center" }}
    >
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
        <View style={{ gap: 2, flexShrink: 1 }}>
          <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
            <Text style={text.title}>{t("appTitle")}</Text>
            <HostIdentityPill
              theme={theme}
              host={host}
              hostInfo={state?.hostInfo}
              connected={Boolean(state)}
              hasError={Boolean(error)}
            />
          </View>
          <Text style={text.small}>{t("appSubtitle")}</Text>
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          {state && isOpenCodex ? <Badge theme={theme} label={t("opencodexBadge")} tone="warning" /> : null}
          {state ? (
            <Badge theme={theme} label={`${t("presetToday")}: ${formatDurationMs(state.todayWallClockMs)}`} tone="accent" />
          ) : null}
          {state && state.activeTurnCount > 0 ? (
            <Badge theme={theme} label={`${state.activeTurnCount} ${t("liveLabel")}`} tone="ok" />
          ) : null}
          {state ? (
            <Button
              theme={theme}
              size="small"
              icon="RefreshCw"
              busy={syncing}
              label={isOpenCodex ? t("refresh") : t("syncAuto")}
              onPress={() => void syncAll()}
            />
          ) : null}
          <Button
            theme={theme}
            size="small"
            icon="SlidersHorizontal"
            label={t("settingsBtn")}
            onPress={() => setSettingsOpen(true)}
          />
        </View>
      </View>

      <SegmentedTabs<TabId> theme={theme} variant="subtle" value={activeTab} options={tabs} onChange={setTab} />

      {error ? (
        <Card theme={theme}>
          <Text style={[text.body, TABULAR_NUMS, { color: theme.colors.statusDanger }]}>{error}</Text>
        </Card>
      ) : null}

      {state ? (
        activeTab === "overview" ? (
          <OverviewTab theme={theme} state={state} store={store} onNavigate={setTab} />
        ) : activeTab === "accounts" ? (
          <AccountsTab theme={theme} state={state} store={store} onNavigate={setTab} />
        ) : activeTab === "time" ? (
          <TimeTab theme={theme} store={store} />
        ) : (
          <ProjectsTab theme={theme} state={state} store={store} />
        )
      ) : null}

      {settingsOpen ? (
        <QuickSettingsModal
          theme={theme}
          host={host}
          state={state}
          store={store}
          onClose={() => setSettingsOpen(false)}
          onOpenAdvanced={onOpenSettings}
        />
      ) : null}
    </ScrollView>
  );
}
