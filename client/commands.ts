import type { PluginClientContext } from "@getpaseo/plugin/client";
import { FAMILY_LABEL, type AccountView, type StateView } from "../shared/model";
import { policyOf } from "../shared/policy";
import { forkAgent, setAgentAccount, setDefaultAccount } from "../shared/rpc";
import type { AccountsStore } from "./store";

/**
 * Registers chat slash commands and dynamic Command Center default-account entries:
 * - `/account [name | default]`: switch the active agent's account, restore default, or open Accounts.
 * - `/time`: open the per-project Time & Usage dashboard.
 * - `/fork [provider]`: fork the active agent onto another provider (claude, codex, agy, grok).
 * - Dynamic Command Center entries: "Make {label} the default {provider} account".
 */
export function contributeCommands(client: PluginClientContext, store: AccountsStore): () => void {
  const cleanups: Array<() => void> = [];

  cleanups.push(
    client.addSlashCommand({
      name: "account",
      description: "Switch the account this agent uses (or 'default' to follow default)",
      argumentHint: "[name | default]",
      context: "agent",
      async onSubmit({ agent, args }) {
        const state = await currentState(store);
        const family = state.providers[agent.provider];
        if (!family) throw new Error(`${agent.provider} is not managed by Accounts Pro.`);

        const query = args.trim();
        if (!query) {
          client.openScreen({ screenId: "accounts", params: { tab: "accounts" } });
          return;
        }
        if (!policyOf(family).supportsMultiAccount) {
          throw new Error(policyOf(family).policyNote ?? `${FAMILY_LABEL[family]} supports only a single login.`);
        }
        if (/^default$/i.test(query)) {
          await store.rpc(setAgentAccount, { agentId: agent.id, accountId: null });
          return;
        }

        const accounts = state.accounts.filter((account) => account.family === family);
        const match = findAccountByQuery(accounts, query);
        if (!match) {
          const names = accounts.map((account) => account.label).join(", ");
          throw new Error(`No ${FAMILY_LABEL[family]} account matches "${query}". Available: ${names || "none"}.`);
        }
        if (match.status === "signed_out") throw new Error(`${match.label} is signed out. Sign in from Accounts first.`);
        if (match.status === "disabled") throw new Error(`${match.label} is disabled. Enable it from Accounts first.`);
        await store.rpc(setAgentAccount, { agentId: agent.id, accountId: match.id });
      },
    }),
  );

  cleanups.push(
    client.addSlashCommand({
      name: "time",
      description: "Open per-project usage time report (CSV/JSON export)",
      argumentHint: "",
      context: "workspace",
      onSubmit() {
        client.openScreen({ screenId: "accounts", params: { tab: "time" } });
      },
    }),
  );

  cleanups.push(
    client.addSlashCommand({
      name: "fork",
      description: "Continue this agent on another provider (claude, codex, agy, grok)",
      argumentHint: "[provider]",
      context: "agent",
      async onSubmit({ agent, args }) {
        const target = args.trim().toLowerCase() || undefined;
        await store.rpc(forkAgent, { agentId: agent.id, ...(target ? { to: target } : {}) });
      },
    }),
  );

  // Dynamic Command Center items: one "Make {label} the default {provider} account" per eligible account.
  let dynamic: Array<() => void> = [];
  let signature = "";
  const syncDynamic = () => {
    const state = store.current.state;
    const next = state ? JSON.stringify(state.accounts.map((a) => [a.id, a.label, a.isDefault, a.status, a.family])) : "";
    if (next === signature) return;
    signature = next;
    for (const stop of dynamic) stop();
    dynamic = [];
    if (!state) return;

    state.accounts.forEach((account, index) => {
      if (!policyOf(account.family).supportsMultiAccount) return;
      if (account.isDefault || account.status === "signed_out" || account.status === "disabled") return;
      dynamic.push(
        client.addCommandCenterItem({
          id: `default-${index}`,
          title: `Make ${account.label} the default ${FAMILY_LABEL[account.family]} account`,
          icon: "Star",
          keywords: ["account", "default", "switch", account.label, account.email ?? "", account.family],
          context: "global",
          async onSelect() {
            await store.rpc(setDefaultAccount, { accountId: account.id });
          },
        }),
      );
    });
  };
  const unsubscribe = store.subscribe(syncDynamic);
  syncDynamic();

  return () => {
    unsubscribe();
    for (const stop of dynamic) stop();
    for (const stop of cleanups) stop();
  };
}

async function currentState(store: AccountsStore): Promise<StateView> {
  if (!store.current.state) await store.refresh();
  const state = store.current.state;
  if (!state) throw new Error(store.current.error ?? "Accounts are not available yet.");
  return state;
}

export function findAccountByQuery(accounts: readonly AccountView[], query: string): AccountView | undefined {
  const needle = query.trim().toLowerCase();
  if (!needle) return undefined;
  const exact = accounts.find(
    (account) => account.label.toLowerCase() === needle || account.email?.toLowerCase() === needle || account.id.toLowerCase() === needle,
  );
  if (exact) return exact;
  const prefix = accounts.filter(
    (account) => account.label.toLowerCase().startsWith(needle) || account.email?.toLowerCase().startsWith(needle),
  );
  if (prefix.length === 1) return prefix[0];
  const partial = accounts.filter(
    (account) => account.label.toLowerCase().includes(needle) || account.email?.toLowerCase().includes(needle),
  );
  return partial.length === 1 ? partial[0] : undefined;
}
