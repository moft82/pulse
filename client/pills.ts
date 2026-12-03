import type {
  PluginButton,
  PluginButtonMenuEntry,
  PluginButtonRegistration,
  PluginClientContext,
} from "@getpaseo/plugin/client";
import { formatPercent, peakUsage, shortLabel } from "../shared/format";
import { FAMILY_LABEL, FamilySchema, fallbackFamilies, type AccountView, type Family, type StateView } from "../shared/model";
import { policyOf } from "../shared/policy";
import { forkAgent, redeemReset, setAgentAccount } from "../shared/rpc";
import type { AccountsStore } from "./store";

const PAGE_SIZE = 200;
const MAX_PAGES = 10;
const MAX_DIRECT_PILLS = 4;

interface TrackedAgent {
  id: string;
  workspaceId: string;
  provider: string;
}

interface PillSpec {
  id: string;
  button: PluginButton;
}

/**
 * Adds quick account-switching pills directly above every active agent's chat input (`addComposerPill`):
 * - When a provider has 2–4 usable accounts, shows 1-click direct switch pills for each account
 *   (active account shows a checkmark & opens the full menu; other accounts switch immediately on click).
 * - When there are >4 accounts, collapses cleanly into a single dropdown menu pill.
 * - Loads older agents across up to 10 pages so long-lived chats keep their switcher pills.
 */
export function contributePills(client: PluginClientContext, store: AccountsStore): () => void {
  const agents = new Map<string, TrackedAgent>();
  const pills = new Map<string, { registration: PluginButtonRegistration; key: string }>();
  const lifetime = new AbortController();
  let stopped = false;

  function sync(): void {
    if (stopped) return;
    const state = store.current.state;
    const desired = new Map<string, { agent: TrackedAgent; spec: PillSpec }>();

    if (state) {
      for (const agent of agents.values()) {
        for (const spec of pillsFor(client, store, state, agent)) {
          desired.set(`${agent.id}::${spec.id}`, { agent, spec });
        }
      }
    }

    for (const [compositeKey, pill] of pills) {
      if (!desired.has(compositeKey)) {
        pill.registration.remove();
        pills.delete(compositeKey);
      }
    }

    for (const [compositeKey, { agent, spec }] of desired) {
      const key = JSON.stringify([spec.button.label, spec.button.title, spec.button.icon, menuKey(spec.button)]);
      const existing = pills.get(compositeKey);
      if (existing) {
        if (existing.key !== key) {
          existing.registration.update(spec.button);
          existing.key = key;
        }
        continue;
      }
      try {
        const registration = client.addComposerPill({
          id: spec.id,
          workspaceId: agent.workspaceId,
          agentId: agent.id,
          button: spec.button,
        });
        pills.set(compositeKey, { registration, key });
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

function resolveFamily(state: StateView, provider: string): Family | undefined {
  return (
    state.providers[provider] ??
    (provider === "antigravity" ? "agy" : FamilySchema.safeParse(provider).data)
  );
}

function safeId(prefix: string, raw: string): string {
  const clean = raw.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "");
  return `${prefix}-${clean || "item"}`;
}

function pillsFor(client: PluginClientContext, store: AccountsStore, state: StateView, agent: TrackedAgent): PillSpec[] {
  if (!state.showComposerPill || state.operatingMode === "opencodex") return [];
  const family = resolveFamily(state, agent.provider);
  if (!family) return [];
  const policy = policyOf(family);
  const accounts = state.accounts.filter((account) => account.family === family);
  const usableAccounts = accounts.filter((account) => account.status !== "signed_out" && account.status !== "disabled");
  const route = state.agents.find((entry) => entry.agentId === agent.id);
  const current =
    accounts.find((account) => account.id === route?.accountId) ??
    accounts.find((account) => account.isDefault) ??
    accounts[0];
  if (!current) return [];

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

  if (accounts.length < 2 && !(current.status === "limited" && (offerReset || crossTargets.length > 0))) return [];

  const movable = route?.movable ?? true;
  const choose = (accountId: string | null) => async () => {
    await store.rpc(setAgentAccount, { agentId: agent.id, accountId });
  };

  // Build full menu for the active account pill (or single dropdown when >4 accounts)
  const items: PluginButtonMenuEntry[] = [];
  const wayOut: PluginButtonMenuEntry[] = [];

  if (offerReset && resets) {
    wayOut.push({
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
    });
  }

  for (const target of crossTargets) {
    wayOut.push({
      kind: "item",
      id: safeId("fork", target),
      title: `Fork to ${FAMILY_LABEL[target]} (new agent)`,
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
    items.push(...wayOut, { kind: "separator", id: "sep-wayout" });
  }

  if (policy.supportsMultiAccount) {
    for (const account of accounts) {
      const active = account.id === current.id;
      const unavailable = account.status === "signed_out" || account.status === "disabled";
      const label = !active && !movable ? `Continue on ${menuLabel(account)} (new agent)` : menuLabel(account);
      items.push({
        kind: "item",
        id: safeId("acc", account.id),
        title: label,
        icon: active ? "Check" : account.status === "limited" ? "CircleAlert" : "CircleUserRound",
        disabled: active || unavailable,
        behavior: { kind: "action", onPress: choose(account.id) },
      });
    }
  }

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

  // Direct 1-click switch pills when 2..4 usable accounts exist for a multi-account provider
  if (policy.supportsMultiAccount && usableAccounts.length >= 2 && usableAccounts.length <= MAX_DIRECT_PILLS) {
    const specs: PillSpec[] = [];
    for (const account of usableAccounts) {
      const isCurrent = account.id === current.id;
      const pct = usagePctSuffix(account);
      if (isCurrent) {
        specs.push({
          id: safeId("account", account.id),
          button: {
            title: `${FAMILY_LABEL[family]}: ${account.label} (active) — click for menu`,
            icon: account.status === "limited" ? "CircleAlert" : "Check",
            label: `${shortLabel(account)}${pct}${pending}`,
            behavior: { kind: "menu", items },
          },
        });
      } else {
        specs.push({
          id: safeId("account", account.id),
          button: {
            title: movable
              ? `Switch ${FAMILY_LABEL[family]} to ${account.label}`
              : `Continue on ${account.label} (new agent)`,
            icon: account.status === "limited" ? "CircleAlert" : "CircleUserRound",
            label: `${shortLabel(account)}${pct}`,
            behavior: { kind: "action", onPress: choose(account.id) },
          },
        });
      }
    }
    return specs;
  }

  // Fallback: single compact dropdown pill (>4 accounts or single-account reset/fork)
  return [
    {
      id: "account",
      button: {
        title: `${FAMILY_LABEL[family]}: ${current.label}${current.email && current.email !== current.label ? ` (${current.email})` : ""}`,
        icon: current.status === "limited" ? "CircleAlert" : "CircleUserRound",
        label: `${shortLabel(current)}${pending}`,
        behavior: { kind: "menu", items },
      },
    },
  ];
}

function usagePctSuffix(account: AccountView): string {
  if (account.status === "limited") return " · 100%";
  const peak = account.usage ? peakUsage(account.usage.windows) : null;
  return peak ? ` · ${formatPercent(peak.usedPercent)}` : "";
}

function menuLabel(account: AccountView): string {
  if (account.status === "signed_out") return `${account.label} · signed out`;
  if (account.status === "disabled") return `${account.label} · disabled`;
  if (account.status === "limited") return `${account.label} · limited`;
  const peak = account.usage ? peakUsage(account.usage.windows) : null;
  return peak ? `${account.label} · ${formatPercent(peak.usedPercent)}` : account.label;
}

function menuKey(button: PluginButton): string {
  if (button.behavior.kind !== "menu") return button.behavior.kind;
  return button.behavior.items
    .map((entry) => (entry.kind === "separator" ? "-" : `${entry.id}:${entry.title}:${entry.disabled ? 1 : 0}`))
    .join("|");
}
