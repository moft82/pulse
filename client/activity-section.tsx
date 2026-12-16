import { useTranslation } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { formatAge } from "../shared/format";
import { FAMILY_LABEL, familyLabel, type StateView } from "../shared/model";
import { resolveProviderIconId } from "../shared/provider-icons";
import { SwitchRowSchema } from "../shared/timeline";
import { ProviderIcon } from "./provider-icon";
import { messages } from "./translations";
import { Badge, Card, TABULAR_NUMS, useText, type Theme } from "./ui";

export function RecentActivitySection({ theme, state }: { theme: Theme; state: StateView }) {
  const text = useText(theme);
  const { t } = useTranslation(messages);
  const [expanded, setExpanded] = useState(false);

  if (state.activity.length === 0) return null;

  const items = state.activity.flatMap((entry) => {
    const parsed = SwitchRowSchema.safeParse(entry.row);
    return parsed.success ? [{ entry, row: parsed.data }] : [];
  });
  if (items.length === 0) return null;

  const latestAge = formatAge(items[0]!.row.at);

  return (
    <Card theme={theme} padding={12}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        onPress={() => setExpanded((cur) => !cur)}
        style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Icon name={expanded ? "ChevronDown" : "ChevronRight"} size={15} color={theme.colors.foregroundMuted} />
          <Text style={text.heading}>{t("tabActivity")}</Text>
          <Badge theme={theme} label={String(items.length)} tone="muted" />
        </View>
        <Text style={[text.small, TABULAR_NUMS]}>{latestAge}</Text>
      </Pressable>

      {expanded ? (
        <View style={{ gap: 8, paddingTop: 6 }}>
          {items.map(({ entry, row }, idx) => {
            const tone =
              row.outcome === "switched" || row.outcome === "continued" || row.outcome === "reset"
                ? "ok"
                : row.reason === "policy_blocked"
                  ? "warning"
                  : "danger";
            const dest = row.toFamily ? `${familyLabel(row.toFamily)} (${row.to})` : row.to;

            return (
              <View
                key={`${entry.agentId}-${idx}`}
                style={{
                  gap: 4,
                  paddingTop: 8,
                  borderTopWidth: 1,
                  borderTopColor: theme.colors.border,
                }}
              >
                <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                    {resolveProviderIconId(row.family) ? (
                      <ProviderIcon id={resolveProviderIconId(row.family)!} size={14} theme={theme} />
                    ) : null}
                    <Badge theme={theme} label={FAMILY_LABEL[row.family]} tone="accent" />
                    <Badge theme={theme} label={row.reason === "policy_blocked" ? "policy" : row.outcome} tone={tone} />
                    <Text style={text.strong}>{entry.agentTitle ?? entry.agentId}</Text>
                  </View>
                  <Text style={[text.small, TABULAR_NUMS]}>{formatAge(row.at)}</Text>
                </View>
                <Text style={text.body}>
                  {row.from && row.from !== row.to ? `${row.from} → ${dest}` : dest}
                  {row.continuedIn ? ` · ${t("continuedInPrefix")} "${row.continuedIn.title}"` : ""}
                </Text>
                {row.detail ? <Text style={text.small}>{row.detail}</Text> : null}
              </View>
            );
          })}
        </View>
      ) : null}
    </Card>
  );
}
