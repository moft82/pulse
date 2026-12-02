import type { PluginWorkspaceRowBadgeItemProps } from "@getpaseo/plugin/client";
import { WorkspaceRowBadge } from "@getpaseo/plugin/client/ui";
import { formatDurationMs } from "../shared/format";
import { useStore, type AccountsStore } from "./store";

/** Displays today's deduplicated project usage time right beside each workspace in Paseo's sidebar. */
export function WorkspaceTimeBadge({ workspaceId, store }: PluginWorkspaceRowBadgeItemProps & { store: AccountsStore }) {
  const { state } = useStore(store);
  const ms = state?.workspaceTodayMs?.[workspaceId] ?? 0;
  if (ms < 1_000) return null;
  return <WorkspaceRowBadge icon="Clock" label={formatDurationMs(ms)} tone="muted" />;
}
