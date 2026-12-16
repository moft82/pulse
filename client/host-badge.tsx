import { useHosts, useTranslation, type PluginHostProps, type PluginHostSummary } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { Text, View } from "react-native";
import { formatHostIdentity } from "../shared/format";
import type { HostInfo } from "../shared/model";
import { messages } from "./translations";
import { Dot, toneColor, useText, type Theme } from "./ui";

const HAS_USE_HOSTS = typeof useHosts === "function";

/** Safely reads configured Paseo hosts while remaining compatible with older hosts. */
export function useSafeHosts(): readonly PluginHostSummary[] {
  return HAS_USE_HOSTS ? useHosts() : [];
}

export interface HostDisplayProps {
  theme: Theme;
  host?: PluginHostProps["host"];
  hostInfo?: HostInfo | null;
  connected?: boolean;
  hasError?: boolean;
}

function useResolvedHostDisplay({ theme, host, hostInfo, connected, hasError }: HostDisplayProps) {
  const { t } = useTranslation(messages);
  const hosts = useSafeHosts();
  const summary = host ? hosts.find((h) => h.serverId === host.id) : undefined;
  const identity = formatHostIdentity({
    hostLabel: host?.label?.trim() || summary?.label?.trim() || null,
    hostInfo,
  });

  const dotTone =
    summary?.status === "online"
      ? "ok"
      : summary?.status === "connecting"
        ? "warning"
        : summary?.status === "offline" || summary?.status === "error"
          ? "danger"
          : hasError
            ? "danger"
            : connected
              ? "ok"
              : "muted";

  const statusText =
    summary?.status === "offline" || summary?.status === "error"
      ? { label: t("hostOfflineBadge"), color: toneColor(theme, "danger") }
      : summary?.status === "connecting"
        ? { label: t("hostConnectingBadge"), color: toneColor(theme, "warning") }
        : null;

  return {
    t,
    identity,
    dotColor: toneColor(theme, dotTone),
    iconName: hostInfo?.platform === "linux" ? "Server" : "Monitor",
    statusText,
  };
}

/** Compact header pill identifying the currently viewed Paseo host machine. */
export function HostIdentityPill(props: HostDisplayProps) {
  const { theme } = props;
  const text = useText(theme);
  const { identity, dotColor, iconName, statusText } = useResolvedHostDisplay(props);

  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 5,
        paddingHorizontal: 9,
        paddingVertical: 3,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
        flexShrink: 1,
        maxWidth: "100%",
      }}
    >
      <Dot color={dotColor} size={6} />
      <Icon name={iconName} size={12} color={theme.colors.accent} />
      <Text style={{ color: theme.colors.foreground, fontSize: 11, fontWeight: "700" }} numberOfLines={1}>
        {identity.primary}
      </Text>
      {identity.meta ? (
        <Text style={[text.small, { flexShrink: 1 }]} numberOfLines={1}>
          {identity.meta}
        </Text>
      ) : null}
      {statusText ? (
        <Text style={{ color: statusText.color, fontSize: 10, fontWeight: "700" }} numberOfLines={1}>
          {statusText.label}
        </Text>
      ) : null}
    </View>
  );
}

/** Horizontal context strip displayed in settings modals/screens to show which host is edited. */
export function HostContextBanner(props: HostDisplayProps) {
  const { theme } = props;
  const text = useText(theme);
  const { t, identity, dotColor, iconName, statusText } = useResolvedHostDisplay(props);

  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        flexWrap: "wrap",
        gap: 8,
        paddingHorizontal: 12,
        paddingVertical: 8,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
      }}
    >
      <Dot color={dotColor} size={7} />
      <Icon name={iconName} size={14} color={theme.colors.accent} />
      <Text style={text.small}>{t("hostTargetLabel")}:</Text>
      <Text style={text.strong} numberOfLines={1}>
        {identity.primary}
      </Text>
      {identity.meta ? (
        <Text style={[text.small, { flexShrink: 1 }]} numberOfLines={1}>
          {identity.meta}
        </Text>
      ) : null}
      {statusText ? (
        <Text style={{ color: statusText.color, fontSize: 11, fontWeight: "700" }} numberOfLines={1}>
          {statusText.label}
        </Text>
      ) : null}
    </View>
  );
}
