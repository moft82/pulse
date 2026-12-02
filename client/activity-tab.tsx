import { useTranslation } from "@getpaseo/plugin/client";
import { Text, View } from "react-native";
import { formatAge } from "../shared/format";
import { FAMILY_LABEL, familyLabel, type StateView } from "../shared/model";
import { SwitchRowSchema } from "../shared/timeline";
import { messages } from "./translations";
import { Badge, Card, TABULAR_NUMS, useText, type Theme } from "./ui";

export function ActivityTab({ theme, state }: { theme: Theme; state: StateView }) {
  const text = useText(theme);
  const { t } = useTranslation(messages);

  if (state.activity.length === 0) {
    return (
      <Card theme={theme}>
        <Text style={text.muted}>{t("noActivityYet")}</Text>
      </Card>
    );
  }

  return (
    <View style={{ gap: 8 }}>
      {state.activity.map((entry, idx) => {
        const parsed = SwitchRowSchema.safeParse(entry.row);
        if (!parsed.success) return null;
        const row = parsed.data;
        const tone =
          row.outcome === "switched" || row.outcome === "continued" || row.outcome === "reset"
            ? "ok"
            : row.reason === "policy_blocked"
              ? "warning"
              : "danger";
        const dest = row.toFamily ? `${familyLabel(row.toFamily)} (${row.to})` : row.to;

        return (
          <Card key={`${entry.agentId}-${idx}`} theme={theme} padding={12}>
            <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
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
          </Card>
        );
      })}
    </View>
  );
}
