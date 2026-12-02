import { useTranslation } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Text, View } from "react-native";
import { folderName } from "../shared/format";
import { FAMILY_LABEL, fallbackFamilies, type AgentRoute, type StateView } from "../shared/model";
import { policyOf } from "../shared/policy";
import { forkAgent, setAgentAccount } from "../shared/rpc";
import { describe, type AccountsStore } from "./store";
import { messages } from "./translations";
import { Badge, Button, Card, useText, type Theme } from "./ui";

export function AgentsTab({ theme, state, store }: { theme: Theme; state: StateView; store: AccountsStore }) {
  const text = useText(theme);
  const toast = useToast();
  const { t } = useTranslation(messages);
  const [busyAgentId, setBusyAgentId] = useState<string | null>(null);

  if (state.agents.length === 0) {
    return (
      <Card theme={theme}>
        <Text style={text.muted}>{t("noActiveAgents")}</Text>
      </Card>
    );
  }

  const move = async (agent: AgentRoute, accountId: string | null) => {
    setBusyAgentId(agent.agentId);
    try {
      const res = await store.rpc(setAgentAccount, { agentId: agent.agentId, accountId });
      if (res.continuedIn) toast.show(`Continued in "${res.continuedIn.title}"`, { variant: "success" });
      else if (res.deferred.length > 0) toast.show("Will switch once the active turn finishes", { variant: "info" });
      else if (res.failed.length > 0) toast.error(res.failed[0]!.error);
      else toast.show("Updated agent account", { variant: "success" });
    } catch (error) {
      toast.error(describe(error));
    } finally {
      setBusyAgentId(null);
    }
  };

  const fork = async (agent: AgentRoute, targetFamily: string) => {
    setBusyAgentId(agent.agentId);
    try {
      const created = await store.rpc(forkAgent, { agentId: agent.agentId, to: targetFamily });
      toast.show(`Forked to "${created.title}"`, { variant: "success" });
    } catch (error) {
      toast.error(describe(error));
    } finally {
      setBusyAgentId(null);
    }
  };

  return (
    <View style={{ gap: 10 }}>
      {state.agents.map((agent) => {
        const policy = policyOf(agent.family);
        const isBusy = busyAgentId === agent.agentId;
        const candidates = state.accounts.filter(
          (a) => a.family === agent.family && a.status !== "signed_out" && a.status !== "disabled" && a.id !== agent.accountId,
        );
        const crossTargets = fallbackFamilies(agent.family, state.fallbackOrder).filter((fam) =>
          state.accounts.some((a) => a.family === fam && a.status === "ready"),
        );

        return (
          <Card key={agent.agentId} theme={theme} padding={12}>
            <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <View style={{ flex: 1, minWidth: 160, gap: 2 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                  <Text style={text.strong} numberOfLines={1}>
                    {agent.title}
                  </Text>
                  <Badge theme={theme} label={FAMILY_LABEL[agent.family]} tone="accent" />
                  <Badge theme={theme} label={agent.status} tone={agent.status === "running" ? "ok" : "muted"} />
                  {agent.cwd ? <Text style={text.small}>{folderName(agent.cwd)}</Text> : null}
                </View>
                <Text style={text.small} numberOfLines={1}>
                  {t("accountLabelPrefix")}: {agent.accountLabel ?? t("defaultBadge")} ({agent.source})
                  {agent.pendingAccountLabel ? ` → ${agent.pendingAccountLabel} (${t("afterTurnSuffix")})` : ""}
                </Text>
              </View>

              <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
                {policy.supportsMultiAccount
                  ? candidates.map((acc) => (
                      <Button
                        key={acc.id}
                        theme={theme}
                        size="small"
                        busy={isBusy}
                        label={`${t("switchTo")} → ${acc.label}`}
                        onPress={() => void move(agent, acc.id)}
                      />
                    ))
                  : null}
                {policy.supportsMultiAccount && agent.pinned ? (
                  <Button theme={theme} size="small" busy={isBusy} label={t("followDefault")} onPress={() => void move(agent, null)} />
                ) : null}
                {crossTargets[0] ? (
                  <Button
                    theme={theme}
                    size="small"
                    icon="GitFork"
                    busy={isBusy}
                    label={`${t("forkTo")} → ${FAMILY_LABEL[crossTargets[0]]}`}
                    onPress={() => void fork(agent, crossTargets[0]!)}
                  />
                ) : null}
              </View>
            </View>
          </Card>
        );
      })}
    </View>
  );
}
