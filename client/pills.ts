import type {
  PluginButton,
  PluginButtonMenuEntry,
  PluginButtonRegistration,
  PluginClientContext,
} from "@getpaseo/plugin/client";
import { formatPercent, peakUsage, shortLabel } from "../shared/format";
import { FAMILY_LABEL, fallbackFamilies, type AccountView, type StateView } from "../shared/model";
import { policyOf } from "../shared/policy";
import { forkAgent, redeemReset, setAgentAccount } from "../shared/rpc";
import type { AccountsStore } from "./store";

const PAGE_SIZE = 200;
const MAX_PAGES = 10;

interface TrackedAgent {
  id: string;
  workspaceId: string;
  provider: string;
}

/**
 * Adds a composer pill to every active agent chat composer for quick in-chat account switching:
 * - Shows current account name (+ "(after this turn)" when a deferred switch is queued)
 * - Lists all accounts of that provider with live usage % (and "Continue on … (new agent)" for Codex)
 * - Offers "Follow default", banked reset redemption, and cross-provider fork when exhausted
 * - Loads older agents across up to 10 pages so long-lived chats keep their switcher pill
 */
export function contributePills(client: PluginClientContext, store: AccountsStore): () => void {
  const agents = new Map<string, TrackedAgent>();
  const pills = new Map<string, { registration: PluginButtonRegistration; key: string }>();
  const lifetime = new AbortController();
  let stopped = false;

  function sync(): void {
    if (stopped) return;
    const state = store.current.state;
    for (const [agentId, pill] of pills) {
      if (!agents.has(agentId)) {
        pill.registration.remove();
        pills.delete(agentId);
      }
    }
    for (const agent of agents.values()) {
      const button = state ? buttonFor(client, store, state, agent) : null;
      const existing = pills.get(agent.id);
      if (!button) {
        existing?.registration.remove();
        pills.delete(agent.id);
        continue;
      }
      const key = JSON.stringify([button.label, button.title, button.icon, menuKey(button)]);
      if (existing) {
        if (existing.key !== key) {
          existing.registration.update(button);
          existing.key = key;
        }
        continue;
      }
      try {
        const registration = client.addComposerPill({
          id: "account",
          workspaceId: agent.workspaceId,
          agentId: agent.id,
          button,
        });
        pills.set(agent.id, { registration, key });
      } catch (error) {
        console.warn("[paseo-pulse] could not add composer pill:", error);
      }
    }
  }

  const unsubscribeStore = store.subscribe(sync);
  const track = (agent: { id: string; workspaceId?: string | null; provider: string }) => {
    if (!agent.workspaceId) return;
    agents.set(agent.id, { id: agent.id, workspaceId: agent.workspaceId, provider: agent.provider });
  };

  const newestFirst = () => [{ key: "updated_at" as const, direction: "desc" as const }];
  let snapshots = 0;

  async function loadOlder(cursor: string | null, generation: number): Promise<void> {
    for (let page = 1; cursor && page < MAX_PAGES; page += 1) {
      const result = await client.paseo.agents.list({
        signal: lifetime.signal,
        sort: newestFirst(),
        page: { limit: PAGE_SIZE, cursor },
      });
      if (stopped || generation !== snapshots) return;
      for (const { agent } of result.entries) track(agent);
      sync();
      cursor = result.pageInfo.hasMore ? (result.pageInfo.nextCursor ?? null) : null;
    }
  }

  void client.paseo.agents
    .list({ subscribe: {}, signal: lifetime.signal, sort: newestFirst(), page: { limit: PAGE_SIZE } })
    .then(({ subscription }) => {
      subscription.subscribe({
        snapshot: ({ entries, pageInfo }) => {
          const generation = ++snapshots;
          agents.clear();
          for (const { agent } of entries) track(agent);
          sync();
          const next = pageInfo.hasMore ? (pageInfo.nextCursor ?? null) : null;
          void loadOlder(next, generation).catch((error: unknown) => {
            if (!stopped) console.warn("[paseo-pulse] could not load older agents for pills:", error);
          });
        },
        update: (message) => {
          if (message.type !== "agent_update") return;
          const update = message.payload;
          if (update.kind === "remove") agents.delete(update.agentId);
          else {
            const known = agents.has(update.agent.id);
            track(update.agent);
            if (!known) void store.refresh();
          }
          sync();
        },
      });
    })
    .catch((error: unknown) => {
      if (!stopped) console.error("[paseo-pulse] agent observation failed:", error);
    });

  return () => {
    stopped = true;
    lifetime.abort();
    unsubscribeStore();
    for (const pill of pills.values()) pill.registration.remove();
    pills.clear();
  };
}

function buttonFor(client: PluginClientContext, store: AccountsStore, state: StateView, agent: TrackedAgent): PluginButton | null {
  if (!state.showComposerPill || state.operatingMode === "opencodex") return null;
  const family = state.providers[agent.provider];
  if (!family) return null;
  const policy = policyOf(family);
  const accounts = state.accounts.filter((account) => account.family === family);
  const route = state.agents.find((entry) => entry.agentId === agent.id);
  const current =
    accounts.find((account) => account.id === route?.accountId) ??
    accounts.find((account) => account.isDefault) ??
    accounts[0];
  if (!current) return null;

  const resets = current.usage?.resets ?? null;
  const offerReset = resets !== null && (current.status === "limited" || resets.usableNow);

  const allOut =
    current.status === "limited" &&
    accounts.every((account) => account.status === "limited" || account.status === "signed_out" || account.status === "disabled");
  const crossTargets =
    allOut || (!policy.supportsSameFamilyFailover && current.status === "limited")
      ? fallbackFamilies(family, state.fallbackOrder).filter((cand) =>
          state.accounts.some((a) => a.family === cand && a.status === "ready"),
        )
      : [];

  if (accounts.length < 2 && !(current.status === "limited" && (offerReset || crossTargets.length > 0))) return null;

  const movable = route?.movable ?? true;
  const choose = (accountId: string | null) => async () => {
    await store.rpc(setAgentAccount, { agentId: agent.id, accountId });
  };

  const items: PluginButtonMenuEntry[] = [];
  const wayOut: PluginButtonMenuEntry[] = [];

  if (offerReset && resets) {
    const resetEntry: PluginButtonMenuEntry = {
      kind: "item",
      id: "use-reset",
      title: `Use banked reset on ${current.label} (${resets.available} left)`,
      icon: "TimerReset",
      disabled: !resets.usableNow,
      behavior: {
        kind: "action",
        onPress: async () => {
          await store.rpc(redeemReset, { accountId: current.id, agentId: agent.id });
        },
      },
    };
    if (current.status === "limited") wayOut.push(resetEntry);
    else items.push(resetEntry);
  }

  for (const target of crossTargets) {
    wayOut.push({
      kind: "item",
      id: `fork-${target}`,
      title: `Continue on ${FAMILY_LABEL[target]} (new agent)`,
      icon: "GitFork",
      behavior: {
        kind: "action",
        onPress: async () => {
          await store.rpc(forkAgent, { agentId: agent.id, to: target });
        },
      },
    });
  }

  if (wayOut.length > 0) {
    items.push(...wayOut, { kind: "separator", id: "way-out-divider" });
  }

  if (policy.supportsMultiAccount) {
    for (const [index, account] of accounts.entries()) {
      items.push({
        kind: "item",
        id: `account-${index}`,
        title: account.id === current.id || movable ? menuTitle(account) : `Continue on ${account.label} (new agent)`,
        icon: account.id === current.id ? "CircleCheck" : movable ? "Circle" : "CopyPlus",
        disabled: account.status === "signed_out" || account.status === "disabled" || account.id === current.id,
        behavior: { kind: "action", onPress: choose(account.id) },
      });
    }
  }

  items.push({ kind: "separator", id: "manage-divider" });
  if (policy.supportsMultiAccount && route?.pinned && movable) {
    const fallback = accounts.find((account) => account.isDefault);
    items.push({
      kind: "item",
      id: "auto-route",
      title: fallback ? `Auto route (${fallback.label})` : "Auto route",
      icon: "Undo2",
      behavior: { kind: "action", onPress: choose(null) },
    });
  }

  items.push({
    kind: "item",
    id: "manage",
    title: "Open Paseo Pulse…",
    icon: "Activity",
    behavior: {
      kind: "action",
      onPress() {
        client.openScreen({ screenId: "pulse" });
      },
    },
  });

  const pending = route?.pendingAccountId ? " (queued)" : "";
  return {
    title: `${FAMILY_LABEL[family]}: ${current.label}${current.email && current.email !== current.label ? ` (${current.email})` : ""}`,
    icon: current.status === "limited" ? "CircleAlert" : "CircleUserRound",
    label: `${shortLabel(current)}${pending}`,
    behavior: { kind: "menu", items },
  };
}

function menuTitle(account: AccountView): string {
  if (account.status === "signed_out") return `${account.label} — signed out`;
  if (account.status === "disabled") return `${account.label} — disabled`;
  if (account.status === "limited") return `${account.label} — limit reached`;
  const peak = account.usage ? peakUsage(account.usage.windows) : null;
  return peak ? `${account.label} — ${formatPercent(peak.usedPercent)} used` : account.label;
}

function menuKey(button: PluginButton): string {
  return button.behavior.kind === "menu"
    ? button.behavior.items
        .map((item) => (item.kind === "item" ? `${item.id}:${item.title}:${String(item.icon)}:${item.disabled}` : item.id))
        .join("|")
    : "";
}
