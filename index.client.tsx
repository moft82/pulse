import type { PluginClientContext } from "@getpaseo/plugin/client";
import { AccountsSurface } from "./client/accounts-surface";
import { contributeCommands } from "./client/commands";
import { DraftAccountPicker } from "./client/composer-account";
import { contributePills } from "./client/pills";
import { PreferencesScreen } from "./client/settings-screen";
import { AccountsSidebarRow } from "./client/sidebar-row";
import { createStore } from "./client/store";
import { SwitchRowView } from "./client/switch-row";
import { WorkspaceTimeBadge } from "./client/workspace-badge";
import { SWITCH_ROW_KIND, SWITCH_ROW_VERSION, SwitchRowSchema } from "./shared/timeline";

export default function contribute(client: PluginClientContext) {
  const store = createStore(client);
  store.start();

  client.addScreen({
    id: "pulse",
    title: "Paseo Pulse",
    Component: (props) => (
      <AccountsSurface {...props} store={store} onOpenSettings={() => client.openSettings("preferences")} />
    ),
  });

  client.addSidebarHeaderItem({
    id: "pulse",
    title: "Pulse",
    Component: (props) => <AccountsSidebarRow {...props} store={store} />,
  });

  if (typeof client.addWorkspaceRowBadgeItem === "function") {
    client.addWorkspaceRowBadgeItem({
      id: "project-time-today",
      title: "Project time today",
      icon: "Clock",
      Component: (props) => <WorkspaceTimeBadge {...props} store={store} />,
    });
  }

  if (typeof client.addComposerItem === "function") {
    client.addComposerItem({
      id: "draft-account",
      Component: (props) => <DraftAccountPicker {...props} store={store} />,
    });
  }

  client.addSettingsScreen({
    id: "preferences",
    title: "Paseo Pulse preferences",
    icon: "SlidersHorizontal",
    Component: (props) => (
      <PreferencesScreen {...props} store={store} onOpenAccounts={() => client.openScreen({ screenId: "pulse" })} />
    ),
  });

  client.addTimelineRenderer({
    kind: SWITCH_ROW_KIND,
    version: SWITCH_ROW_VERSION,
    schema: SwitchRowSchema,
    Component: (props) => <SwitchRowView {...props} store={store} />,
  });

  client.addCommandCenterItem({
    id: "open-pulse",
    title: "Open Paseo Pulse Overview",
    icon: "Activity",
    context: "global",
    onSelect: () => client.openScreen({ screenId: "pulse", params: { tab: "overview" } }),
  });

  client.addCommandCenterItem({
    id: "open-accounts",
    title: "Open Accounts & Quotas",
    icon: "Users",
    context: "global",
    onSelect: () => client.openScreen({ screenId: "pulse", params: { tab: "accounts" } }),
  });

  client.addCommandCenterItem({
    id: "open-project-time",
    title: "Open Project Time & Model Report",
    icon: "Clock",
    context: "global",
    onSelect: () => client.openScreen({ screenId: "pulse", params: { tab: "time" } }),
  });

  const stopPills = contributePills(client, store);
  const stopCommands = contributeCommands(client, store);

  return () => {
    stopCommands();
    stopPills();
    store.stop();
  };
}
