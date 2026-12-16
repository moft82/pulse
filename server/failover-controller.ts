import { randomUUID } from "node:crypto";
import type {
  PluginHandlerContext,
  PluginHookAgent,
  PluginNotificationOpenTarget,
} from "@getpaseo/plugin/server";
import {
  FAMILY_LABEL,
  FamilySchema,
  fallbackFamilies,
  familyLabel,
  type Family,
  type Usage,
} from "../shared/model";
import { policyOf } from "../shared/policy";
import type { Preferences } from "../shared/preferences";
import { SWITCH_ROW_KIND, SWITCH_ROW_VERSION, type SwitchRow } from "../shared/timeline";
import type { ActivityLog } from "./activity";
import type { AgentTimelineItem, FamilyAdapter } from "./adapters/adapter";
import { FailoverGuard } from "./failover";
import { paseoProviderId, type FamilyResolver } from "./families";
import { continueInNewAgent } from "./handoff";
import { equivalentMode } from "./modes";
import type { Reopener } from "./reopen";
import { mostAvailable } from "./routing";
import { defaultAccount, type StateStore, type StoredAccount } from "./state";

type PaseoApi = PluginHandlerContext["paseo"];

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface FailoverDeps {
  store: StateStore;
  adapters: Record<Family, FamilyAdapter>;
  families: FamilyResolver;
  reopener: Reopener;
  activity: ActivityLog;
  getPrefs(): Preferences;
  getUsage(accountId: string): Usage | undefined;
  clearLimitState(accountId: string): Promise<void>;
  notifyAlert(title: string, message: string, options?: { key?: string; open?: PluginNotificationOpenTarget }): Promise<void>;
  attach(paseo: PaseoApi): void;
}

export class FailoverController {
  private readonly guard = new FailoverGuard();

  constructor(private readonly deps: FailoverDeps) {}

  forget(agentId: string): void {
    this.guard.forget(agentId);
  }

  async handleAccountUnusable(
    paseo: PaseoApi,
    agent: PluginHookAgent,
    current: StoredAccount,
    reason: "limit" | "early" | "signed_out",
    resetsAt: string | null,
    detail: string,
    timeline: readonly AgentTimelineItem[],
    turnId: string | null,
    now: number,
  ): Promise<void> {
    const prefs = this.deps.getPrefs();
    const family = current.family;
    const policy = policyOf(family);
    const adapter = this.deps.adapters[family];

    // Policy check: for single-account / non-failover families (e.g. agy), NEVER auto-switch to another account in the same family.
    if (!policy.supportsSameFamilyFailover) {
      if (reason === "limit" && prefs.forkOtherProvider && policy.supportsCrossProviderFork) {
        await this.tryCrossProviderFork(paseo, agent, current, resetsAt, detail, timeline, now);
        return;
      }
      await this.recordSwitchRow(paseo, agent, {
        family,
        from: current.label,
        to: current.label,
        reason: "policy_blocked",
        resetsAt,
        continued: false,
        continuedIn: null,
        toFamily: null,
        outcome: "stayed",
        detail: `${detail} · ${policy.policyNote ?? "Same-provider rotation disabled by policy. Fork to another provider to continue."}`,
        at: new Date(now).toISOString(),
      });
      await this.deps.notifyAlert(`${FAMILY_LABEL[family]} limit on ${current.label}`, detail, {
        key: `limit:${current.id}`,
        open: { type: "agent", agentId: agent.id },
      });
      return;
    }

    if (!prefs.autoSwitch) {
      await this.recordSwitchRow(paseo, agent, {
        family,
        from: current.label,
        to: current.label,
        reason: "exhausted",
        resetsAt,
        continued: false,
        continuedIn: null,
        toFamily: null,
        outcome: "stayed",
        detail: `${detail} · Auto-switch is turned off in preferences.`,
        at: new Date(now).toISOString(),
      });
      return;
    }

    if (!this.guard.claim(agent.id)) return;
    try {
      const state = await this.deps.store.read();
      const alternative = mostAvailable(state, family, (id) => this.deps.getUsage(id), now, new Set([current.id]), {
        spendExtraUsage: prefs.spendExtraUsage,
        pacing: prefs.pacing,
      });

      if (!alternative) {
        // Optional auto-redeem banked reset (Claude / Codex).
        if (reason === "limit" && prefs.autoRedeem) {
          const reply = await adapter.redeemReset(current.home, { onlyAtLimit: true });
          if (reply.outcome === "reset") {
            await this.deps.clearLimitState(current.id);
            const continued = prefs.autoContinue;
            if (continued) await paseo.agents.ref(agent.id).send(prefs.continuePrompt).catch(() => undefined);
            await this.recordSwitchRow(paseo, agent, {
              family,
              from: current.label,
              to: current.label,
              reason: "limit",
              resetsAt: null,
              continued,
              continuedIn: null,
              toFamily: null,
              outcome: "reset",
              detail: reply.message,
              at: new Date(now).toISOString(),
            });
            return;
          }
        }

        // Cross-provider fork fallback when every account in the family is exhausted.
        if (reason === "limit" && prefs.forkOtherProvider && policy.supportsCrossProviderFork) {
          await this.tryCrossProviderFork(paseo, agent, current, resetsAt, detail, timeline, now);
          return;
        }

        await this.recordSwitchRow(paseo, agent, {
          family,
          from: current.label,
          to: current.label,
          reason: "exhausted",
          resetsAt,
          continued: false,
          continuedIn: null,
          toFamily: null,
          outcome: "stayed",
          detail: `${detail} · No other usable ${FAMILY_LABEL[family]} account available.`,
          at: new Date(now).toISOString(),
        });
        await this.deps.notifyAlert(`All ${FAMILY_LABEL[family]} accounts exhausted`, detail, {
          key: `exhausted:${family}`,
          open: { type: "agent", agentId: agent.id },
        });
        return;
      }

      if (!this.guard.allows(agent.id, alternative.id, turnId, now)) {
        await this.recordSwitchRow(paseo, agent, {
          family,
          from: current.label,
          to: current.label,
          reason: "exhausted",
          resetsAt,
          continued: false,
          continuedIn: null,
          toFamily: null,
          outcome: "stayed",
          detail: "Automatic failover paused to prevent a switch loop.",
          at: new Date(now).toISOString(),
        });
        return;
      }

      this.guard.note(agent.id, current.id, turnId, now);

      if (adapter.portable) {
        await this.deps.store.update((draft) => {
          draft.bindings[agent.id] = { accountId: alternative.id, source: "auto", at: new Date(now).toISOString() };
        });
        const reopened = await this.deps.reopener.reopen(agent.id);
        const continued = reopened.ok && reason !== "early" && prefs.autoContinue;
        if (continued) {
          await paseo.agents.ref(agent.id).send(prefs.continuePrompt).catch(() => undefined);
        }
        await this.recordSwitchRow(paseo, agent, {
          family,
          from: current.label,
          to: alternative.label,
          reason,
          resetsAt,
          continued,
          continuedIn: null,
          toFamily: null,
          outcome: reopened.ok ? "switched" : "pending",
          detail: reopened.ok ? detail : reopened.error,
          at: new Date(now).toISOString(),
        });
        await this.deps.notifyAlert(
          `${FAMILY_LABEL[family]} switched to ${alternative.label}`,
          `${agent.title ?? agent.id}: ${current.label} → ${alternative.label}`,
          { key: `switch:${agent.id}:${alternative.id}`, open: { type: "agent", agentId: agent.id } },
        );
      } else {
        // Non-portable provider (Codex): reuse existing sibling tab if available, else create one.
        const continuation = await this.continueWithReuse({
          paseo,
          sourceAgentId: agent.id,
          sourceAccountId: current.id,
          sourceProvider: agent.provider,
          targetAccountId: alternative.id,
          timeline,
          why: `${current.label} hit its usage limit`,
          previous: FAMILY_LABEL[family],
          bind: async (newAgentId) => {
            await this.deps.store.update((draft) => {
              draft.bindings[newAgentId] = { accountId: alternative.id, source: "thread", at: new Date(now).toISOString() };
            });
          },
        });
        await this.recordSwitchRow(paseo, agent, {
          family,
          from: current.label,
          to: alternative.label,
          reason,
          resetsAt,
          continued: true,
          continuedIn: { agentId: continuation.agentId, title: continuation.title },
          toFamily: null,
          outcome: "continued",
          detail: continuation.reused ? `${detail} (reused existing continuation tab)` : detail,
          at: new Date(now).toISOString(),
        });
      }
    } finally {
      this.guard.release(agent.id);
    }
  }

  async tryCrossProviderFork(
    paseo: PaseoApi,
    agent: PluginHookAgent,
    current: StoredAccount,
    resetsAt: string | null,
    detail: string,
    timeline: readonly AgentTimelineItem[],
    now: number,
  ): Promise<void> {
    const prefs = this.deps.getPrefs();
    const state = await this.deps.store.read();
    for (const targetFamily of fallbackFamilies(current.family, prefs.fallbackOrder)) {
      const targetAccount = mostAvailable(state, targetFamily, (id) => this.deps.getUsage(id), now, new Set(), {
        spendExtraUsage: prefs.spendExtraUsage,
        pacing: prefs.pacing,
      });
      if (!targetAccount) continue;
      const targetProvider = paseoProviderId(targetFamily);
      try {
        const sourceModes = await paseo.providers.listModes(agent.provider).then((r) => r.modes ?? []).catch(() => []);
        const targetModes = await paseo.providers.listModes(targetProvider).then((r) => r.modes ?? []).catch(() => []);
        const refreshed = await paseo.agents.ref(agent.id).refresh().catch(() => null);
        const modeId = equivalentMode(sourceModes, refreshed?.agent?.currentModeId, targetModes) ?? undefined;
        const continuation = await this.continueWithReuse({
          paseo,
          sourceAgentId: agent.id,
          sourceAccountId: current.id,
          sourceProvider: agent.provider,
          targetAccountId: targetAccount.id,
          timeline,
          why: `${FAMILY_LABEL[current.family]} (${current.label}) reached its limit`,
          previous: FAMILY_LABEL[current.family],
          target: { provider: targetProvider, label: FAMILY_LABEL[targetFamily], modeId },
          bind: async (newAgentId) => {
            await this.deps.store.update((draft) => {
              draft.bindings[newAgentId] = { accountId: targetAccount.id, source: "auto", at: new Date(now).toISOString() };
            });
          },
        });
        await this.recordSwitchRow(paseo, agent, {
          family: current.family,
          from: current.label,
          to: targetAccount.label,
          reason: "limit",
          resetsAt,
          continued: true,
          continuedIn: { agentId: continuation.agentId, title: continuation.title },
          toFamily: targetFamily,
          outcome: "continued",
          detail: continuation.reused ? `${detail} (reused existing continuation tab)` : detail,
          at: new Date(now).toISOString(),
        });
        return;
      } catch (error) {
        console.warn(`[paseo-pulse] cross-provider fork to ${targetFamily} failed:`, describeError(error));
      }
    }

    await this.recordSwitchRow(paseo, agent, {
      family: current.family,
      from: current.label,
      to: current.label,
      reason: "exhausted",
      resetsAt,
      continued: false,
      continuedIn: null,
      toFamily: null,
      outcome: "stayed",
      detail: `${detail} · No alternate provider available for cross-provider fork.`,
      at: new Date(now).toISOString(),
    });
  }

  async forkAgent(paseo: PaseoApi, agentId: string, to?: string): Promise<{ agentId: string; title: string }> {
    this.deps.attach(paseo);
    const prefs = this.deps.getPrefs();
    const refreshed = await paseo.agents.ref(agentId).refresh();
    const source = refreshed?.agent;
    if (!source) throw new Error("Agent not found.");
    const providers = await this.deps.families.resolve(paseo);
    const sourceFamily = providers[source.provider];
    const targetFamily = to
      ? (FamilySchema.safeParse(to).data ?? (to === "antigravity" ? "agy" : undefined))
      : sourceFamily
        ? fallbackFamilies(sourceFamily, prefs.fallbackOrder)[0]
        : (prefs.fallbackOrder[0] ?? "claude");
    const targetProvider = targetFamily ? paseoProviderId(targetFamily) : (to ?? "claude");
    const targetLabel = targetFamily ? FAMILY_LABEL[targetFamily] : familyLabel(targetProvider);

    const state = await this.deps.store.read();
    const targetAccount = targetFamily
      ? mostAvailable(state, targetFamily, (id) => this.deps.getUsage(id), Date.now()) ?? defaultAccount(state, targetFamily)
      : undefined;

    const sourceModes = await paseo.providers.listModes(source.provider).then((r) => r.modes ?? []).catch(() => []);
    const targetModes = await paseo.providers.listModes(targetProvider).then((r) => r.modes ?? []).catch(() => []);
    const modeId = equivalentMode(sourceModes, source.currentModeId, targetModes) ?? undefined;

    const continuation = await this.continueWithReuse({
      paseo,
      sourceAgentId: agentId,
      sourceAccountId: state.sessions[agentId]?.accountId ?? state.bindings[agentId]?.accountId ?? null,
      sourceProvider: source.provider,
      targetAccountId: targetAccount?.id ?? null,
      why: `continuing on ${targetLabel}`,
      previous: sourceFamily ? FAMILY_LABEL[sourceFamily] : source.provider,
      target: { provider: targetProvider, label: targetLabel, modeId },
      bind: async (newId) => {
        if (!targetAccount) return;
        await this.deps.store.update((draft) => {
          draft.bindings[newId] = { accountId: targetAccount.id, source: "user", at: new Date().toISOString() };
        });
      },
    });
    return { agentId: continuation.agentId, title: continuation.title };
  }

  async continueWithReuse(input: {
    paseo: PaseoApi;
    sourceAgentId: string;
    sourceAccountId: string | null;
    sourceProvider: string;
    targetAccountId: string | null;
    timeline?: readonly AgentTimelineItem[];
    why: string;
    previous?: string;
    target?: { provider: string; label: string; modeId?: string };
    bind(agentId: string): Promise<void>;
  }): Promise<Awaited<ReturnType<typeof continueInNewAgent>>> {
    const state = await this.deps.store.read();
    const sourceLink = state.continuations.find((c) => c.agentId === input.sourceAgentId);
    const taskId = sourceLink?.taskId ?? input.sourceAgentId;
    const targetProvider = input.target?.provider ?? input.sourceProvider;
    const sourceWorkspaceId = state.sessions[input.sourceAgentId]?.workspaceId ?? sourceLink?.workspaceId ?? null;
    const targetModeId = input.target?.modeId ?? sourceLink?.modeId ?? null;

    const existing = state.continuations.find(
      (c) =>
        c.taskId === taskId &&
        c.agentId !== input.sourceAgentId &&
        c.provider === targetProvider &&
        c.accountId === input.targetAccountId &&
        c.workspaceId === sourceWorkspaceId &&
        (targetModeId === null || c.modeId === targetModeId),
    );

    const continuation = await continueInNewAgent({
      paseo: input.paseo,
      sourceAgentId: input.sourceAgentId,
      timeline: input.timeline,
      why: input.why,
      previous: input.previous,
      target: input.target,
      bind: input.bind,
      reuse: existing ? { agentId: existing.agentId, lastHandoffCount: existing.lastHandoffCount } : null,
    });

    const nowIso = new Date().toISOString();
    await this.deps.store.update((draft) => {
      const upsertLink = (link: {
        agentId: string;
        accountId: string | null;
        provider: string;
        workspaceId: string | null;
        modeId: string | null;
        lastHandoffCount: number;
      }) => {
        const idx = draft.continuations.findIndex((c) => c.agentId === link.agentId);
        const entry = { taskId, ...link, updatedAt: nowIso };
        if (idx >= 0) draft.continuations[idx] = entry;
        else draft.continuations.push(entry);
      };
      // Record both source and destination under the same `taskId` so bouncing back reuses source too.
      upsertLink({
        agentId: input.sourceAgentId,
        accountId: input.sourceAccountId,
        provider: input.sourceProvider,
        workspaceId: continuation.workspaceId,
        modeId: sourceLink?.modeId ?? null,
        lastHandoffCount: continuation.handoffCount,
      });
      upsertLink({
        agentId: continuation.agentId,
        accountId: input.targetAccountId,
        provider: continuation.provider,
        workspaceId: continuation.workspaceId,
        modeId: continuation.modeId,
        lastHandoffCount: continuation.handoffCount,
      });
      // Keep the table bounded.
      if (draft.continuations.length > 200) draft.continuations.splice(0, draft.continuations.length - 200);
    });
    return continuation;
  }

  async recordSwitchRow(paseo: PaseoApi, agent: PluginHookAgent, row: SwitchRow): Promise<void> {
    await this.deps.activity.add(agent.id, agent.title, row).catch(() => undefined);
    await paseo.agents
      .ref(agent.id)
      .timeline.append({ id: randomUUID(), type: "plugin", kind: SWITCH_ROW_KIND, version: SWITCH_ROW_VERSION, data: row })
      .catch(() => undefined);
  }
}
