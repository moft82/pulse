import type { PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { View } from "react-native";
import { formatDurationMs } from "../shared/format";
import { useStore, visibleFamilies, type AccountsStore } from "./store";
import { Badge } from "./ui";

export function AccountsSidebarRow({ theme, currentScreen, openScreen, store }: PluginSidebarItemProps & { store: AccountsStore }) {
  const { state } = useStore(store);
  const families = visibleFamilies(state);
  const signedOut = state?.accounts.filter((account) => account.status === "signed_out" && families.includes(account.family)).length ?? 0;
  const todayMs = state?.todayWallClockMs ?? 0;

  return (
    <SidebarRow
      icon="Activity"
      active={currentScreen?.screenId === "pulse"}
      onPress={() => openScreen({ screenId: "pulse" })}
      trailing={
        <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
          {todayMs > 0 ? <Badge theme={theme} label={formatDurationMs(todayMs)} tone="muted" /> : null}
          {signedOut > 0 ? <Badge theme={theme} label={String(signedOut)} tone="warning" /> : null}
        </View>
      }
    />
  );
}
