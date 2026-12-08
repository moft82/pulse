import { useTranslation, type PluginWorkspaceRowBadgeItemProps } from "@getpaseo/plugin/client";
import { WorkspaceRowBadge } from "@getpaseo/plugin/client/ui";
import { formatDurationMs } from "../shared/format";
import { useStore, type AccountsStore } from "./store";
import { messages } from "./translations";

/** Displays today's deduplicated project usage time (or paused indicator) beside each workspace in Paseo's sidebar. */
export function WorkspaceTimeBadge({ workspaceId, store }: PluginWorkspaceRowBadgeItemProps & { store: AccountsStore }) {
  const { state } = useStore(store);
  const { t } = useTranslation(messages);
  const ws = state?.workspaces?.find((w) => w.workspaceId === workspaceId);
  if (ws && !ws.collectUsage) {
    return <WorkspaceRowBadge icon="EyeOff" label={t("collectionOffShort")} tone="muted" />;
  }
  const ms = state?.workspaceTodayMs?.[workspaceId] ?? ws?.todayMs ?? 0;
  if (ms < 1_000) return null;
  return <WorkspaceRowBadge icon="Clock" label={formatDurationMs(ms)} tone="muted" />;
}
