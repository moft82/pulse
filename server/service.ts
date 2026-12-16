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
import { peakUsage } from "../shared/format";
import {
  ACCOUNT_METADATA_KEY,
  FAMILIES,
  FAMILY_LABEL,
  FamilySchema,
  type AccountPriority,
  type AccountView,
  type AgentRoute,
  type Family,
  type LoginMethod,
  type LoginView,
  SyncPrivacyMode,
  matchOpenCodexProviderKey,
  type StateView,
  type SyncRunResult,
  type SyncTestResult,
  syncServerOrigin,
  type Usage,
} from "../shared/model";
import type { OpenCodexRange } from "../shared/opencodex";
import { policyOf } from "../shared/policy";
import { preferences, type Preferences } from "../shared/preferences";
import type { RedeemResult, ReopenSummary } from "../shared/rpc";
import type { TimeExportFormat, TimeExportGranularity, TimeExportResult, TimeFilter, TimeReport, TurnRecord } from "../shared/time-model";
import {
  buildTelemetryLogsResponse,
  otelEndpointOrigin,
  type OtelTestResult,
  type TelemetryLogsQuery,
  type TelemetryLogsResponse,
} from "../shared/telemetry";
import type { SwitchRow } from "../shared/timeline";
import { ActivityLog } from "./activity";
import { applyEnvPatch, type AgentTimelineItem, type FamilyAdapter, type Identity, type LoginHandle } from "./adapters/adapter";
import { sendAlert } from "./alerts";
import { setLinkedCliPaths } from "./binaries";
import { CliManager } from "./cli-manager";
import { FailoverController } from "./failover-controller";
import { FamilyResolver, paseoProviderId } from "./families";
import { accountForecast, hostTimeZone, hostWhen, loadHistory, record as recordHistory, saveHistory, trend, type History } from "./history";
import { removeHome } from "./homes";
import { importLegacyStateInto, legacyDataDirs, loadLegacyUsageReadings, migratePriorTimeLedgers } from "./legacy-import";
import { canSignInWithBrowser, currentHostInfo } from "./machine";
import type { OpenCodexCliRunner } from "./opencodex";
import { OpenCodexController } from "./opencodex-controller";
import { homesDir, paseoHome, quotaAttributionPath } from "./paths";
import { readJson } from "./json-file";
import {
  computeMachineWindowQuota,
  loadQuotaAttribution,
  openCodexProviderToFamily,
  quotaWindowBounds,
  recordQuotaSnapshot,
  saveQuotaAttribution,
  seedCycleFromHistory,
  summarizeTurnsForWindow,
  type QuotaAttributionMap,
} from "./quota-attribution";
import { Reopener } from "./reopen";
import { chooseAccount, effectiveAccountId, folderAccount, isLimited, mostAvailable, normalizeFolder } from "./routing";
import { StateStore, accountsOf, defaultAccount, findAccount, newAccount, MAIN_ACCOUNT_ID, type StoredAccount, type StoredState } from "./state";
import { buildTimeExport, formatTimeMarkdown } from "./time-export";
import { LocalSessionScanner, mergeLocalSessionTurns } from "./local-session-scanner";
import { ProjectResolver } from "./project-resolver";
import {
  TimeTracker,
  aggregateTimeReport,
  filterTurnRecords,
  matchProjectGroup,
  mergeRemoteTurnRecords,
  summarizeDayAndWeek,
} from "./time-tracker";
import { OtelExporter } from "./otel-exporter";
import { SyncClient, computeSyncAccountKey } from "./sync-client";
import { loadReadings, mergeUsage, saveReadings, showLimit } from "./usage";
import { usageKey, usageReport } from "./usage-source";
import { isWorkspaceUsageEnabled } from "./workspace-policy";
import {
  assignWorkspaceProject,
  buildWorkspaceViews,
  removeProjectGroup,
  removeWorkspaceRule,
  setWorkspaceCollection,
  upsertProjectGroup,
} from "./workspace-service";

type PaseoApi = PluginHandlerContext["paseo"];

const UPKEEP_MS = 60_000;
const AUTO_USAGE_MS = 5 * 60_000;
const IDENTITY_MS = 30 * 60_000;
const DEFAULT_LIMIT_COOLDOWN_MS = 60 * 60_000;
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

function lookbackDaysForFilter(filter: TimeFilter, nowMs: number): number {
  switch (filter.preset) {
    case "today":
    case "week":
    case "7d":
    case "30d":
    case "month":
      return 35;
    case "custom": {
      if (filter.from) {
        const fromMs = Date.parse(`${filter.from}T00:00:00Z`);
        if (Number.isFinite(fromMs)) {
          const days = Math.ceil((nowMs - fromMs) / 86_400_000) + 2;
          return Math.max(35, Math.min(365, days));
        }
      }
      return 90;
    }
    case "all":
    default:
      return 365;
  }
}

export class Service {
  private readonly store: StateStore;
  private readonly families = new FamilyResolver();
  private readonly reopener: Reopener;
  private readonly activity = new ActivityLog();
  private readonly notifications: PluginNotifications | null;
  private readonly projectResolver = new ProjectResolver();
  private readonly localScanner: LocalSessionScanner | null;
  readonly timeTracker: TimeTracker;

  private readonly usage = new Map<string, Usage>();
  private readonly lastUsageAttempt = new Map<string, number>();
  private readonly retryAfter = new Map<string, number>();
  private readonly identityCheckedAt = new Map<string, number>();
  private readonly availability = new Map<Family, { ok: boolean; detail: string | null; at: number }>();
  private readonly logins = new Map<string, ActiveLogin>();
  private readonly deferred = new Map<string, { accountId: string; reason: SwitchRow["reason"] }>();
  private readonly cliManager: CliManager;
  private readonly opencodex: OpenCodexController;
  private readonly failover: FailoverController;

  private linkedCliPaths: Record<string, string> = {};
  private history: History = {};
  private prefs: Preferences = preferences.schema.parse({});
  private paseo: PaseoApi | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private usageSave: ReturnType<typeof setTimeout> | null = null;
  private conflictCache: { at: number; warning: string | null } | null = null;
  private agyAutoInflight: Promise<boolean> | null = null;
  private lastAgyAutoRefreshAt = 0;
  private prefsSyncTokenOrigin: string | null = null;
  private prefsOtelHeadersOrigin: string | null = null;
  private lastAutoSyncAt = 0;
  private readonly syncClient: SyncClient;
  private readonly otelExporter: OtelExporter;
  private readonly quotaAttributionPathFn: (() => string) | null;
  private quotaAttribution: QuotaAttributionMap = {};
  private lastOcxStatusRecordedAt: string | null = null;
  private stopped = false;

  constructor(
    private readonly adapters: Record<Family, FamilyAdapter>,
    options: {
      store?: StateStore;
      timeTracker?: TimeTracker;
      localScanner?: LocalSessionScanner | null;
      quotaAttributionPath?: () => string;
      reopener?: Reopener;
      notifications?: PluginNotifications;
      cliRunner?: OpenCodexCliRunner;
      fetchImpl?: typeof fetch;
      syncClient?: SyncClient;
      otelExporter?: OtelExporter;
    } = {},
  ) {
    this.store = options.store ?? new StateStore();
    this.timeTracker = options.timeTracker ?? new TimeTracker({ resolver: this.projectResolver });
    this.localScanner =
      options.localScanner !== undefined
        ? options.localScanner
        : options.store || options.timeTracker
          ? null
          : new LocalSessionScanner(this.projectResolver);
    this.quotaAttributionPathFn = options.quotaAttributionPath ?? (options.store ? null : quotaAttributionPath);
    this.reopener = options.reopener ?? new Reopener();
    this.notifications = options.notifications ?? null;
    this.syncClient = options.syncClient ?? new SyncClient({ fetchImpl: options.fetchImpl });
    this.otelExporter = options.otelExporter ?? new OtelExporter({ fetchImpl: options.fetchImpl });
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
        } else if (toolId === "ocx") {
          const state = await this.store.read();
          this.opencodex.onOcxToolReady(state);
        }
      },
    });
    this.opencodex = new OpenCodexController({
      store: this.store,
      cliManager: this.cliManager,
      getPrefs: () => this.prefs,
      cliRunner: options.cliRunner,
      fetchImpl: options.fetchImpl,
    });
    this.failover = new FailoverController({
      store: this.store,
      adapters: this.adapters,
      families: this.families,
      reopener: this.reopener,
      activity: this.activity,
      getPrefs: () => this.prefs,
      getUsage: (accountId) => this.usage.get(accountId),
      clearLimitState: (accountId) => this.clearLimitState(accountId),
      notifyAlert: (title, message, opts) => this.notifyAlert(title, message, opts),
      attach: (paseo) => this.attach(paseo),
    });
  }

  setPreferences(next: Preferences): void {
    const prev = this.prefs;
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

    const prevOtelHeaders = prev.otelHeaders.trim();
    const nextOtelHeaders = next.otelHeaders.trim();
    const explicitOtelOrigin = otelEndpointOrigin(next.otelHeadersOrigin);
    if (!nextOtelHeaders) {
      this.prefsOtelHeadersOrigin = null;
    } else if (explicitOtelOrigin) {
      this.prefsOtelHeadersOrigin = explicitOtelOrigin;
    } else if (nextOtelHeaders !== prevOtelHeaders) {
      this.prefsOtelHeadersOrigin = otelEndpointOrigin(next.otelEndpoint);
    } else if (this.prefsOtelHeadersOrigin === null) {
      this.prefsOtelHeadersOrigin = otelEndpointOrigin(prev.otelEndpoint) ?? otelEndpointOrigin(next.otelEndpoint);
    }
    this.prefs = next;
    this.opencodex.onPreferencesChanged(prev, next);
    if (!prev.agyAutoRefresh && next.agyAutoRefresh) {
      void this.maybeAutoRefreshAgy(Date.now()).catch(() => undefined);
    }
    if (
      this.timer !== null &&
      next.syncEnabled &&
      next.syncUrl.trim() &&
      this.effectiveSyncToken(next.syncUrl) &&
      (!prev.syncEnabled || prev.syncUrl !== next.syncUrl || prev.syncApiToken !== next.syncApiToken)
    ) {
      this.lastAutoSyncAt = Date.now();
      void this.syncNow().catch(() => undefined);
    }
  }

  attach(paseo: PaseoApi): void {
    this.paseo ??= paseo;
  }

  async start(): Promise<void> {
    await this.timeTracker.start();
    if (this.quotaAttributionPathFn) {
      this.quotaAttribution = await loadQuotaAttribution(this.quotaAttributionPathFn).catch(() => ({}));
    }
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
    if (this.localScanner) {
      void this.localScanner.scan(initialState.accounts, { lookbackDays: 35 }).catch(() => undefined);
    }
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
      const patch = this.opencodex.sessionEnvPatch(family, state);
      return patch ? { ...request, env: applyEnvPatch(request.env, patch) } : undefined;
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
    const errorMessage =
      outcome.kind === "failed"
        ? outcome.error.code
          ? `[${outcome.error.code}] ${outcome.error.message}`
          : outcome.error.message
        : outcome.kind === "canceled"
          ? outcome.reason
          : null;
    const finishedTurn = await this.timeTracker.onTurnEnded({
      agentId: agent.id,
      outcome: mappedOutcome,
      errorMessage,
    });
    if (finishedTurn && this.prefs.otelEnabled && this.prefs.otelEndpoint.trim()) {
      void this.exportTurnsToOtel([finishedTurn]).catch(() => undefined);
    }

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
      await this.failover.handleAccountUnusable(context.paseo, agent, current, "signed_out", null, signOut, timeline, turnId, now);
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
      await this.failover.handleAccountUnusable(context.paseo, agent, current, "limit", resetsAt, limitHit.message, timeline, turnId, now);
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
        await this.failover.handleAccountUnusable(context.paseo, agent, current, "early", peak.resetsAt, `${peak.label} reached ${Math.round(peak.usedPercent)}%`, timeline, turnId, now);
      }
    }
  }

  async onAgentClosed(agentId: string): Promise<void> {
    await this.timeTracker.onAgentEnded(agentId);
  }

  async onAgentArchived(agentId: string): Promise<void> {
    await this.timeTracker.onAgentEnded(agentId);
    this.failover.forget(agentId);
    this.deferred.delete(agentId);
    await this.store.update((draft) => {
      delete draft.bindings[agentId];
      delete draft.sessions[agentId];
      draft.continuations = draft.continuations.filter((link) => link.agentId !== agentId);
    });
  }

  // ------------------------------------------------------------------ RPC Methods

  async view(paseo: PaseoApi, refreshUsageFlag?: boolean): Promise<StateView> {
    this.attach(paseo);
    if (refreshUsageFlag) {
      if (this.prefs.operatingMode === "opencodex") {
        await this.opencodex.refreshAll();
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

    const installed = FAMILIES.filter((family) => this.availability.get(family)?.ok === true);
    const extraRemoteTurns = this.prefs.syncEnabled ? await this.syncClient.getRemoteTurns() : undefined;
    const peerAccountTurns = this.prefs.syncEnabled ? await this.syncClient.getPeerAccountTurns() : [];
    const recentLocalTurns = await this.collectLocalTurns({ preset: "30d" }, state, now, { force: Boolean(refreshUsageFlag) });
    const remoteTurns = extraRemoteTurns ?? [];
    const quotaRemoteTurns = peerAccountTurns.length > 0 ? [...remoteTurns, ...peerAccountTurns] : remoteTurns;
    const allRecentTurns = remoteTurns.length > 0 ? mergeRemoteTurnRecords(recentLocalTurns, remoteTurns) : recentLocalTurns;
    const dayAndWeek = summarizeDayAndWeek(allRecentTurns, {
      defaultIncludeBackground: this.prefs.includeBackgroundAgents,
      nowMs: now,
      inFlightCount: this.timeTracker.activeCount(),
      projectGroups: state.projectGroups,
    });
    const localDayAndWeek = remoteTurns.length > 0
      ? summarizeDayAndWeek(recentLocalTurns, {
          defaultIncludeBackground: this.prefs.includeBackgroundAgents,
          nowMs: now,
          inFlightCount: this.timeTracker.activeCount(),
          projectGroups: state.projectGroups,
        })
      : null;
    const personalUsage = localDayAndWeek
      ? {
          ...dayAndWeek.personalUsage,
          hasRemoteDevices: true,
          localToday: localDayAndWeek.personalUsage.today,
          localWeek: localDayAndWeek.personalUsage.week,
        }
      : dayAndWeek.personalUsage;
    const today = dayAndWeek.today;

    const familyCounts = new Map<Family, number>();
    for (const acc of state.accounts) {
      familyCounts.set(acc.family, (familyCounts.get(acc.family) ?? 0) + 1);
    }
    let attributionChanged = false;

    const accounts: AccountView[] = state.accounts.map((account) => {
      const rawUsage = this.usage.get(account.id) ?? null;
      const singleInFamily = (familyCounts.get(account.family) ?? 0) <= 1;
      const accountKey = computeSyncAccountKey(account) ?? null;
      const usage = rawUsage && rawUsage.windows.length > 0
        ? {
            ...rawUsage,
            windows: rawUsage.windows.map((w) => {
              const bounds = quotaWindowBounds(w, now);
              const target = {
                family: account.family,
                accountId: account.id,
                accountKey,
                accountKind: account.kind,
                singleAccountInFamily: singleInFamily,
                windowId: w.id,
                windowLabel: w.label,
              };
              const key = `${account.id}::${w.id}`;
              let cycleState = this.quotaAttribution[key];
              if (!cycleState) {
                cycleState = seedCycleFromHistory({
                  window: w,
                  bounds,
                  historySamples: this.history[account.id]?.[w.id] ?? [],
                  localTurns: recentLocalTurns,
                  remoteTurns: quotaRemoteTurns,
                  target,
                  nowMs: now,
                });
                this.quotaAttribution[key] = cycleState;
                attributionChanged = true;
              }
              const localMetrics = summarizeTurnsForWindow(recentLocalTurns, { ...target, ...bounds });
              const remoteMetrics =
                quotaRemoteTurns.length > 0 ? summarizeTurnsForWindow(quotaRemoteTurns, { ...target, ...bounds }) : null;
              return {
                ...w,
                machine: computeMachineWindowQuota({
                  window: w,
                  localMetrics,
                  remoteMetrics,
                  cycleState,
                }),
              };
            }),
          }
        : rawUsage;
      const limited = isLimited(account, now);
      const status: AccountView["status"] = !account.signedIn
        ? "signed_out"
        : account.disabled
          ? "disabled"
          : limited
            ? "limited"
            : "ready";
      const fc = accountForecast(rawUsage ?? undefined, this.history[account.id], now);
      const peakWin = rawUsage ? peakUsage(rawUsage.windows) : null;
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

    const workspaces = await buildWorkspaceViews({
      paseo,
      state,
      listedAgents,
      today,
      now,
      timeTracker: this.timeTracker,
    });
    const warnings: string[] = [];
    const storeWarn = this.store.currentWarning();
    if (storeWarn) warnings.push(storeWarn);
    const conflictWarn = await this.legacyConflictWarning();
    if (conflictWarn) warnings.push(conflictWarn);
    const rawOpencodexSlice = await this.opencodex.buildViewSlice(state, now);
    const gatewayTelemetry = rawOpencodexSlice.opencodexTelemetry?.source === "gateway-api"
      ? rawOpencodexSlice.opencodexTelemetry
      : null;
    const ocxUpdated = rawOpencodexSlice.opencodexStatus?.updatedAt ?? null;
    const shouldRecordOcx = Boolean(ocxUpdated && ocxUpdated !== this.lastOcxStatusRecordedAt);
    const opencodexStatus = rawOpencodexSlice.opencodexStatus && rawOpencodexSlice.opencodexStatus.providers.length > 0
      ? {
          ...rawOpencodexSlice.opencodexStatus,
          providers: rawOpencodexSlice.opencodexStatus.providers.map((provider) => {
            const family = openCodexProviderToFamily(provider.name);
            if (!family || provider.windows.length === 0) return provider;
            const gatewaySummary =
              gatewayTelemetry?.providers.find((u) => matchOpenCodexProviderKey(u.provider, provider.name)) ?? null;
            return {
              ...provider,
              windows: provider.windows.map((w) => {
                const bounds = quotaWindowBounds({ id: w.label, label: w.label, resetsAt: w.resetsAt }, now);
                const target = {
                  family,
                  windowId: w.label,
                  windowLabel: w.label,
                };
                const ocxKey = `ocx:${rawOpencodexSlice.opencodexStatus!.source}:${provider.name}::${w.label}`;
                if (shouldRecordOcx) {
                  const snapChanged = recordQuotaSnapshot(this.quotaAttribution, {
                    key: ocxKey,
                    window: { id: w.label, label: w.label, usedPercent: w.usedPercent, resetsAt: w.resetsAt },
                    bounds,
                    historySamples: [],
                    localTurns: recentLocalTurns,
                    remoteTurns: quotaRemoteTurns,
                    target,
                    nowMs: now,
                  });
                  if (snapChanged) attributionChanged = true;
                } else if (!this.quotaAttribution[ocxKey]) {
                  this.quotaAttribution[ocxKey] = seedCycleFromHistory({
                    window: { id: w.label, label: w.label, usedPercent: w.usedPercent, resetsAt: w.resetsAt },
                    bounds,
                    historySamples: [],
                    localTurns: recentLocalTurns,
                    remoteTurns: quotaRemoteTurns,
                    target,
                    nowMs: now,
                  });
                  attributionChanged = true;
                }
                const localMetrics = summarizeTurnsForWindow(recentLocalTurns, { ...target, ...bounds });
                const remoteMetrics =
                  quotaRemoteTurns.length > 0 ? summarizeTurnsForWindow(quotaRemoteTurns, { ...target, ...bounds }) : null;
                return {
                  ...w,
                  machine: computeMachineWindowQuota({
                    window: w,
                    localMetrics,
                    remoteMetrics,
                    gatewaySummary,
                    cycleState: this.quotaAttribution[ocxKey],
                  }),
                };
              }),
            };
          }),
        }
      : rawOpencodexSlice.opencodexStatus;
    if (shouldRecordOcx && rawOpencodexSlice.opencodexStatus) {
      this.lastOcxStatusRecordedAt = rawOpencodexSlice.opencodexStatus.updatedAt;
    }
    if (attributionChanged && this.quotaAttributionPathFn) {
      void saveQuotaAttribution(this.quotaAttribution, this.quotaAttributionPathFn).catch(() => undefined);
    }
    const opencodexSlice = {
      ...rawOpencodexSlice,
      opencodexStatus,
    };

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
      hostInfo: currentHostInfo(),
      installed,
      fallbacks: [],
      browserSignIn: canSignInWithBrowser(),
      showComposerPill: this.prefs.showComposerPill,
      todayWallClockMs: today.wallClockMs,
      todayActiveTurnMs: today.activeTurnMs,
      activeTurnCount: today.activeTurnCount,
      personalUsage,
      workspaceTodayMs: today.byWorkspace,
      fallbackOrder: this.prefs.fallbackOrder,
      projectGroups: state.projectGroups,
      workspaces,
      operatingMode: this.prefs.operatingMode,
      ...opencodexSlice,
      cliEnvironment: this.cliManager.currentSummary(),
      syncStatus: this.syncClient.currentStatus({
        enabled: this.prefs.syncEnabled,
        configured: Boolean(this.prefs.syncUrl.trim() && this.effectiveSyncToken(this.prefs.syncUrl)),
        deviceLabel: this.prefs.syncDeviceLabel,
      }),
      otelStatus: this.otelExporter.currentStatus({
        enabled: this.prefs.otelEnabled,
        endpoint: this.prefs.otelEndpoint,
        serviceName: this.prefs.otelServiceName,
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

  upsertProjectGroup(input: { id?: string; name: string; projectPaths?: string[] }): Promise<{ id: string }> {
    return upsertProjectGroup(this.store, input);
  }

  removeProjectGroup(groupId: string): Promise<void> {
    return removeProjectGroup(this.store, groupId);
  }

  assignWorkspaceProject(input: {
    path: string;
    workspaceId?: string | null;
    projectId: string | null;
    label?: string | null;
  }): Promise<void> {
    return assignWorkspaceProject(this.store, input);
  }

  setWorkspaceCollection(input: {
    path: string;
    workspaceId?: string | null;
    collectUsage: boolean;
    label?: string | null;
  }): Promise<void> {
    return setWorkspaceCollection(this.store, this.timeTracker, input);
  }

  removeWorkspaceRule(path: string): Promise<void> {
    return removeWorkspaceRule(this.store, path);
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
      const continuation = await this.failover.continueWithReuse({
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

  forkAgent(paseo: PaseoApi, agentId: string, to?: string): Promise<{ agentId: string; title: string }> {
    return this.failover.forkAgent(paseo, agentId, to);
  }

  // ------------------------------------------------------------------ Project Time Tracking RPCs

  private async collectLocalTurns(
    filter: TimeFilter,
    state: StoredState,
    nowMs: number,
    options?: { force?: boolean },
  ): Promise<TurnRecord[]> {
    const paseoTurns = await this.timeTracker.loadRecords(filter, nowMs);
    if (!this.localScanner) return paseoTurns;
    const lookbackDays = lookbackDaysForFilter(filter, nowMs);
    const scanned = await this.localScanner.scan(state.accounts, {
      lookbackDays,
      nowMs,
      force: options?.force,
    });
    return mergeLocalSessionTurns({
      paseoTurns,
      cliTurns: scanned.cliTurns,
      ocxTurns: scanned.ocxTurns,
      workspaceSettings: state.workspaceSettings,
      cliCwds: scanned.cliCwds,
    });
  }

  async timeReport(filter: TimeFilter): Promise<TimeReport> {
    const nowMs = Date.now();
    const state = await this.store.read();
    const extraRecords = this.prefs.syncEnabled ? await this.syncClient.getRemoteTurns() : undefined;
    const localRecords = await this.collectLocalTurns(filter, state, nowMs);
    const records = extraRecords?.length ? mergeRemoteTurnRecords(localRecords, extraRecords) : localRecords;
    return aggregateTimeReport(records, filter, {
      nowMs,
      inFlightCount: this.timeTracker.activeCount(),
      defaultIncludeBackground: this.prefs.includeBackgroundAgents,
      projectGroups: state.projectGroups,
    });
  }

  async exportTime(input: {
    filter: TimeFilter;
    format: TimeExportFormat;
    granularity: TimeExportGranularity;
    saveToDisk: boolean;
  }): Promise<TimeExportResult> {
    const nowMs = Date.now();
    const state = await this.store.read();
    const extraRecords = this.prefs.syncEnabled ? await this.syncClient.getRemoteTurns() : undefined;
    const localRecords = await this.collectLocalTurns(input.filter, state, nowMs);
    const allRecords = extraRecords?.length ? mergeRemoteTurnRecords(localRecords, extraRecords) : localRecords;
    const report = aggregateTimeReport(allRecords, input.filter, {
      nowMs,
      inFlightCount: this.timeTracker.activeCount(),
      defaultIncludeBackground: this.prefs.includeBackgroundAgents,
      projectGroups: state.projectGroups,
    });
    const { matched } = filterTurnRecords(
      allRecords,
      input.filter,
      nowMs,
      report.timeZone,
      this.prefs.includeBackgroundAgents,
      state.projectGroups,
    );
    return buildTimeExport({
      report,
      records: matched,
      format: input.format,
      granularity: input.granularity,
      saveToDisk: input.saveToDisk,
    });
  }

  async telemetryLogs(query: TelemetryLogsQuery): Promise<TelemetryLogsResponse> {
    const nowMs = Date.now();
    const state = await this.store.read();
    const extraRecords = this.prefs.syncEnabled ? await this.syncClient.getRemoteTurns() : undefined;
    const localRecords = await this.collectLocalTurns(query, state, nowMs);
    const allRecords = extraRecords?.length ? mergeRemoteTurnRecords(localRecords, extraRecords) : localRecords;
    const { matched } = filterTurnRecords(
      allRecords,
      query,
      nowMs,
      undefined,
      this.prefs.includeBackgroundAgents,
      state.projectGroups,
    );
    return buildTelemetryLogsResponse(matched, {
      query,
      groupNameOf: (root) => matchProjectGroup(root, state.projectGroups)?.name ?? null,
      nowMs,
    });
  }

  private effectiveOtelHeaders(targetEndpoint: string): string {
    const hdrs = this.prefs.otelHeaders.trim();
    if (!hdrs) return "";
    const targetOrigin = otelEndpointOrigin(targetEndpoint);
    if (!targetOrigin) return "";
    const boundOrigin = otelEndpointOrigin(this.prefs.otelHeadersOrigin) ?? this.prefsOtelHeadersOrigin;
    return boundOrigin === targetOrigin ? hdrs : "";
  }

  private async exportTurnsToOtel(turns: readonly TurnRecord[]): Promise<{ exported: number }> {
    if (turns.length === 0) return { exported: 0 };
    const state = await this.store.read();
    const host = currentHostInfo();
    return this.otelExporter.exportTurns(turns, {
      endpoint: this.prefs.otelEndpoint,
      headers: this.effectiveOtelHeaders(this.prefs.otelEndpoint),
      serviceName: this.prefs.otelServiceName,
      hostName: host.hostname,
      hostPlatform: host.platform,
      projectGroupNameOf: (root) => matchProjectGroup(root, state.projectGroups)?.name ?? null,
    });
  }

  async testOtelConnection(input: { endpoint: string; headers?: string }): Promise<OtelTestResult> {
    const headers = input.headers !== undefined ? input.headers.trim() : this.effectiveOtelHeaders(input.endpoint);
    const host = currentHostInfo();
    return this.otelExporter.testConnection({
      endpoint: input.endpoint,
      headers,
      serviceName: this.prefs.otelServiceName,
      hostName: host.hostname,
      hostPlatform: host.platform,
    });
  }

  async exportOtelBatch(filter: TimeFilter): Promise<{ ok: true; exported: number }> {
    const endpoint = this.prefs.otelEndpoint.trim();
    if (!endpoint) {
      throw new Error("Configure a valid OTLP/HTTP collector endpoint in Settings first.");
    }
    const nowMs = Date.now();
    const state = await this.store.read();
    const localRecords = await this.collectLocalTurns(filter, state, nowMs);
    const { matched } = filterTurnRecords(
      localRecords,
      filter,
      nowMs,
      undefined,
      this.prefs.includeBackgroundAgents,
      state.projectGroups,
    );
    const allowed = matched.filter(
      (t) =>
        !state.workspaceSettings.length ||
        isWorkspaceUsageEnabled({ workspaceId: t.workspaceId, projectRoot: t.projectRoot }, state.workspaceSettings),
    );
    const { exported } = await this.exportTurnsToOtel(allowed);
    return { ok: true, exported };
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
    const policy = policyOf(family);
    await this.store.update((draft) => {
      let main = findAccount(draft, MAIN_ACCOUNT_ID[family]);
      if (!main) {
        if (policy.supportsMultiAccount && !identity?.signedIn) return;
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
      const mainId = main.id;
      if (
        policy.supportsMultiAccount &&
        !main.signedIn &&
        main.autoLabel &&
        !main.email &&
        !main.identity &&
        !Object.values(draft.bindings).some((binding) => binding.accountId === mainId) &&
        !draft.folders.some((rule) => rule.accountId === mainId)
      ) {
        draft.accounts = draft.accounts.filter((entry) => entry.id !== mainId);
        if (draft.defaults[family] === mainId) draft.defaults[family] = null;
      }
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
    const localTurns = await this.collectLocalTurns({ preset: "all" }, state, Date.now());
    return this.syncClient.syncNow({
      url,
      token,
      deviceLabel: this.prefs.syncDeviceLabel,
      privacyMode: this.prefs.syncPrivacyMode as SyncPrivacyMode,
      localTurns,
      accounts: state.accounts,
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
    if (!read.error && merged.windows.length > 0) {
      await this.recordAccountQuotaAttribution(account, merged, now).catch(() => undefined);
    }
    this.scheduleUsageSave();

    // Clear expired window limit automatically once usage reports room again.
    if (account.limitKind === "window" && isLimited(account, now)) {
      const peak = peakUsage(merged.windows);
      if (peak && peak.usedPercent < 98) await this.clearLimitState(account.id).catch(() => undefined);
    }
    return true;
  }

  private async recordAccountQuotaAttribution(account: StoredAccount, usage: Usage, nowMs: number): Promise<void> {
    const state = await this.store.read();
    const singleInFamily = state.accounts.filter((a) => a.family === account.family).length <= 1;
    const localTurns = await this.collectLocalTurns({ preset: "30d" }, state, nowMs);
    const remoteTurns = this.prefs.syncEnabled ? await this.syncClient.getRemoteTurns() : [];
    const peerAccountTurns = this.prefs.syncEnabled ? await this.syncClient.getPeerAccountTurns() : [];
    const quotaRemoteTurns = peerAccountTurns.length > 0 ? [...remoteTurns, ...peerAccountTurns] : remoteTurns;
    const accountKey = computeSyncAccountKey(account) ?? null;
    let changed = false;
    for (const w of usage.windows) {
      const bounds = quotaWindowBounds(w, nowMs);
      const target = {
        family: account.family,
        accountId: account.id,
        accountKey,
        accountKind: account.kind,
        singleAccountInFamily: singleInFamily,
        windowId: w.id,
        windowLabel: w.label,
      };
      if (
        recordQuotaSnapshot(this.quotaAttribution, {
          key: `${account.id}::${w.id}`,
          window: w,
          bounds,
          historySamples: this.history[account.id]?.[w.id] ?? [],
          localTurns,
          remoteTurns: quotaRemoteTurns,
          target,
          nowMs,
        })
      ) {
        changed = true;
      }
    }
    if (changed && this.quotaAttributionPathFn) {
      await saveQuotaAttribution(this.quotaAttribution, this.quotaAttributionPathFn);
    }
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

  testOpenCodexGateway(url: string, apiKey?: string, profileId?: string) {
    return this.opencodex.testGateway(url, apiKey, profileId);
  }

  upsertOpenCodexProfile(input: {
    id?: string;
    name: string;
    url: string;
    apiKey?: string;
    activate?: boolean;
  }) {
    return this.opencodex.upsertProfile(input);
  }

  removeOpenCodexProfile(profileId: string): Promise<void> {
    return this.opencodex.removeProfile(profileId);
  }

  setActiveOpenCodexProfile(profileId: string | null): Promise<void> {
    return this.opencodex.setActiveProfile(profileId);
  }

  refreshOpenCodexTelemetry(range?: OpenCodexRange) {
    return this.opencodex.refreshTelemetry(range);
  }

  refreshOpenCodexStatus(forceRefresh = false) {
    return this.opencodex.refreshStatus(forceRefresh);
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
