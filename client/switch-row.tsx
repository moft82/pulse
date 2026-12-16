import { useTranslation, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Text, View } from "react-native";
import { formatResetIn } from "../shared/format";
import { FAMILY_LABEL, fallbackFamilies, familyLabel } from "../shared/model";
import { resolveProviderIconId } from "../shared/provider-icons";
import { forkAgent } from "../shared/rpc";
import type { SwitchRow } from "../shared/timeline";
import { ProviderIcon } from "./provider-icon";
import { describe, useStore, type AccountsStore } from "./store";
import { messages } from "./translations";
import { Badge, Button, Card, useText } from "./ui";

export function SwitchRowView({ theme, agentId, item, store }: PluginTimelineItemProps<SwitchRow> & { store: AccountsStore }) {
  const data = item.data;
  const text = useText(theme);
  const toast = useToast();
  const { t } = useTranslation(messages);
  const { state } = useStore(store);
  const [forking, setForking] = useState<string | null>(null);

  const reset = formatResetIn(data.resetsAt);
  const tone =
    data.outcome === "switched" || data.outcome === "continued" || data.outcome === "reset"
      ? "ok"
      : data.reason === "policy_blocked"
        ? "warning"
        : "danger";
  const dest = data.toFamily ? `${familyLabel(data.toFamily)} (${data.to})` : data.to;

  const canOfferFork = data.outcome === "stayed" && (data.reason === "policy_blocked" || data.reason === "exhausted" || data.reason === "limit");
  const forkTargets = canOfferFork
    ? fallbackFamilies(data.family, state?.fallbackOrder)
        .filter((cand) => state?.accounts.some((a) => a.family === cand && a.status === "ready"))
        .slice(0, 2)
    : [];

  const runFork = async (target: string) => {
    setForking(target);
    try {
      const created = await store.rpc(forkAgent, { agentId, to: target });
      toast.show(`Forked to "${created.title}"`, { variant: "success" });
    } catch (error) {
      toast.error(describe(error));
    } finally {
      setForking(null);
    }
  };

  return (
    <Card theme={theme} padding={10}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
        {resolveProviderIconId(data.family) ? (
          <ProviderIcon id={resolveProviderIconId(data.family)!} size={14} theme={theme} />
        ) : null}
        <Badge theme={theme} label={FAMILY_LABEL[data.family]} tone="accent" />
        <Badge theme={theme} label={data.reason === "policy_blocked" ? "Policy limit" : data.outcome} tone={tone} />
        <Text style={text.strong}>
          {data.from && data.from !== data.to ? `${data.from} → ${dest}` : dest}
        </Text>
        {reset ? <Text style={text.small}>· resets {reset}</Text> : null}
      </View>
      {data.detail ? <Text style={text.small}>{data.detail}</Text> : null}
      {data.continuedIn ? <Text style={text.small}>Continued in "{data.continuedIn.title}"</Text> : null}
      {forkTargets.length > 0 ? (
        <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap", paddingTop: 2 }}>
          {forkTargets.map((target) => (
            <Button
              key={target}
              theme={theme}
              size="small"
              tone="primary"
              icon="GitFork"
              disabled={forking !== null}
              label={forking === target ? "Forking…" : `${t("forkTo")} ${FAMILY_LABEL[target]}`}
              onPress={() => void runFork(target)}
            />
          ))}
        </View>
      ) : null}
    </Card>
  );
}
