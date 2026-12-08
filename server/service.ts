import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type {
  PluginHandlerContext,
  PluginHookAgent,
  PluginHookContext,
  PluginNotificationOpenTarget,
  PluginNotifications,
  PluginSessionOpenRequest,
  PluginTurnOutcome,
} from "@getpaseo/plugin/server";
import type { UsageAccount, UsageReport, UsageScope } from "@getpaseo/plugin/server/usage";
import type {
  CliEnvironmentSummary,
  CliInstallJob,
  CliInstallMethodId,
  CliToolId,
} from "../shared/cli-tools";
import { folderName, peakUsage } from "../shared/format";
import {
  ACCOUNT_METADATA_KEY,
  FAMILIES,
  FAMILY_LABEL,
  FamilySchema,
  fallbackFamilies,
  familyLabel,
  type AccountPriority,
  type AccountView,
  type AgentRoute,
  type Family,
  type LoginMethod,
  type LoginView,
  SyncPrivacyMode,
  type OpenCodexConnectionMode,
  type OpenCodexModelItem,
  type OpenCodexProfile,
  type OpenCodexRuntimeStatus,
  type OpenCodexTelemetrySummary,
  type StateView,
  type SyncRunResult,
  type SyncTestResult,
  type WorkspaceAssignmentView,
  resolveBoundSyncToken,
  resolveOpenCodexConnectionMode,
  syncServerOrigin,
  type Usage,
} from "../shared/model";
import {
  mergeRemoteOpenCodexRuntimeStatus,
  normalizeOpenCodexUrl,
  openCodexGatewayOrigin,
  resolveBoundOpenCodexApiKey,
  type OpenCodexRange,
} from "../shared/opencodex";
import { policyOf } from "../shared/policy";
import { preferences, type Preferences } from "../shared/preferences";
import type { RedeemResult, ReopenSummary } from "../shared/rpc";
import type { TimeExportFormat, TimeExportGranularity, TimeExportResult, TimeFilter, TimeReport } from "../shared/time-model";
import { SWITCH_ROW_KIND, SWITCH_ROW_VERSION, type SwitchRow } from "../shared/timeline";
import { ActivityLog } from "./activity";
import { applyEnvPatch, type AgentTimelineItem, type FamilyAdapter, type Identity, type LoginHandle } from "./adapters/adapter";
import { sendAlert } from "./alerts";
import { setLinkedCliPaths } from "./binaries";
import { CliManager } from "./cli-manager";
import { FailoverGuard } from "./failover";
import { FamilyResolver, paseoProviderId } from "./families";
import { continueInNewAgent } from "./handoff";
import { accountForecast, hostTimeZone, hostWhen, loadHistory, record as recordHistory, saveHistory, trend, type History } from "./history";
import { removeHome } from "./homes";
import { importLegacyStateInto, legacyDataDirs, loadLegacyUsageReadings, migratePriorTimeLedgers } from "./legacy-import";
import { canSignInWithBrowser } from "./machine";
import { equivalentMode } from "./modes";
import {
  fetchLocalOpenCodexCliUsage,
  fetchOpenCodexModels,
  fetchOpenCodexUsage,
  mergeLocalOpenCodexTelemetry,
  probeOpenCodexRuntime,
  probeRemoteOpenCodexGateway,
  readLocalOpenCodexTelemetry,
  type OpenCodexCliRunner,
} from "./opencodex";
import { homesDir, paseoHome } from "./paths";
import { readJson } from "./json-file";
import { Reopener } from "./reopen";
import { chooseAccount, effectiveAccountId, folderAccount, isLimited, isUsable, mostAvailable, normalizeFolder } from "./routing";
import { StateStore, accountsOf, defaultAccount, findAccount, mainAccount, newAccount, MAIN_ACCOUNT_ID, type StoredAccount, type StoredState } from "./state";
import { buildTimeExport, formatTimeMarkdown } from "./time-export";
import { TimeTracker, filterTurnRecords, matchProjectGroup, mergeRemoteTurnRecords } from "./time-tracker";
import { SyncClient } from "./sync-client";
import { canonicalPathKey, isWorkspaceUsageEnabled, sameWorkspacePath } from "./workspace-policy";
import { loadReadings, mergeUsage, saveReadings, showLimit } from "./usage";
import { usageKey, usageReport } from "./usage-source";

type PaseoApi = PluginHandlerContext["paseo"];

const UPKEEP_MS = 60_000;
const AUTO_USAGE_MS = 5 * 60_000;
const IDENTITY_MS = 30 * 60_000;
const DEFAULT_LIMIT_COOLDOWN_MS = 60 * 60_000;
const OPENCODEX_STATUS_TTL_MS = 60_000;
export const AGY_AUTO_REFRESH_MS = 30 * 60_000;

interface ActiveLogin {
  view: LoginView;
  handle: LoginHandle | null;
  home: string | null;
  targetAccountId: string | null;
}

export function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Detects whether the legacy `paseo-accounts` plugin is simultaneously enabled in Paseo's config. */
export async function checkLegacyPluginConflict(configPath: string = join(paseoHome(), "config.json")): Promise<string | null> {
  try {
    const raw = (await readJson(configPath)) as { plugins?: Record<string, { enabled?: unknown }> } | undefined;
    const legacy = raw?.plugins?.["paseo-accounts"];
    if (legacy && legacy.enabled !== false) {
      return "Legacy plugin 'paseo-accounts' is also enabled. Disable it in Settings → Plugins to avoid routing hook conflicts.";
    }
  } catch {
    // Ignore unreadable config.
  }
  return null;
}

export class Service {
  private readonly store: StateStore;
  private readonly families = new FamilyResolver();
  private readonly reopener: Reopener;
  private readonly activity = new ActivityLog();
  private readonly failoverGuard = new FailoverGuard();
  private readonly notifications: PluginNotifications | null;
  readonly timeTracker: TimeTracker;

  private readonly usage = new Map<string, Usage>();
  private readonly lastUsageAttempt = new Map<string, number>();
  private readonly retryAfter = new Map<string, number>();
  private readonly identityCheckedAt = new Map<string, number>();
  private readonly availability = new Map<Family, { ok: boolean; detail: string | null; at: number }>();
  private readonly logins = new Map<string, ActiveLogin>();
  private readonly deferred = new Map<string, { accountId: string; reason: SwitchRow["reason"] }>();
  private readonly cliManager: CliManager;

  private linkedCliPaths: Record<string, string> = {};
  private history: History = {};
  private prefs: Preferences = preferences.schema.parse({});
  private paseo: PaseoApi | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private usageSave: ReturnType<typeof setTimeout> | null = null;
  private conflictCache: { at: number; warning: string | null } | null = null;
  private opencodexModels: OpenCodexModelItem[] = [];
  private opencodexTelemetryRange: OpenCodexRange = "7d";
  private opencodexTelemetry: { at: number; summary: OpenCodexTelemetrySummary | null } | null = null;
  private opencodexStatus: { at: number; status: OpenCodexRuntimeStatus } | null = null;
  private opencodexStatusInflight: Promise<OpenCodexRuntimeStatus> | null = null;
  private agyAutoInflight: Promise<boolean> | null = null;
  private lastAgyAutoRefreshAt = 0;
  private prefsKeyOrigin: string | null = null;
  private prefsSyncTokenOrigin: string | null = null;
  private lastAutoSyncAt = 0;
  private readonly syncClient: SyncClient;
  private readonly cliRunner?: OpenCodexCliRunner;
  private readonly fetchImpl?: typeof fetch;
  private stopped = false;

  constructor(
    private readonly adapters: Record<Family, FamilyAdapter>,
    options: {
      store?: StateStore;
      timeTracker?: TimeTracker;
      reopener?: Reopener;
      notifications?: PluginNotifications;
      cliRunner?: OpenCodexCliRunner;
      fetchImpl?: typeof fetch;
      syncClient?: SyncClient;
    } = {},
  ) {
    this.store = options.store ?? new StateStore();
    this.timeTracker = options.timeTracker ?? new TimeTracker();
    this.reopener = options.reopener ?? new Reopener();
    this.notifications = options.notifications ?? null;
    this.cliRunner = options.cliRunner;
    this.fetchImpl = options.fetchImpl;
    this.syncClient = options.syncClient ?? new SyncClient({ fetchImpl: options.fetchImpl });
    this.cliManager = new CliManager({
      getLinkedPaths: () => this.linkedCliPaths,
      saveLinkedPath: async (toolId, resolvedPath) => {
        const { state } = await this.store.update((draft) => {
          if (resolvedPath === null) {
            delete draft.cliPaths[toolId];
          } else {
            draft.cliPaths[toolId] = resolvedPath;
          }
        });
        this.linkedCliPaths = { ...state.cliPaths };
        setLinkedCliPaths(this.linkedCliPaths);
      },
      onToolReady: async (toolId) => {
        if ((FAMILIES as readonly string[]).includes(toolId)) {
          await this.ensureFamily(toolId as Family);
        } else if (toolId === "ocx" && this.prefs.operatingMode === "opencodex") {
          const state = await this.store.read();
          if (this.resolveOpenCodexConnection(state) === "local") {
            void this.refreshOpenCodexStatus(false).catch(() => undefined);
          }
        }
      },
    });
  }

  setPreferences(next: Preferences): void {
    const prev = this.prefs;
    const prevKey = prev.opencodexApiKey.trim();
    const nextKey = next.opencodexApiKey.trim();
    const explicitKeyOrigin = openCodexGatewayOrigin(next.opencodexApiKeyOrigin);
    if (!nextKey) {
      this.prefsKeyOrigin = null;
    } else if (explicitKeyOrigin) {
      this.prefsKeyOrigin = explicitKeyOrigin;
    } else if (nextKey !== prevKey) {
      this.prefsKeyOrigin = openCodexGatewayOrigin(next.opencodexUrl);
    } else if (this.prefsKeyOrigin === null) {
      this.prefsKeyOrigin = openCodexGatewayOrigin(prev.opencodexUrl) ?? openCodexGatewayOrigin(next.opencodexUrl);
    }
    const prevSyncTok = prev.syncApiToken.trim();
    const nextSyncTok = next.syncApiToken.trim();
    const explicitSyncOrigin = syncServerOrigin(next.syncApiTokenOrigin);
    if (!nextSyncTok) {
      this.prefsSyncTokenOrigin = null;
    } else if (explicitSyncOrigin) {
      this.prefsSyncTokenOrigin = explicitSyncOrigin;
    } else if (nextSyncTok !== prevSyncTok) {
      this.prefsSyncTokenOrigin = syncServerOrigin(next.syncUrl);
    } else if (this.prefsSyncTokenOrigin === null) {
      this.prefsSyncTokenOrigin = syncServerOrigin(prev.syncUrl) ?? syncServerOrigin(next.syncUrl);
    }
    this.prefs = next;
    const ocxChanged =
      prev.operatingMode !== next.operatingMode ||
      prev.opencodexConnection !== next.opencodexConnection ||
      prev.opencodexUrl !== next.opencodexUrl ||
      prev.opencodexApiKey !== next.opencodexApiKey ||
      prev.opencodexApiKeyOrigin !== next.opencodexApiKeyOrigin;
    if (ocxChanged) {
      this.opencodexStatus = null;
      this.opencodexTelemetry = null;
      this.opencodexModels = [];
    }
    if (next.operatingMode === "opencodex" && !this.opencodexStatus) {
      void this.refreshOpenCodexStatus(false).catch(() => undefined);
    }
    if (!prev.agyAutoRefresh && next.agyAutoRefresh) {
      void this.maybeAutoRefreshAgy(Date.now()).catch(() => undefined);
    }
  }

  attach(paseo: PaseoApi): void {
    this.paseo ??= paseo;
  }

  async start(): Promise<void> {
    await this.timeTracker.start();
    for (const [accountId, reading] of await loadReadings()) {
      if (!this.usage.has(accountId)) this.usage.set(accountId, reading);
    }
    this.history = await loadHistory().catch(() => ({}));
    const initialState = await this.store.read();
    this.linkedCliPaths = { ...initialState.cliPaths };
    setLinkedCliPaths(this.linkedCliPaths);
    await Promise.all([
      Promise.all(FAMILIES.map((family) => this.ensureFamily(family))),
      this.cliManager.scan().catch(() => undefined),
    ]);
    if (this.prefs.operatingMode === "opencodex") {
      void this.refreshOpenCodexStatus(false).catch(() => undefined);
    }

    // Non-destructively import prior time ledgers & accounts/labels/folders from previous installs if present.
    await migratePriorTimeLedgers().catch(() => 0);
    for (const dir of legacyDataDirs()) {
      const { result: imported } = await this.store.update((draft) => importLegacyStateInto(draft, { legacyDir: dir }));
      if (imported.importedAccounts.length > 0 || imported.updatedMainAccounts.length > 0) {
        console.log(
          `[paseo-pulse] imported from ${dir}: ${imported.importedAccounts.length} managed account(s), ${imported.updatedMainAccounts.length} main label(s), ${imported.importedFolders} folder rule(s)`,
        );
        const legacyUsage = await loadLegacyUsageReadings(dir).catch(() => new Map<string, Usage>());
        for (const [accountId, reading] of legacyUsage) {
          if (!this.usage.has(accountId)) this.usage.set(accountId, reading);
        }
        this.scheduleUsageSave();
      }
    }

    this.timer = setInterval(() => void this.tick().catch((error: unknown) => console.error("[paseo-pulse] upkeep failed", describe(error))), UPKEEP_MS);
    this.timer.unref?.();
    void this.tick().catch(() => undefined);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    if (this.usageSave) {
      clearTimeout(this.usageSave);
      await saveReadings(this.usage).catch(() => undefined);
    }
    this.cliManager.cancelAll();
    for (const login of this.logins.values()) login.handle?.cancel();
    await this.timeTracker.stop();
  }

  // ------------------------------------------------------------------ Usage sources

  async usageAccounts(scope: UsageScope, familiesFilter: ReadonlySet<Family>): Promise<UsageAccount[]> {
    const state = await this.store.read();
    const entry = (account: StoredAccount): UsageAccount => ({
      key: usageKey(account.id),
      label: account.label,
      harness: FAMILY_LABEL[account.family],
      provider: paseoProviderId(account.family),
      input: { accountId: account.id },
    });

    const eligible = state.accounts.filter((account) => {
      if (!familiesFilter.has(account.family)) return false;
      // Single-account manual families (agy) expose their main login; multi-account families expose managed homes.
      return policyOf(account.family).supportsMultiAccount ? account.kind === "managed" && Boolean(account.home) : true;
    });

    if (scope.kind === "global") return eligible.map(entry);

    const family = this.paseo ? (await this.families.resolve(this.paseo))[scope.provider] : FamilySchema.safeParse(scope.provider).data;
    if (!family || !familiesFilter.has(family)) return [];

    if (!policyOf(family).supportsMultiAccount) {
      const main = eligible.find((account) => account.family === family);
      return main ? [entry(main)] : [];
    }

    for (const account of eligible) {
      if (account.family !== family) continue;
      const patch = Object.entries(await this.adapters[family].env(account.home)).filter(([, value]) => value !== null);
      if (patch.length > 0 && patch.every(([key, value]) => scope.env[key] === value)) return [entry(account)];
    }
    return [];
  }

  async usageReportFor(accountId: string, options: { manualFetch?: boolean } = {}): Promise<UsageReport> {
    const state = await this.store.read();
    const account = findAccount(state, accountId);
    if (!account) return { status: "error", error: "This account was removed." };
    if (options.manualFetch && policyOf(account.family).refreshPolicy === "manual") {
      await this.refreshAccountUsage(account, { force: true, manual: true });
    }
    return usageReport(account, this.usage.get(account.id));
  }

  async refreshUsageExplicit(input: { accountId?: string; family?: Family }): Promise<{ ok: true; refreshed: number; skipped: string[] }> {
    if (input.family === "agy" || input.accountId === MAIN_ACCOUNT_ID.agy) {
      await this.ensureFamily("agy");
    }
    const state = await this.store.read();
    const targets = state.accounts.filter((account) => {
      if (input.accountId) return account.id === input.accountId;
      if (input.family) return account.family === input.family;
      return true;
    });

    let refreshed = 0;
    const skipped: string[] = [];
    for (const account of targets) {
      if (!account.signedIn) {
        skipped.push(`${account.label} (signed out)`);
        continue;
      }
      const didRun = await this.refreshAccountUsage(account, { force: true, manual: true, renewLogin: true });
      if (didRun) refreshed += 1;
      else skipped.push(`${account.label} (cooldown)`);
    }
    return { ok: true, refreshed, skipped };
  }

  // ------------------------------------------------------------------ Lifecycle hooks

  async onSessionOpen(request: PluginSessionOpenRequest, context: PluginHookContext): Promise<PluginSessionOpenRequest | undefined> {
    this.attach(context.paseo);
    const map = await this.families.resolve(context.paseo);
    const family = map[request.provider];
    if (!family) return undefined;

    // OpenCodex gateway mode: never inject CLAUDE_CONFIG_DIR / CODEX_HOME / GROK_HOME.
    // Inject remote gateway URL & API key ONLY when OpenCodex connection mode is "gateway".
    if (this.prefs.operatingMode === "opencodex") {
      const state = await this.store.read();
      if (this.resolveOpenCodexConnection(state) !== "gateway") return undefined;
      const gw = this.resolveOpenCodexGateway(state);
      if (!gw.url) return undefined;
      const patch = openCodexEnvPatch(family, gw.url, gw.apiKey);
      if (Object.keys(patch).length === 0) return undefined;
      return { ...request, env: applyEnvPatch(request.env, patch) };
    }

    await this.ensureFamily(family);
    const now = Date.now();

    // Honor pre-selected account chosen in a draft / New Workspace composer before first message.
    const requestedAccountId =
      typeof request.metadata?.[ACCOUNT_METADATA_KEY] === "string" ? request.metadata[ACCOUNT_METADATA_KEY] : null;
    if (requestedAccountId && policyOf(family).supportsMultiAccount) {
      await this.store.update((draft) => {
        if (draft.bindings[request.agentId]) return;
        const chosen = findAccount(draft, requestedAccountId);
        if (chosen && chosen.family === family && chosen.signedIn && !chosen.disabled) {
          draft.bindings[request.agentId] = { accountId: chosen.id, source: "user", at: new Date(now).toISOString() };
        }
      });
    }

    const state = await this.store.read();
    const adapter = this.adapters[family];
    const decision = chooseAccount(state, {
      agentId: request.agentId,
      family,
      cwd: request.cwd,
      reason: request.reason,
      now,
      autoSwitch: this.prefs.autoSwitch,
      balanceNewAgents: this.prefs.balanceNewAgents,
      portable: adapter.portable,
      usageOf: (id) => this.usage.get(id),
      pick: { spendExtraUsage: this.prefs.spendExtraUsage, pacing: this.prefs.pacing },
    });
    if (!decision) return undefined;

    const { account, bind } = decision;
    await this.store.update((draft) => {
      if (bind) draft.bindings[request.agentId] = bind;
      draft.sessions[request.agentId] = {
        accountId: account.id,
        family,
        openedAt: new Date(now).toISOString(),
        cwd: request.cwd,
        workspaceId: request.workspaceId,
      };
    });

    // Single-account policy (agy): record session for time tracking without mutating CLI env.
    if (!policyOf(family).supportsMultiAccount) return undefined;

    if (account.home) await adapter.prepareHome(account.home);
    const patch = await adapter.env(account.home);
    return { ...request, env: applyEnvPatch(request.env, patch) };
  }

  async onTurnStarted(agent: PluginHookAgent, turnId: string | null, context: PluginHookContext): Promise<void> {
    this.attach(context.paseo);
    const map = await this.families.resolve(context.paseo);
    const family = map[agent.provider];
    if (!family) return;
    const state = await this.store.read();
    const session = state.sessions[agent.id];
    const accountId = session?.accountId ?? effectiveAccountId(state, agent.id, family, agent.cwd) ?? null;
    const account = findAccount(state, accountId);

    await this.timeTracker.onTurnStarted({
      agent,
      turnId,
      family,
      accountId: account?.id ?? accountId,
      accountLabel: account?.label ?? null,
      paseo: context.paseo,
      workspaceSettings: state.workspaceSettings,
    });
  }

  async onTurnEnded(agent: PluginHookAgent, turnId: string | null, outcome: PluginTurnOutcome, context: PluginHookContext): Promise<void> {
    this.attach(context.paseo);

    // 1. Finalize project time tracking for this turn first.
    const mappedOutcome = outcome.kind === "completed" ? "completed" : outcome.kind === "canceled" ? "canceled" : "failed";
    await this.timeTracker.onTurnEnded({ agentId: agent.id, outcome: mappedOutcome });

    const map = await this.families.resolve(context.paseo);
    const family = map[agent.provider];
    if (!family) return;

    // 2. Finish any deferred manual switch waiting for this turn to complete.
    if (this.deferred.has(agent.id)) {
      await this.finishDeferred(context.paseo, agent.id, family);
      return;
    }

    // OpenCodex gateway mode: record project time & model telemetry only; skip limit detection & auto-failover.
    if (this.prefs.operatingMode === "opencodex") return;

    // 3. Inspect recent timeline entries for limit/sign-out detection.
    const timeline = await this.readRecentTimeline(context.paseo, agent.id);
    const adapter = this.adapters[family];
    const event = { outcome, timeline, turnId };
    const signOut = adapter.detectSignOut(event);
    const limitHit = signOut ? null : adapter.detectLimit(event);

    const state = await this.store.read();
    const currentId = state.sessions[agent.id]?.accountId ?? effectiveAccountId(state, agent.id, family, agent.cwd);
    const current = findAccount(state, currentId);
    if (!current) return;

    const now = Date.now();
    if (signOut) {
      await this.store.update((draft) => {
        const target = findAccount(draft, current.id);
        if (target) target.signedIn = false;
      });
      await this.handleAccountUnusable(context.paseo, agent, current, "signed_out", null, signOut, timeline, turnId, now);
      return;
    }

    if (limitHit) {
      const resetsAt = limitHit.resetsAt ?? new Date(now + DEFAULT_LIMIT_COOLDOWN_MS).toISOString();
      await this.store.update((draft) => {
        const target = findAccount(draft, current.id);
        if (target) {
          target.limitedUntil = resetsAt;
          target.limitKind = limitHit.kind;
          target.limitedAt = new Date(now).toISOString();
        }
      });
      const existingUsage = this.usage.get(current.id);
      if (existingUsage) {
        this.usage.set(current.id, showLimit(existingUsage, resetsAt));
        this.scheduleUsageSave();
      }
      await this.handleAccountUnusable(context.paseo, agent, current, "limit", resetsAt, limitHit.message, timeline, turnId, now);
      return;
    }

    // 4. Optional early-switch before hitting 100% (only for families that allow same-family failover + portable).
    const policy = policyOf(family);
    if (
      policy.supportsSameFamilyFailover &&
      adapter.portable &&
      this.prefs.autoSwitch &&
      this.prefs.switchAt < 100
    ) {
      const peak = peakUsage(this.usage.get(current.id)?.windows ?? []);
      if (peak && peak.usedPercent >= this.prefs.switchAt) {
        await this.handleAccountUnusable(context.paseo, agent, current, "early", peak.resetsAt, `${peak.label} reached ${Math.round(peak.usedPercent)}%`, timeline, turnId, now);
      }
    }
  }

  async onAgentClosed(agentId: string): Promise<void> {
    await this.timeTracker.onAgentEnded(agentId);
  }

  async onAgentArchived(agentId: string): Promise<void> {
    await this.timeTracker.onAgentEnded(agentId);
    this.failoverGuard.forget(agentId);
    this.deferred.delete(agentId);
    await this.store.update((draft) => {
      delete draft.bindings[agentId];
      delete draft.sessions[agentId];
      draft.continuations = draft.continuations.filter((link) => link.agentId !== agentId);
    });
  }

  // ------------------------------------------------------------------ Failover orchestration

  private async handleAccountUnusable(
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
    const family = current.family;
    const policy = policyOf(family);
    const adapter = this.adapters[family];

    // Policy check: for agy & grok, NEVER auto-switch to another account in the same family.
    if (!policy.supportsSameFamilyFailover) {
      if (reason === "limit" && this.prefs.forkOtherProvider && policy.supportsCrossProviderFork) {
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
      await this.notifyAlert(`${FAMILY_LABEL[family]} limit on ${current.label}`, detail, {
        key: `limit:${current.id}`,
        open: { type: "agent", agentId: agent.id },
      });
      return;
    }

    if (!this.prefs.autoSwitch) {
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

    if (!this.failoverGuard.claim(agent.id)) return;
    try {
      const state = await this.store.read();
      const alternative = mostAvailable(state, family, (id) => this.usage.get(id), now, new Set([current.id]), {
        spendExtraUsage: this.prefs.spendExtraUsage,
        pacing: this.prefs.pacing,
      });

      if (!alternative) {
        // Optional auto-redeem banked reset (Claude / Codex).
        if (reason === "limit" && this.prefs.autoRedeem) {
          const reply = await adapter.redeemReset(current.home, { onlyAtLimit: true });
          if (reply.outcome === "reset") {
            await this.clearLimitState(current.id);
            const continued = this.prefs.autoContinue;
            if (continued) await paseo.agents.ref(agent.id).send(this.prefs.continuePrompt).catch(() => undefined);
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
        if (reason === "limit" && this.prefs.forkOtherProvider && policy.supportsCrossProviderFork) {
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
        await this.notifyAlert(`All ${FAMILY_LABEL[family]} accounts exhausted`, detail, {
          key: `exhausted:${family}`,
          open: { type: "agent", agentId: agent.id },
        });
        return;
      }

      if (!this.failoverGuard.allows(agent.id, alternative.id, turnId, now)) {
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

      this.failoverGuard.note(agent.id, current.id, turnId, now);

      if (adapter.portable) {
        await this.store.update((draft) => {
          draft.bindings[agent.id] = { accountId: alternative.id, source: "auto", at: new Date(now).toISOString() };
        });
        const reopened = await this.reopener.reopen(agent.id);
        const continued = reopened.ok && reason !== "early" && this.prefs.autoContinue;
        if (continued) {
          await paseo.agents.ref(agent.id).send(this.prefs.continuePrompt).catch(() => undefined);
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
        await this.notifyAlert(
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
            await this.store.update((draft) => {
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
      this.failoverGuard.release(agent.id);
    }
  }

  private async tryCrossProviderFork(
    paseo: PaseoApi,
    agent: PluginHookAgent,
    current: StoredAccount,
    resetsAt: string | null,
    detail: string,
    timeline: readonly AgentTimelineItem[],
    now: number,
  ): Promise<void> {
    const state = await this.store.read();
    for (const targetFamily of fallbackFamilies(current.family, this.prefs.fallbackOrder)) {
      const targetAccount = mostAvailable(state, targetFamily, (id) => this.usage.get(id), now, new Set(), {
        spendExtraUsage: this.prefs.spendExtraUsage,
        pacing: this.prefs.pacing,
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
            await this.store.update((draft) => {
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
        console.warn(`[paseo-pulse] cross-provider fork to ${targetFamily} failed:`, describe(error));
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

  // ------------------------------------------------------------------ RPC Methods

  async view(paseo: PaseoApi, refreshUsageFlag?: boolean): Promise<StateView> {
    this.attach(paseo);
    if (refreshUsageFlag) {
      if (this.prefs.operatingMode === "opencodex") {
        await Promise.all([
          this.refreshOpenCodexStatus(true).catch(() => undefined),
          this.refreshOpenCodexTelemetry(this.opencodexTelemetryRange).catch(() => undefined),
        ]);
      } else {
        // Refresh only automatic-policy providers on generic state refresh; agy stays manual-only!
        const state = await this.store.read();
        await Promise.all(
          state.accounts
            .filter((account) => account.signedIn && policyOf(account.family).refreshPolicy === "automatic")
            .map((account) => this.refreshAccountUsage(account, { force: true }).catch(() => undefined)),
        );
      }
    }

    const state = await this.store.read();
    const providers = await this.families.resolve(paseo);
    const now = Date.now();
    if (this.prefs.agyAutoRefresh) {
      void this.maybeAutoRefreshAgy(now).catch(() => undefined);
    }
    const tz = hostTimeZone(now);
    const listedAgents = await paseo.agents
      .list({ page: { limit: 200 } })
      .then((r) => r.entries.map((entry) => entry.agent))
      .catch(() => []);
    const activeCountByAccount = new Map<string, number>();

    const agents: AgentRoute[] = [];
    for (const agent of listedAgents) {
      const family = providers[agent.provider];
      if (!family) continue;
      const binding = state.bindings[agent.id];
      const session = state.sessions[agent.id];
      const dedicated = folderAccount(state, family, agent.cwd);
      const effectiveId = session?.accountId ?? effectiveAccountId(state, agent.id, family, agent.cwd) ?? null;
      const effective = findAccount(state, effectiveId);
      if (effective && agent.status !== "closed") {
        activeCountByAccount.set(effective.id, (activeCountByAccount.get(effective.id) ?? 0) + 1);
      }
      const pending = this.deferred.get(agent.id);
      const pendingAcc = findAccount(state, pending?.accountId);
      const source: AgentRoute["source"] = binding
        ? binding.source
        : dedicated
          ? "folder"
          : "default";

      agents.push({
        agentId: agent.id,
        title: agent.title?.trim() || "Untitled agent",
        provider: agent.provider,
        family,
        accountId: effective?.id ?? null,
        accountLabel: effective?.label ?? null,
        pinned: Boolean(binding),
        movable: this.adapters[family].portable,
        source,
        pendingAccountId: pendingAcc?.id ?? null,
        pendingAccountLabel: pendingAcc?.label ?? null,
        cwd: agent.cwd ?? null,
        status: agent.status ?? "idle",
      });
    }

    const accounts: AccountView[] = state.accounts.map((account) => {
      const usage = this.usage.get(account.id) ?? null;
      const limited = isLimited(account, now);
      const status: AccountView["status"] = !account.signedIn
        ? "signed_out"
        : account.disabled
          ? "disabled"
          : limited
            ? "limited"
            : "ready";
      const fc = accountForecast(usage ?? undefined, this.history[account.id], now);
      const peakWin = usage ? peakUsage(usage.windows) : null;
      const isDef = defaultAccount(state, account.family)?.id === account.id;
      return {
        id: account.id,
        family: account.family,
        label: account.label,
        kind: account.kind,
        email: account.email,
        plan: account.plan,
        organization: account.organization,
        status,
        disabled: account.disabled,
        priority: account.priority,
        isDefault: isDef,
        limitedUntil: limited ? account.limitedUntil : null,
        limitKind: limited ? account.limitKind : null,
        usage,
        forecast: fc
          ? {
              ...fc,
              runsOutLabel: hostWhen(fc.runsOutAt, now),
              resetsLabel: hostWhen(fc.resetsAt, now),
            }
          : null,
        trend: peakWin ? trend(this.history[account.id]?.[peakWin.id], 42, now) : [],
        activeAgents: activeCountByAccount.get(account.id) ?? 0,
        folders: state.folders.filter((f) => f.accountId === account.id).map((f) => f.path),
      };
    });

    const nextUp: Record<string, string> = {};
    for (const family of FAMILIES) {
      const pick = policyOf(family).supportsBalancing && this.prefs.balanceNewAgents
        ? mostAvailable(state, family, (id) => this.usage.get(id), now, new Set(), {
            spendExtraUsage: this.prefs.spendExtraUsage,
            pacing: this.prefs.pacing,
          })
        : defaultAccount(state, family);
      if (pick) nextUp[family] = pick.id;
    }

    const installed = FAMILIES.filter((family) => this.availability.get(family)?.ok === true);
    const extraRemoteTurns = this.prefs.syncEnabled ? await this.syncClient.getRemoteTurns() : undefined;
    const today = await this.timeTracker.todaySummary(this.prefs.includeBackgroundAgents, now, undefined, extraRemoteTurns);

    const wsMap = new Map<
      string,
      { path: string; workspaceId: string | null; name: string; source: WorkspaceAssignmentView["source"] }
    >();
    const addWorkspaceCandidate = (item: {
      path: string;
      workspaceId: string | null;
      name: string;
      source: WorkspaceAssignmentView["source"];
      preferLabel?: boolean;
    }) => {
      const norm = normalizeFolder(item.path);
      const key = canonicalPathKey(norm);
      const existing = wsMap.get(key);
      if (!existing) {
        wsMap.set(key, {
          path: norm,
          workspaceId: item.workspaceId,
          name: item.name.trim() || folderName(norm),
          source: item.source,
        });
        return;
      }
      if (!existing.workspaceId && item.workspaceId) {
        existing.workspaceId = item.workspaceId;
      }
      if (item.preferLabel && item.name.trim()) {
        existing.name = item.name.trim();
      }
    };

    for (const pw of await this.timeTracker.listPaseoWorkspaces(paseo)) {
      addWorkspaceCandidate({ path: pw.path, workspaceId: pw.workspaceId, name: pw.name, source: "paseo" });
    }
    for (const agent of listedAgents) {
      if (!agent.cwd) continue;
      addWorkspaceCandidate({
        path: agent.cwd,
        workspaceId: agent.workspaceId ?? null,
        name: folderName(agent.cwd),
        source: "agent",
      });
    }
    for (const known of await this.timeTracker.knownWorkspaceRoots(now)) {
      addWorkspaceCandidate({
        path: known.path,
        workspaceId: known.workspaceId,
        name: known.name,
        source: "ledger",
      });
    }
    for (const rule of state.workspaceSettings) {
      addWorkspaceCandidate({
        path: rule.path,
        workspaceId: rule.workspaceId,
        name: rule.label ?? folderName(rule.path),
        source: "manual",
        preferLabel: Boolean(rule.label),
      });
    }
    for (const grp of state.projectGroups) {
      for (const grpPath of grp.projectPaths) {
        addWorkspaceCandidate({
          path: grpPath,
          workspaceId: null,
          name: folderName(grpPath),
          source: "manual",
        });
      }
    }

    const workspaces: WorkspaceAssignmentView[] = [...wsMap.values()]
      .map((ws) => {
        const assigned = matchProjectGroup(ws.path, state.projectGroups);
        const collectUsage = isWorkspaceUsageEnabled(
          { workspaceId: ws.workspaceId, cwd: ws.path, projectRoot: ws.path },
          state.workspaceSettings,
        );
        const rawTodayMs =
          (ws.workspaceId ? today.byWorkspace[ws.workspaceId] : undefined) ??
          today.byProjectRoot[canonicalPathKey(ws.path)] ??
          0;
        return {
          path: ws.path,
          workspaceId: ws.workspaceId,
          name: ws.name,
          projectId: assigned?.id ?? null,
          projectName: assigned?.name ?? null,
          collectUsage,
          source: ws.source,
          todayMs: collectUsage ? rawTodayMs : 0,
        };
      })
      .sort((a, b) => b.todayMs - a.todayMs || a.name.localeCompare(b.name));
    const warnings: string[] = [];
    const storeWarn = this.store.currentWarning();
    if (storeWarn) warnings.push(storeWarn);
    const conflictWarn = await this.legacyConflictWarning();
    if (conflictWarn) warnings.push(conflictWarn);

    const gw = this.resolveOpenCodexGateway(state);
    const opencodexConnection = this.resolveOpenCodexConnection(state);
    if (this.prefs.operatingMode === "opencodex" && opencodexConnection === "gateway") {
      if (gw.url && (!this.opencodexTelemetry || Date.now() - this.opencodexTelemetry.at > OPENCODEX_STATUS_TTL_MS)) {
        void this.refreshOpenCodexTelemetry(this.opencodexTelemetryRange).catch(() => undefined);
      }
    } else if (this.prefs.operatingMode === "opencodex") {
      if (!this.opencodexTelemetry || Date.now() - this.opencodexTelemetry.at > OPENCODEX_STATUS_TTL_MS) {
        void this.refreshOpenCodexTelemetry(this.opencodexTelemetryRange).catch(() => undefined);
      }
    } else if (!this.opencodexTelemetry || now - this.opencodexTelemetry.at > 30_000) {
      const local = await readLocalOpenCodexTelemetry(this.opencodexTelemetryRange).catch(() => null);
      this.opencodexTelemetry = { at: now, summary: local?.summary ?? null };
    }
    if (
      this.prefs.operatingMode === "opencodex" &&
      (!this.opencodexStatus || Date.now() - this.opencodexStatus.at > OPENCODEX_STATUS_TTL_MS)
    ) {
      void this.refreshOpenCodexStatus(false).catch(() => undefined);
    }
    const opencodexProfiles: OpenCodexProfile[] = state.opencodexProfiles.map((p) => ({
      id: p.id,
      name: p.name,
      url: p.url,
      hasApiKey: Boolean(
        resolveBoundOpenCodexApiKey({
          targetUrl: p.url,
          key: p.apiKey,
          keyOrigin: p.apiKeyOrigin,
          fallbackUrl: p.url,
        }),
      ),
    }));

    return {
      accounts,
      agents,
      logins: [...this.logins.values()].map((l) => l.view),
      activity: (await this.activity.list(50)).map((a) => ({
        agentId: a.agentId,
        agentTitle: a.agentTitle,
        row: a.row as unknown as Record<string, unknown>,
      })),
      nextUp,
      providers,
      canReopen: (await this.reopener.locate()) !== null,
      hostTimeZone: tz,
      installed,
      fallbacks: [],
      browserSignIn: canSignInWithBrowser(),
      showComposerPill: this.prefs.showComposerPill,
      todayWallClockMs: today.wallClockMs,
      todayActiveTurnMs: today.activeTurnMs,
      activeTurnCount: today.activeTurnCount,
      workspaceTodayMs: today.byWorkspace,
      fallbackOrder: this.prefs.fallbackOrder,
      projectGroups: state.projectGroups,
      workspaces,
      operatingMode: this.prefs.operatingMode,
      opencodexConnection,
      opencodexConfigured: this.prefs.operatingMode === "opencodex" && opencodexConnection === "gateway" && Boolean(gw.url),
      opencodexProfiles,
      activeOpencodexProfileId: gw.profileId,
      opencodexModels: this.opencodexModels,
      opencodexTelemetry: this.opencodexTelemetry?.summary ?? null,
      opencodexStatus: this.opencodexStatus?.status ?? null,
      cliEnvironment: this.cliManager.currentSummary(),
      syncStatus: this.syncClient.currentStatus({
        enabled: this.prefs.syncEnabled,
        configured: Boolean(this.prefs.syncUrl.trim() && this.effectiveSyncToken(this.prefs.syncUrl)),
        deviceLabel: this.prefs.syncDeviceLabel,
      }),
      warnings: this.prefs.operatingMode === "opencodex" ? [] : warnings,
    };
  }

  async startLogin(family: Family, method: LoginMethod, accountId?: string): Promise<LoginView> {
    const policy = policyOf(family);
    if (!policy.supportsMultiAccount) {
      throw new Error(policy.policyNote ?? `${FAMILY_LABEL[family]} does not allow adding multiple accounts.`);
    }

    const state = await this.store.read();
    let targetAccount: StoredAccount | undefined;
    let home: string | null = null;
    if (accountId) {
      targetAccount = findAccount(state, accountId);
      if (!targetAccount || targetAccount.family !== family) throw new Error("Account not found.");
      home = targetAccount.home;
    } else {
      const newId = `${family}-${randomUUID().slice(0, 8)}`;
      home = join(homesDir(), newId);
      await this.adapters[family].prepareHome(home);
    }

    const loginId = randomUUID();
    const handle = await this.adapters[family].login(home, method);
    const view: LoginView = {
      id: loginId,
      family,
      method,
      accountId: targetAccount?.id ?? null,
      step: handle.progress.step,
      url: handle.progress.url,
      codeUrl: handle.progress.codeUrl,
      userCode: handle.progress.userCode,
      message: handle.progress.message,
      startedAt: new Date().toISOString(),
    };
    const active: ActiveLogin = { view, handle, home, targetAccountId: targetAccount?.id ?? null };
    this.logins.set(loginId, active);

    handle.onProgress((progress) => {
      active.view = { ...active.view, ...progress };
    });

    void handle.finished.then(async (result) => {
      if (!result.ok) {
        active.view = { ...active.view, step: active.view.step === "canceled" ? "canceled" : "failed", message: result.message };
        if (!active.targetAccountId && active.home) await removeHome(active.home).catch(() => undefined);
        return;
      }
      active.view = { ...active.view, step: "verifying", message: "Checking account identity…" };
      try {
        const identity = await this.adapters[family].identity(active.home);
        if (!identity.signedIn) throw new Error("Sign-in finished but no active session was found.");
        const saved = await this.commitSignedInAccount(family, active.targetAccountId, active.home, identity);
        active.view = { ...active.view, step: "done", accountId: saved.id, message: null };
        if (policy.refreshPolicy === "automatic") {
          void this.refreshAccountUsage(saved, { force: true }).catch(() => undefined);
        }
      } catch (error) {
        active.view = { ...active.view, step: "failed", message: describe(error) };
        if (!active.targetAccountId && active.home) await removeHome(active.home).catch(() => undefined);
      }
    });

    return active.view;
  }

  async submitCode(loginId: string, code: string): Promise<void> {
    const active = this.logins.get(loginId);
    if (!active?.handle) throw new Error("Sign-in session not found.");
    await active.handle.submitCode(code);
  }

  async cancelLogin(loginId: string): Promise<void> {
    const active = this.logins.get(loginId);
    if (!active) return;
    active.view = { ...active.view, step: "canceled", message: "Sign-in was canceled." };
    active.handle?.cancel();
    if (!active.targetAccountId && active.home) await removeHome(active.home).catch(() => undefined);
  }

  async rename(accountId: string, label: string): Promise<void> {
    await this.store.update((draft) => {
      const account = findAccount(draft, accountId);
      if (!account) throw new Error("Account not found.");
      account.label = label.trim();
      account.autoLabel = false;
    });
  }

  async remove(paseo: PaseoApi, accountId: string): Promise<{ ok: true; movedAgents: number }> {
    this.attach(paseo);
    let homeToDelete: string | null = null;
    let movedAgents = 0;
    await this.store.update((draft) => {
      const account = findAccount(draft, accountId);
      if (!account) throw new Error("Account not found.");
      if (account.kind === "main") throw new Error("The main CLI login cannot be removed; sign out instead.");
      homeToDelete = account.home;
      draft.accounts = draft.accounts.filter((entry) => entry.id !== accountId);
      draft.folders = draft.folders.filter((rule) => rule.accountId !== accountId);
      if (draft.defaults[account.family] === accountId) draft.defaults[account.family] = null;
      for (const [agentId, binding] of Object.entries(draft.bindings)) {
        if (binding.accountId === accountId) {
          delete draft.bindings[agentId];
          movedAgents += 1;
        }
      }
    });
    this.usage.delete(accountId);
    if (homeToDelete) await removeHome(homeToDelete).catch(() => undefined);
    return { ok: true, movedAgents };
  }

  async signOut(paseo: PaseoApi, accountId: string): Promise<{ ok: true; movedAgents: number }> {
    this.attach(paseo);
    const state = await this.store.read();
    const account = findAccount(state, accountId);
    if (!account) throw new Error("Account not found.");
    await this.adapters[account.family].logout(account.home);
    let movedAgents = 0;
    await this.store.update((draft) => {
      const target = findAccount(draft, accountId);
      if (target) target.signedIn = false;
      for (const [agentId, binding] of Object.entries(draft.bindings)) {
        if (binding.accountId === accountId) {
          delete draft.bindings[agentId];
          movedAgents += 1;
        }
      }
    });
    this.usage.delete(accountId);
    return { ok: true, movedAgents };
  }

  async clearLimitState(accountId: string): Promise<void> {
    await this.store.update((draft) => {
      const account = findAccount(draft, accountId);
      if (!account) throw new Error("Account not found.");
      account.limitedUntil = null;
      account.limitKind = null;
      account.limitedAt = null;
    });
  }

  async redeem(paseo: PaseoApi, accountId: string, agentId?: string): Promise<RedeemResult> {
    this.attach(paseo);
    const state = await this.store.read();
    const account = findAccount(state, accountId);
    if (!account) throw new Error("Account not found.");
    const reply = await this.adapters[account.family].redeemReset(account.home);
    let continued = false;
    if (reply.outcome === "reset") {
      await this.clearLimitState(account.id);
      if (agentId) {
        await paseo.agents.ref(agentId).send(this.prefs.continuePrompt).catch(() => undefined);
        continued = true;
      }
    }
    return { ...reply, continued };
  }

  async setDefault(paseo: PaseoApi, accountId: string): Promise<ReopenSummary> {
    this.attach(paseo);
    const state = await this.store.read();
    const account = findAccount(state, accountId);
    if (!account) throw new Error("Account not found.");
    if (!policyOf(account.family).supportsMultiAccount) {
      return { reopened: [], deferred: [], failed: [], continuedIn: null };
    }
    await this.store.update((draft) => {
      draft.defaults[account.family] = account.id;
    });
    if (!this.prefs.moveAgentsOnDefaultChange) {
      return { reopened: [], deferred: [], failed: [], continuedIn: null };
    }
    const { stayed: _stayed, ...summary } = await this.reconcileFamilyAgents(paseo, account.family, "default");
    return summary;
  }

  async setPriority(accountId: string, priority: AccountPriority): Promise<void> {
    await this.store.update((draft) => {
      const account = findAccount(draft, accountId);
      if (!account) throw new Error("Account not found.");
      account.priority = priority;
    });
  }

  async upsertProjectGroup(input: { id?: string; name: string; projectPaths?: string[] }): Promise<{ id: string }> {
    const normalizedPaths = [...new Set((input.projectPaths ?? []).map((p) => normalizeFolder(p)))];
    const { result } = await this.store.update((draft) => {
      const id = input.id
        ? draft.projectGroups.find((g) => g.id === input.id)?.id ?? input.id
        : `grp_${randomUUID().slice(0, 8)}`;
      // Ensure single-project ownership: strip newly claimed paths from all other projects.
      for (const group of draft.projectGroups) {
        if (group.id === id) continue;
        group.projectPaths = group.projectPaths.filter(
          (existingPath) => !normalizedPaths.some((claimed) => sameWorkspacePath(existingPath, claimed)),
        );
      }
      const existing = draft.projectGroups.find((g) => g.id === id);
      if (existing) {
        existing.name = input.name.trim();
        existing.projectPaths = normalizedPaths;
        return existing.id;
      }
      draft.projectGroups.push({ id, name: input.name.trim(), projectPaths: normalizedPaths });
      return id;
    });
    return { id: result };
  }

  async removeProjectGroup(groupId: string): Promise<void> {
    await this.store.update((draft) => {
      draft.projectGroups = draft.projectGroups.filter((g) => g.id !== groupId);
    });
  }

  async assignWorkspaceProject(input: {
    path: string;
    workspaceId?: string | null;
    projectId: string | null;
    label?: string | null;
  }): Promise<void> {
    const normalized = normalizeFolder(input.path);
    await this.store.update((draft) => {
      for (const group of draft.projectGroups) {
        group.projectPaths = group.projectPaths.filter((p) => !sameWorkspacePath(p, normalized));
      }
      if (input.projectId !== null) {
        const target = draft.projectGroups.find((g) => g.id === input.projectId);
        if (!target) throw new Error("Project not found.");
        target.projectPaths.push(normalized);
      }
      const existingRule = draft.workspaceSettings.find(
        (r) => (input.workspaceId && r.workspaceId === input.workspaceId) || sameWorkspacePath(r.path, normalized),
      );
      if (!existingRule) {
        draft.workspaceSettings.push({
          path: normalized,
          workspaceId: input.workspaceId ?? null,
          collectUsage: true,
          label: input.label ?? null,
        });
      } else {
        if (!existingRule.workspaceId && input.workspaceId) existingRule.workspaceId = input.workspaceId;
        if (!existingRule.label && input.label) existingRule.label = input.label;
      }
    });
  }

  async setWorkspaceCollection(input: {
    path: string;
    workspaceId?: string | null;
    collectUsage: boolean;
    label?: string | null;
  }): Promise<void> {
    const normalized = normalizeFolder(input.path);
    await this.store.update((draft) => {
      const existing = draft.workspaceSettings.find(
        (r) => (input.workspaceId && r.workspaceId === input.workspaceId) || sameWorkspacePath(r.path, normalized),
      );
      if (existing) {
        existing.path = normalized;
        existing.collectUsage = input.collectUsage;
        if (input.workspaceId !== undefined) existing.workspaceId = input.workspaceId ?? existing.workspaceId;
        if (input.label !== undefined && input.label !== null) existing.label = input.label;
      } else {
        draft.workspaceSettings.push({
          path: normalized,
          workspaceId: input.workspaceId ?? null,
          collectUsage: input.collectUsage,
          label: input.label ?? null,
        });
      }
    });
    if (!input.collectUsage) {
      await this.timeTracker.discardInFlightMatching({ path: normalized, workspaceId: input.workspaceId ?? null });
    }
  }

  async removeWorkspaceRule(path: string): Promise<void> {
    const normalized = normalizeFolder(path);
    await this.store.update((draft) => {
      draft.workspaceSettings = draft.workspaceSettings.filter((r) => !sameWorkspacePath(r.path, normalized));
      for (const group of draft.projectGroups) {
        group.projectPaths = group.projectPaths.filter((p) => !sameWorkspacePath(p, normalized));
      }
    });
  }

  async setFolders(paseo: PaseoApi, accountId: string, paths: string[]): Promise<ReopenSummary> {
    this.attach(paseo);
    const state = await this.store.read();
    const account = findAccount(state, accountId);
    if (!account) throw new Error("Account not found.");
    if (!policyOf(account.family).supportsFolderPinning) {
      throw new Error(`${FAMILY_LABEL[account.family]} does not support per-folder account pinning.`);
    }
    const normalized = [...new Set(paths.map((p) => normalizeFolder(p)))];
    await this.store.update((draft) => {
      draft.folders = draft.folders.filter((rule) => rule.accountId !== accountId);
      for (const path of normalized) draft.folders.push({ path, accountId });
    });
    const { stayed: _stayed, ...summary } = await this.reconcileFamilyAgents(paseo, account.family, "folder");
    return summary;
  }

  async setAccountEnabled(paseo: PaseoApi, accountId: string, enabled: boolean): Promise<ReopenSummary & { stayed: number }> {
    this.attach(paseo);
    const { result: family } = await this.store.update((draft) => {
      const account = findAccount(draft, accountId);
      if (!account) throw new Error("Account not found.");
      account.disabled = !enabled;
      return account.family;
    });
    return this.reconcileFamilyAgents(paseo, family, enabled ? "enabled" : "disabled");
  }

  /**
   * Moves open agents of `family` whose effective account changed after a default, folder rule, or
   * account enable/disable update. Portable idle agents reopen immediately; running ones defer to
   * turn end; non-portable threads (Codex) stay pinned on their original account (`stayed`).
   */
  private async reconcileFamilyAgents(
    paseo: PaseoApi,
    family: Family,
    reason: "default" | "folder" | "enabled" | "disabled",
  ): Promise<ReopenSummary & { stayed: number }> {
    const summary: ReopenSummary & { stayed: number } = {
      reopened: [],
      deferred: [],
      failed: [],
      continuedIn: null,
      stayed: 0,
    };
    const adapter = this.adapters[family];
    const state = await this.store.read();
    const providers = await this.families.resolve(paseo);
    const listedAgents = await paseo.agents
      .list({ page: { limit: 200 } })
      .then((r) => r.entries.map((entry) => entry.agent))
      .catch(() => []);
    const now = Date.now();

    for (const agent of listedAgents) {
      if (agent.status === "closed") continue;
      if (providers[agent.provider] !== family) continue;
      const currentSessionId = state.sessions[agent.id]?.accountId;
      const decision = chooseAccount(state, {
        agentId: agent.id,
        family,
        cwd: agent.cwd,
        reason: "refresh",
        now,
        autoSwitch: this.prefs.autoSwitch,
        balanceNewAgents: false,
        portable: adapter.portable,
        usageOf: (id) => this.usage.get(id),
        pick: { spendExtraUsage: this.prefs.spendExtraUsage, pacing: this.prefs.pacing },
      });
      if (!decision || !currentSessionId || decision.account.id === currentSessionId) continue;

      if (!adapter.portable) {
        summary.stayed += 1;
        continue;
      }
      if (agent.status === "running") {
        this.deferred.set(agent.id, { accountId: decision.account.id, reason });
        summary.deferred.push(agent.id);
        continue;
      }
      const reopened = await this.reopener.reopen(agent.id);
      if (reopened.ok) {
        summary.reopened.push(agent.id);
        const fromAcc = findAccount(state, currentSessionId);
        await this.activity
          .add(agent.id, agent.title ?? null, {
            family,
            from: fromAcc?.label ?? null,
            to: decision.account.label,
            reason,
            resetsAt: null,
            continued: false,
            continuedIn: null,
            toFamily: null,
            outcome: "switched",
            detail: null,
            at: new Date(now).toISOString(),
          })
          .catch(() => undefined);
      } else {
        summary.failed.push({ agentId: agent.id, error: reopened.error });
      }
    }
    return summary;
  }

  async setAgentAccount(paseo: PaseoApi, agentId: string, accountId: string | null): Promise<ReopenSummary> {
    this.attach(paseo);
    const summary: ReopenSummary = { reopened: [], deferred: [], failed: [], continuedIn: null };
    const refreshed = await paseo.agents.ref(agentId).refresh().catch(() => null);
    const agent = refreshed?.agent;
    const providers = await this.families.resolve(paseo);
    const family = agent ? providers[agent.provider] : undefined;
    if (family && !policyOf(family).supportsMultiAccount) {
      throw new Error(policyOf(family).policyNote ?? `${FAMILY_LABEL[family]} supports only a single login.`);
    }

    if (accountId === null) {
      await this.store.update((draft) => {
        delete draft.bindings[agentId];
      });
      return summary;
    }

    const state = await this.store.read();
    const account = findAccount(state, accountId);
    if (!account) throw new Error("Account not found.");
    const adapter = this.adapters[account.family];

    if (agent && agent.status === "running") {
      this.deferred.set(agentId, { accountId: account.id, reason: "manual" });
      summary.deferred.push(agentId);
      return summary;
    }

    if (adapter.portable) {
      await this.store.update((draft) => {
        draft.bindings[agentId] = { accountId: account.id, source: "user", at: new Date().toISOString() };
      });
      const result = await this.reopener.reopen(agentId);
      if (result.ok) summary.reopened.push(agentId);
      else summary.failed.push({ agentId, error: result.error });
    } else {
      const sourceAccountId = state.sessions[agentId]?.accountId ?? state.bindings[agentId]?.accountId ?? null;
      const continuation = await this.continueWithReuse({
        paseo,
        sourceAgentId: agentId,
        sourceAccountId,
        sourceProvider: agent?.provider ?? paseoProviderId(account.family),
        targetAccountId: account.id,
        why: `switching to ${account.label}`,
        previous: FAMILY_LABEL[account.family],
        bind: async (newId) => {
          await this.store.update((draft) => {
            draft.bindings[newId] = { accountId: account.id, source: "user", at: new Date().toISOString() };
          });
        },
      });
      summary.continuedIn = { agentId: continuation.agentId, title: continuation.title };
    }
    return summary;
  }

  async setAgentsAccount(
    paseo: PaseoApi,
    agentIds: string[],
    accountId: string | null,
  ): Promise<ReopenSummary & { skipped: Array<{ agentId: string; reason: string }> }> {
    const out: ReopenSummary & { skipped: Array<{ agentId: string; reason: string }> } = {
      reopened: [],
      deferred: [],
      failed: [],
      continuedIn: null,
      skipped: [],
    };
    for (const agentId of agentIds) {
      try {
        const res = await this.setAgentAccount(paseo, agentId, accountId);
        out.reopened.push(...res.reopened);
        out.deferred.push(...res.deferred);
        out.failed.push(...res.failed);
      } catch (error) {
        out.skipped.push({ agentId, reason: describe(error) });
      }
    }
    return out;
  }

  async forkAgent(paseo: PaseoApi, agentId: string, to?: string): Promise<{ agentId: string; title: string }> {
    this.attach(paseo);
    const refreshed = await paseo.agents.ref(agentId).refresh();
    const source = refreshed?.agent;
    if (!source) throw new Error("Agent not found.");
    const providers = await this.families.resolve(paseo);
    const sourceFamily = providers[source.provider];
    const targetFamily = to
      ? (FamilySchema.safeParse(to).data ?? (to === "antigravity" ? "agy" : undefined))
      : sourceFamily
        ? fallbackFamilies(sourceFamily, this.prefs.fallbackOrder)[0]
        : (this.prefs.fallbackOrder[0] ?? "claude");
    const targetProvider = targetFamily ? paseoProviderId(targetFamily) : (to ?? "claude");
    const targetLabel = targetFamily ? FAMILY_LABEL[targetFamily] : familyLabel(targetProvider);

    const state = await this.store.read();
    const targetAccount = targetFamily
      ? mostAvailable(state, targetFamily, (id) => this.usage.get(id), Date.now()) ?? defaultAccount(state, targetFamily)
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
        await this.store.update((draft) => {
          draft.bindings[newId] = { accountId: targetAccount.id, source: "user", at: new Date().toISOString() };
        });
      },
    });
    return { agentId: continuation.agentId, title: continuation.title };
  }

  private async continueWithReuse(input: {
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
  }) {
    const state = await this.store.read();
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
    await this.store.update((draft) => {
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

  // ------------------------------------------------------------------ Project Time Tracking RPCs

  private async projectGroups(): Promise<StoredState["projectGroups"]> {
    const state = await this.store.read();
    return state.projectGroups;
  }

  async timeReport(filter: TimeFilter): Promise<TimeReport> {
    const projectGroups = await this.projectGroups();
    const extraRecords = this.prefs.syncEnabled ? await this.syncClient.getRemoteTurns() : undefined;
    return this.timeTracker.report(filter, {
      defaultIncludeBackground: this.prefs.includeBackgroundAgents,
      projectGroups,
      extraRecords,
    });
  }

  async exportTime(input: {
    filter: TimeFilter;
    format: TimeExportFormat;
    granularity: TimeExportGranularity;
    saveToDisk: boolean;
  }): Promise<TimeExportResult> {
    const nowMs = Date.now();
    const projectGroups = await this.projectGroups();
    const extraRecords = this.prefs.syncEnabled ? await this.syncClient.getRemoteTurns() : undefined;
    const localRecords = await this.timeTracker.loadRecords(input.filter, nowMs);
    const allRecords = extraRecords?.length ? mergeRemoteTurnRecords(localRecords, extraRecords) : localRecords;
    const report = await this.timeTracker.report(input.filter, {
      nowMs,
      defaultIncludeBackground: this.prefs.includeBackgroundAgents,
      projectGroups,
      extraRecords,
    });
    const { matched } = filterTurnRecords(
      allRecords,
      input.filter,
      nowMs,
      report.timeZone,
      this.prefs.includeBackgroundAgents,
      projectGroups,
    );
    return buildTimeExport({
      report,
      records: matched,
      format: input.format,
      granularity: input.granularity,
      saveToDisk: input.saveToDisk,
    });
  }

  async sendTimeReportWebhook(input: { filter: TimeFilter; url?: string }): Promise<{ ok: true }> {
    const targetUrl = (input.url ?? this.prefs.alertUrl).trim();
    if (!targetUrl) throw new Error("Configure an alert webhook URL in Preferences first.");
    const report = await this.timeReport(input.filter);
    const { content } = formatTimeMarkdown(report);
    const rangeLabel = report.range.from && report.range.to ? `${report.range.from}..${report.range.to}` : report.range.preset;
    await sendAlert(targetUrl, `Project Time Report (${rangeLabel})`, content);
    return { ok: true };
  }

  // ------------------------------------------------------------------ Internal upkeep

  private async ensureFamily(family: Family): Promise<void> {
    const adapter = this.adapters[family];
    const availability = await adapter.available().catch((error: unknown) => ({ ok: false, detail: describe(error) }));
    this.availability.set(family, { ...availability, at: Date.now() });
    if (!availability.ok) return;
    const identity = await adapter.identity(null).catch(() => null);
    this.identityCheckedAt.set(MAIN_ACCOUNT_ID[family], Date.now());
    await this.store.update((draft) => {
      let main = findAccount(draft, MAIN_ACCOUNT_ID[family]);
      if (!main) {
        main = newAccount({
          id: MAIN_ACCOUNT_ID[family],
          family,
          kind: "main",
          home: null,
          ...(family === "agy" ? { label: "Antigravity CLI" } : {}),
        });
        draft.accounts.push(main);
      }
      if (identity) applyIdentity(main, identity);
    });
  }

  private async commitSignedInAccount(
    family: Family,
    targetAccountId: string | null,
    home: string | null,
    identity: Identity,
  ): Promise<StoredAccount> {
    const { result } = await this.store.update((draft) => {
      if (identity.identity) {
        const dup = draft.accounts.find((a) => a.family === family && a.identity === identity.identity && a.id !== targetAccountId);
        if (dup) throw new Error(`Already signed in as "${dup.label}".`);
      }
      let account = targetAccountId ? findAccount(draft, targetAccountId) : undefined;
      if (!account) {
        const count = accountsOf(draft, family).length + 1;
        account = newAccount({
          id: `${family}-${randomUUID().slice(0, 8)}`,
          family,
          kind: "managed",
          home,
          label: identity.email ?? `${FAMILY_LABEL[family]} #${count}`,
        });
        draft.accounts.push(account);
      }
      applyIdentity(account, identity);
      account.signedIn = true;
      return account;
    });
    return result;
  }

  private effectiveSyncToken(targetUrl: string): string {
    const tok = this.prefs.syncApiToken.trim();
    if (!tok) return "";
    const targetOrigin = syncServerOrigin(targetUrl);
    if (!targetOrigin) return "";
    const boundOrigin = syncServerOrigin(this.prefs.syncApiTokenOrigin) ?? this.prefsSyncTokenOrigin;
    return boundOrigin === targetOrigin ? tok : "";
  }

  async testSyncConnection(url: string, apiToken?: string): Promise<SyncTestResult> {
    const token = apiToken !== undefined ? apiToken.trim() : this.effectiveSyncToken(url);
    return this.syncClient.testConnection({ url, token });
  }

  async syncNow(): Promise<SyncRunResult> {
    if (!this.prefs.syncEnabled) {
      throw new Error("Multi-device sync is disabled in Preferences.");
    }
    const url = this.prefs.syncUrl.trim();
    const token = this.effectiveSyncToken(url);
    if (!url || !token) {
      throw new Error("Configure a valid Pulse Sync server URL and API token first.");
    }
    const state = await this.store.read();
    const localTurns = await this.timeTracker.loadRecords({ preset: "all" });
    return this.syncClient.syncNow({
      url,
      token,
      deviceLabel: this.prefs.syncDeviceLabel,
      privacyMode: this.prefs.syncPrivacyMode as SyncPrivacyMode,
      localTurns,
      projectGroups: state.projectGroups,
      workspaceSettings: state.workspaceSettings,
    });
  }

  private async tick(): Promise<void> {
    if (this.stopped) return;
    if (
      this.prefs.syncEnabled &&
      this.prefs.syncUrl.trim() &&
      this.effectiveSyncToken(this.prefs.syncUrl) &&
      Date.now() - this.lastAutoSyncAt >= 5 * 60_000
    ) {
      this.lastAutoSyncAt = Date.now();
      void this.syncNow().catch(() => undefined);
    }
    if (this.prefs.agyAutoRefresh) {
      void this.maybeAutoRefreshAgy(Date.now()).catch(() => undefined);
    }
    if (this.prefs.operatingMode === "opencodex") return;
    const state = await this.store.read();
    const now = Date.now();
    for (const account of state.accounts) {
      if (this.stopped || !account.signedIn) continue;
      // Strict policy compliance: manual-only families (agy) are NEVER polled in background upkeep.
      if (policyOf(account.family).refreshPolicy === "manual") continue;
      const last = this.lastUsageAttempt.get(account.id) ?? 0;
      if (now - last >= AUTO_USAGE_MS) {
        await this.refreshAccountUsage(account).catch(() => undefined);
      }
      const lastId = this.identityCheckedAt.get(account.id) ?? 0;
      if (now - lastId >= IDENTITY_MS) {
        this.identityCheckedAt.set(account.id, now);
        const identity = await this.adapters[account.family].identity(account.home).catch(() => null);
        if (identity) {
          await this.store.update((draft) => {
            const target = findAccount(draft, account.id);
            if (target) applyIdentity(target, identity);
          });
        }
      }
    }
  }

  /** Opt-in 30-minute Antigravity quota refresh (runs alongside manual Refresh when `prefs.agyAutoRefresh` is true). */
  async maybeAutoRefreshAgy(nowMs: number = Date.now()): Promise<boolean> {
    if (this.stopped || !this.prefs.agyAutoRefresh) return false;
    const lastAt = Math.max(this.lastAgyAutoRefreshAt, this.lastUsageAttempt.get(MAIN_ACCOUNT_ID.agy) ?? 0);
    if (lastAt > 0 && nowMs - lastAt < AGY_AUTO_REFRESH_MS) {
      return false;
    }
    if (this.agyAutoInflight) return this.agyAutoInflight;

    const task = (async () => {
      await this.ensureFamily("agy");
      const state = await this.store.read();
      const account = findAccount(state, MAIN_ACCOUNT_ID.agy);
      if (!account || !account.signedIn) return false;
      this.lastAgyAutoRefreshAt = nowMs;
      return this.refreshAccountUsage(account, { force: true, manual: true, nowMs });
    })().finally(() => {
      if (this.agyAutoInflight === task) {
        this.agyAutoInflight = null;
      }
    });
    this.agyAutoInflight = task;
    return task;
  }

  private async refreshAccountUsage(
    account: StoredAccount,
    options: { force?: boolean; manual?: boolean; renewLogin?: boolean; nowMs?: number } = {},
  ): Promise<boolean> {
    const adapter = this.adapters[account.family];
    const now = options.nowMs ?? Date.now();
    const retryAt = this.retryAfter.get(account.id) ?? 0;
    if (retryAt > now) return false;

    const last = this.lastUsageAttempt.get(account.id) ?? 0;
    const minSpacing = options.force ? adapter.usageSpacingMs : Math.max(adapter.usageSpacingMs, AUTO_USAGE_MS);
    if (now - last < minSpacing) return false;

    this.lastUsageAttempt.set(account.id, now);
    const read = await adapter.usage(account.home, { renewLogin: options.renewLogin, manual: options.manual });
    if (read.retryAt) this.retryAfter.set(account.id, read.retryAt);
    if (read.signedOut) {
      await this.store.update((draft) => {
        const target = findAccount(draft, account.id);
        if (target) target.signedIn = false;
      });
    }
    const merged = mergeUsage(this.usage.get(account.id), read);
    this.usage.set(account.id, merged);
    if (recordHistory(this.history, account.id, merged, now)) {
      void saveHistory(this.history).catch(() => undefined);
    }
    this.scheduleUsageSave();

    // Clear expired window limit automatically once usage reports room again.
    if (account.limitKind === "window" && isLimited(account, now)) {
      const peak = peakUsage(merged.windows);
      if (peak && peak.usedPercent < 98) await this.clearLimitState(account.id).catch(() => undefined);
    }
    return true;
  }

  private scheduleUsageSave(): void {
    if (this.usageSave) return;
    this.usageSave = setTimeout(() => {
      this.usageSave = null;
      void saveReadings(this.usage).catch(() => undefined);
    }, 3_000);
    this.usageSave.unref?.();
  }

  private async readRecentTimeline(paseo: PaseoApi, agentId: string): Promise<readonly AgentTimelineItem[]> {
    try {
      const page = await paseo.agents.ref(agentId).timeline.refetch({ direction: "tail", limit: 30 });
      return page.entries.map((entry) => entry.item);
    } catch {
      return [];
    }
  }

  private async finishDeferred(paseo: PaseoApi, agentId: string, family: Family): Promise<void> {
    const pending = this.deferred.get(agentId);
    this.deferred.delete(agentId);
    if (!pending) return;
    const state = await this.store.read();
    const account = findAccount(state, pending.accountId);
    if (!account || account.family !== family) return;
    await this.setAgentAccount(paseo, agentId, account.id).catch(() => undefined);
  }

  private async recordSwitchRow(paseo: PaseoApi, agent: PluginHookAgent, row: SwitchRow): Promise<void> {
    await this.activity.add(agent.id, agent.title, row).catch(() => undefined);
    await paseo.agents
      .ref(agent.id)
      .timeline.append({ id: randomUUID(), type: "plugin", kind: SWITCH_ROW_KIND, version: SWITCH_ROW_VERSION, data: row })
      .catch(() => undefined);
  }

  private effectivePreferenceApiKey(targetUrl: string): string {
    const key = this.prefs.opencodexApiKey.trim();
    if (!key) return "";
    const targetOrigin = openCodexGatewayOrigin(targetUrl);
    if (!targetOrigin) return "";
    const boundOrigin = openCodexGatewayOrigin(this.prefs.opencodexApiKeyOrigin) ?? this.prefsKeyOrigin;
    return boundOrigin === targetOrigin ? key : "";
  }

  private resolveOpenCodexGateway(state: StoredState): { profileId: string | null; url: string; apiKey: string } {
    if (state.activeOpencodexProfileId) {
      const found = state.opencodexProfiles.find((p) => p.id === state.activeOpencodexProfileId);
      if (found) {
        return {
          profileId: found.id,
          url: found.url.trim(),
          apiKey: resolveBoundOpenCodexApiKey({
            targetUrl: found.url,
            key: found.apiKey,
            keyOrigin: found.apiKeyOrigin,
            fallbackUrl: found.url,
          }),
        };
      }
    }
    const url = this.prefs.opencodexUrl.trim();
    return {
      profileId: null,
      url,
      apiKey: this.effectivePreferenceApiKey(url),
    };
  }

  private resolveOpenCodexConnection(state: StoredState): OpenCodexConnectionMode {
    const gw = this.resolveOpenCodexGateway(state);
    return resolveOpenCodexConnectionMode(this.prefs.opencodexConnection, Boolean(gw.url));
  }

  async testOpenCodexGateway(
    url: string,
    apiKey?: string,
    profileId?: string,
  ): Promise<{ ok: true; modelCount: number; models: OpenCodexModelItem[] }> {
    const normalized = normalizeOpenCodexUrl(url);
    let key: string;
    if (apiKey !== undefined) {
      key = apiKey.trim();
    } else if (profileId) {
      const state = await this.store.read();
      const profile = state.opencodexProfiles.find((p) => p.id === profileId);
      if (!profile) throw new Error("OpenCodex profile not found.");
      if (openCodexGatewayOrigin(profile.url) !== normalized.origin) {
        throw new Error("Gateway URL origin does not match the selected OpenCodex profile.");
      }
      key = resolveBoundOpenCodexApiKey({
        targetUrl: normalized.root,
        key: profile.apiKey,
        keyOrigin: profile.apiKeyOrigin,
        fallbackUrl: profile.url,
      });
    } else {
      key = this.effectivePreferenceApiKey(normalized.root);
    }
    const models = await fetchOpenCodexModels(normalized.root, key || undefined, this.fetchImpl);
    this.opencodexModels = models;
    return { ok: true, modelCount: models.length, models };
  }

  async upsertOpenCodexProfile(input: {
    id?: string;
    name: string;
    url: string;
    apiKey?: string;
    activate?: boolean;
  }): Promise<{ profile: OpenCodexProfile }> {
    const cleanName = input.name.trim();
    if (!cleanName) throw new Error("Profile name is required.");
    const normalized = normalizeOpenCodexUrl(input.url);
    const { result: stored } = await this.store.update((draft) => {
      const existing = input.id ? draft.opencodexProfiles.find((p) => p.id === input.id) : undefined;
      if (existing) {
        const prevOrigin = openCodexGatewayOrigin(existing.apiKeyOrigin ?? existing.url);
        existing.name = cleanName;
        existing.url = normalized.root;
        if (input.apiKey !== undefined) {
          existing.apiKey = input.apiKey.trim();
          existing.apiKeyOrigin = existing.apiKey ? normalized.origin : undefined;
        } else if (prevOrigin !== normalized.origin) {
          existing.apiKey = "";
          existing.apiKeyOrigin = undefined;
        } else {
          existing.apiKeyOrigin = existing.apiKey.trim() ? normalized.origin : undefined;
        }
        if (input.activate) draft.activeOpencodexProfileId = existing.id;
        return existing;
      }
      const resolvedKey =
        input.apiKey !== undefined ? input.apiKey.trim() : this.effectivePreferenceApiKey(normalized.root);
      const created = {
        id: `ocx-${randomUUID().slice(0, 8)}`,
        name: cleanName,
        url: normalized.root,
        apiKey: resolvedKey,
        ...(resolvedKey ? { apiKeyOrigin: normalized.origin } : {}),
      };
      draft.opencodexProfiles.push(created);
      if (input.activate !== false) draft.activeOpencodexProfileId = created.id;
      return created;
    });
    this.opencodexModels = [];
    this.opencodexStatus = null;
    this.opencodexTelemetry = null;
    return {
      profile: {
        id: stored.id,
        name: stored.name,
        url: stored.url,
        hasApiKey: Boolean(
          resolveBoundOpenCodexApiKey({
            targetUrl: stored.url,
            key: stored.apiKey,
            keyOrigin: stored.apiKeyOrigin,
            fallbackUrl: stored.url,
          }),
        ),
      },
    };
  }

  async removeOpenCodexProfile(profileId: string): Promise<void> {
    await this.store.update((draft) => {
      draft.opencodexProfiles = draft.opencodexProfiles.filter((p) => p.id !== profileId);
      if (draft.activeOpencodexProfileId === profileId) {
        draft.activeOpencodexProfileId = null;
      }
    });
    this.opencodexModels = [];
    this.opencodexStatus = null;
    this.opencodexTelemetry = null;
  }

  async setActiveOpenCodexProfile(profileId: string | null): Promise<void> {
    await this.store.update((draft) => {
      if (profileId === null) {
        draft.activeOpencodexProfileId = null;
        return;
      }
      const found = draft.opencodexProfiles.find((p) => p.id === profileId);
      if (!found) throw new Error("OpenCodex profile not found.");
      draft.activeOpencodexProfileId = found.id;
    });
    this.opencodexModels = [];
    this.opencodexStatus = null;
    this.opencodexTelemetry = null;
  }

  async refreshOpenCodexTelemetry(
    range: OpenCodexRange = this.opencodexTelemetryRange,
  ): Promise<{ summary: OpenCodexTelemetrySummary | null; models: OpenCodexModelItem[] }> {
    this.opencodexTelemetryRange = range;
    const state = await this.store.read();
    const connection = this.resolveOpenCodexConnection(state);
    const gw = this.resolveOpenCodexGateway(state);
    if (connection === "gateway") {
      let remoteSummary: OpenCodexTelemetrySummary | null = null;
      if (gw.url) {
        try {
          this.opencodexModels = await fetchOpenCodexModels(gw.url, gw.apiKey, this.fetchImpl);
        } catch {
          // Keep previously cached models or empty list when gateway is unreachable.
        }
        remoteSummary = await fetchOpenCodexUsage(gw.url, gw.apiKey, range, this.fetchImpl);
      }
      this.opencodexTelemetry = { at: Date.now(), summary: remoteSummary };
      return { summary: remoteSummary, models: this.opencodexModels };
    }
    const localPromise = readLocalOpenCodexTelemetry(range).catch(() => null);
    if (this.prefs.operatingMode === "opencodex") {
      const { command, env } = this.cliManager.resolveToolExecution("ocx");
      const [local, cliSummary] = await Promise.all([
        localPromise,
        fetchLocalOpenCodexCliUsage({
          command,
          env,
          range,
          ...(this.cliRunner ? { runner: this.cliRunner } : {}),
        }).catch(() => null),
      ]);
      const summary = mergeLocalOpenCodexTelemetry(cliSummary, local?.summary ?? null);
      this.opencodexTelemetry = { at: Date.now(), summary };
      return { summary, models: this.opencodexModels };
    }
    const local = await localPromise;
    const summary = local?.summary ?? null;
    this.opencodexTelemetry = { at: Date.now(), summary };
    return { summary, models: this.opencodexModels };
  }

  async refreshOpenCodexStatus(forceRefresh = false): Promise<OpenCodexRuntimeStatus> {
    if (!forceRefresh && this.opencodexStatusInflight) {
      return this.opencodexStatusInflight;
    }
    const task = (async () => {
      const state = await this.store.read();
      const connection = this.resolveOpenCodexConnection(state);
      if (connection === "gateway") {
        const gw = this.resolveOpenCodexGateway(state);
        if (!gw.url) {
          const empty = mergeRemoteOpenCodexRuntimeStatus({
            url: "",
            reachable: false,
            error: null,
          });
          this.opencodexStatus = { at: Date.now(), status: empty };
          return empty;
        }
        const probed = await probeRemoteOpenCodexGateway({
          url: gw.url,
          apiKey: gw.apiKey,
          fetchImpl: this.fetchImpl,
        });
        if (probed.models !== null) {
          this.opencodexModels = probed.models;
        }
        this.opencodexStatus = { at: Date.now(), status: probed.status };
        return probed.status;
      }

      const { command, env } = this.cliManager.resolveToolExecution("ocx");
      const status = await probeOpenCodexRuntime({
        command,
        env,
        refresh: forceRefresh,
        ...(this.cliRunner ? { runner: this.cliRunner } : {}),
      });
      this.opencodexStatus = { at: Date.now(), status };
      return status;
    })().finally(() => {
      if (this.opencodexStatusInflight === task) {
        this.opencodexStatusInflight = null;
      }
    });
    this.opencodexStatusInflight = task;
    return task;
  }

  async scanCliTools(): Promise<CliEnvironmentSummary> {
    const summary = await this.cliManager.scan({ forceUpdateCheck: true });
    await Promise.all(FAMILIES.map((family) => this.ensureFamily(family)));
    return summary;
  }

  async linkCliPath(toolId: CliToolId, resolvedPath: string | null): Promise<CliEnvironmentSummary> {
    return this.cliManager.linkPath(toolId, resolvedPath);
  }

  async startCliInstall(toolId: CliToolId, method: CliInstallMethodId): Promise<CliInstallJob> {
    return this.cliManager.startInstall(toolId, method);
  }

  async startCliUpdate(toolId: CliToolId, method: CliInstallMethodId): Promise<CliInstallJob> {
    return this.cliManager.startUpdate(toolId, method);
  }

  cancelCliInstall(jobId: string): boolean {
    return this.cliManager.cancelInstall(jobId);
  }

  private async legacyConflictWarning(): Promise<string | null> {
    if (this.conflictCache && Date.now() - this.conflictCache.at < 30_000) return this.conflictCache.warning;
    const warning = await checkLegacyPluginConflict();
    this.conflictCache = { at: Date.now(), warning };
    return warning;
  }

  private async notifyAlert(
    title: string,
    message: string,
    options: { key?: string; open?: PluginNotificationOpenTarget } = {},
  ): Promise<void> {
    if (this.prefs.nativeNotifications && this.notifications) {
      await this.notifications
        .send({
          title,
          body: message,
          key: options.key,
          open: options.open ?? { type: "screen", screenId: "pulse" },
        })
        .catch((error: unknown) => {
          console.warn("[paseo-pulse] native notification failed:", describe(error));
        });
    }
    const url = this.prefs.alertUrl.trim();
    if (!url) return;
    await sendAlert(url, title, message).catch((error: unknown) => {
      console.warn("[paseo-pulse] alert webhook failed:", describe(error));
    });
  }
}

function openCodexEnvPatch(family: Family, url: string, apiKey: string): Record<string, string | null> {
  let normalized: { root: string; v1: string };
  try {
    normalized = normalizeOpenCodexUrl(url);
  } catch {
    return {};
  }
  switch (family) {
    case "claude":
      return {
        ANTHROPIC_BASE_URL: normalized.root,
        ...(apiKey ? { ANTHROPIC_AUTH_TOKEN: apiKey, ANTHROPIC_API_KEY: apiKey } : {}),
      };
    case "codex":
      return {
        OPENAI_BASE_URL: normalized.v1,
        ...(apiKey ? { OPENAI_API_KEY: apiKey } : {}),
      };
    case "grok":
      return {
        OPENAI_BASE_URL: normalized.v1,
        ...(apiKey ? { XAI_API_KEY: apiKey } : {}),
      };
    case "agy":
      // Policy guardrail: never touch Antigravity official CLI login.
      return {};
  }
}

function applyIdentity(account: StoredAccount, identity: Identity): void {
  account.signedIn = identity.signedIn;
  if (identity.email) account.email = identity.email;
  if (identity.plan) account.plan = identity.plan;
  if (identity.organization !== null) account.organization = identity.organization;
  if (identity.identity) account.identity = identity.identity;
  if ((account.autoLabel || account.label === "CLI login") && identity.email) {
    const short = identity.email.split("@")[0]?.trim();
    account.label = short || identity.email;
  }
}
