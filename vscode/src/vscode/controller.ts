import { randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";
import { basename, join } from "node:path";
import * as vscode from "vscode";
import {
  DEFAULT_LOCAL_PORT,
  sanitizeProjectRoot,
  type LocalDashboardSnapshot,
} from "../../../cli/src/local-server";
import { formatStandupDigest } from "../../../shared/digest";
import { formatDurationMs, formatPercent, peakUsage } from "../../../shared/format";
import { FAMILIES, FAMILY_LABEL, type Family, type Usage } from "../../../shared/model";
import type { OpenCodexModelItem, OpenCodexTelemetrySummary } from "../../../shared/opencodex";
import { policyOf } from "../../../shared/policy";
import type { TimeExportFormat, TimeRangePreset, TimeReport } from "../../../shared/time-model";
import { EditorActivityLedger } from "../core/editor-activity";
import { OpenCodexLogScanner, fetchOpenCodexUsage, testAndListOpenCodexModels } from "../core/opencodex-client";
import { detectInstalledFamilies, envForAccount, fetchQuotaForAccount } from "../core/quota-client";
import { paseoCandidateDirs } from "../core/paths";
import { CliSessionScanner } from "../core/session-scanner";
import {
  PulseStateStore,
  loadUsageCache,
  resolveActiveAccount,
  saveUsageCache,
  type PulseAccount,
  type PulseState,
} from "../core/state";
import { LocalTurnLedger, aggregateTimeReport } from "../core/time-engine";
import { buildTimeExport } from "../core/time-export";
import { EditorActivityTracker } from "./editor-tracker";
import { registerTerminalTimeTracker, syncTerminalEnvironment } from "./terminal-tracker";
import { LocalWebDashboardManager } from "./local-web";

export interface DashboardSnapshot {
  locale: "en" | "ko" | "ja" | "zh";
  operatingMode: "direct" | "opencodex";
  workspacePath: string | null;
  installed: Family[];
  state: PulseState;
  usage: Record<string, Usage>;
  todayReport: TimeReport;
  weekReport: TimeReport;
  activeReport: TimeReport;
  reportPreset: TimeRangePreset;
  reportFamily: Family | "all";
  openCodex: {
    configured: boolean;
    url: string;
    models: OpenCodexModelItem[];
    status: { ok: boolean; checkedAt: string; message: string } | null;
    telemetry: OpenCodexTelemetrySummary | null;
  };
}

const AGY_AUTO_REFRESH_MS = 30 * 60_000;

export class PulseController implements vscode.Disposable {
  private readonly store = new PulseStateStore();
  private readonly scanner = new CliSessionScanner();
  private readonly ledger = new LocalTurnLedger();
  private readonly editorLedger = new EditorActivityLedger();
  private readonly paseoLedger = new LocalTurnLedger(() => join(paseoCandidateDirs()[0]!, "time-ledger"));
  private readonly ocxScanner = new OpenCodexLogScanner();
  private readonly localWeb: LocalWebDashboardManager;
  private readonly editorTracker: EditorActivityTracker;
  private readonly usage = new Map<string, Usage>();
  private readonly alertedAccounts = new Set<string>();
  private readonly disposables: vscode.Disposable[] = [];
  private readonly timeStatusItem: vscode.StatusBarItem;
  private readonly accountStatusItem: vscode.StatusBarItem;
  private readonly listeners = new Set<() => void>();

  private state: PulseState | null = null;
  private installed: Family[] = [];
  private reportPreset: TimeRangePreset = "7d";
  private reportFamily: Family | "all" = "all";
  private ocxModels: OpenCodexModelItem[] = [];
  private ocxRemoteTelemetry: OpenCodexTelemetrySummary | null = null;
  private ocxStatus: { ok: boolean; checkedAt: string; message: string } | null = null;
  private ocxWebProbeCache: {
    checkedAtMs: number;
    url: string | null;
    connected: boolean;
    models: OpenCodexModelItem[];
    summary: OpenCodexTelemetrySummary | null;
    error: string | null;
  } | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private lastAgyAutoAt = 0;

  constructor(private readonly context: vscode.ExtensionContext) {
    const extVersion = typeof context.extension?.packageJSON?.version === "string"
      ? context.extension.packageJSON.version
      : "0.3.0";
    this.localWeb = new LocalWebDashboardManager(context.extensionPath, () => this.buildLocalWebSnapshot(), extVersion);
    this.editorTracker = new EditorActivityTracker(this.editorLedger, () => void this.refreshStatusAndNotify());

    this.timeStatusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 90);
    this.timeStatusItem.command = "pulse.openDashboard";
    this.timeStatusItem.tooltip = "Pulse AI — Today's project AI time (click to open dashboard)";

    this.accountStatusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 89);
    this.accountStatusItem.command = "pulse.switchAccount";
    this.accountStatusItem.tooltip = "Pulse AI — Active AI account (click to switch)";

    this.disposables.push(
      this.localWeb,
      this.editorTracker,
      this.timeStatusItem,
      this.accountStatusItem,
      ...registerTerminalTimeTracker(this.ledger, () => this.state, () => void this.refreshStatusAndNotify()),
      vscode.workspace.onDidChangeWorkspaceFolders(() => {
        if (this.state) syncTerminalEnvironment(this.context, this.state, this.currentWorkspacePath(), this.operatingMode(), this.opencodexConfig());
        void this.refreshStatusAndNotify();
      }),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (
          e.affectsConfiguration("pulse.operatingMode") ||
          e.affectsConfiguration("pulse.opencodexUrl") ||
          e.affectsConfiguration("pulse.opencodexApiKey") ||
          e.affectsConfiguration("pulse.language")
        ) {
          if (this.state) syncTerminalEnvironment(this.context, this.state, this.currentWorkspacePath(), this.operatingMode(), this.opencodexConfig());
          if (this.operatingMode() === "opencodex") this.accountStatusItem.hide();
          else this.accountStatusItem.show();
          if (e.affectsConfiguration("pulse.opencodexUrl") || e.affectsConfiguration("pulse.opencodexApiKey")) {
            this.ocxModels = [];
            this.ocxRemoteTelemetry = null;
            this.ocxStatus = null;
            this.ocxWebProbeCache = null;
          }
          void this.refreshStatusAndNotify();
        }
      }),
    );
  }

  operatingMode(): "direct" | "opencodex" {
    const mode = vscode.workspace.getConfiguration("pulse").get<string>("operatingMode", "direct");
    return mode === "opencodex" ? "opencodex" : "direct";
  }

  opencodexConfig(): { url: string; apiKey: string } {
    const cfg = vscode.workspace.getConfiguration("pulse");
    return {
      url: cfg.get<string>("opencodexUrl", "").trim(),
      apiKey: cfg.get<string>("opencodexApiKey", "").trim(),
    };
  }

  onDidChange(listener: () => void): vscode.Disposable {
    this.listeners.add(listener);
    return { dispose: () => this.listeners.delete(listener) };
  }

  private emitChange(): void {
    for (const fn of this.listeners) fn();
  }

  currentWorkspacePath(): string | null {
    return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? null;
  }

  resolvedLocale(): "en" | "ko" | "ja" | "zh" {
    const cfg = vscode.workspace.getConfiguration("pulse").get<string>("language", "auto");
    if (cfg === "ko" || cfg === "en" || cfg === "ja" || cfg === "zh") return cfg;
    const lang = vscode.env.language.toLowerCase();
    if (lang.startsWith("ko")) return "ko";
    if (lang.startsWith("ja")) return "ja";
    if (lang.startsWith("zh")) return "zh";
    return "en";
  }

  async start(): Promise<void> {
    this.state = await this.store.read();
    for (const [id, u] of await loadUsageCache()) this.usage.set(id, u);

    const autoImport = vscode.workspace.getConfiguration("pulse").get<boolean>("autoImportPaseo", true);
    if (autoImport) {
      const imported = await this.store.importFromPaseo();
      if (imported.usage.size > 0) {
        for (const [id, u] of imported.usage) {
          if (!this.usage.has(id)) this.usage.set(id, u);
        }
        await saveUsageCache(this.usage);
      }
      this.state = await this.store.read();
    }

    this.installed = await detectInstalledFamilies();
    const mode = this.operatingMode();
    syncTerminalEnvironment(this.context, this.state, this.currentWorkspacePath(), mode, this.opencodexConfig());

    this.timeStatusItem.show();
    if (mode === "direct") this.accountStatusItem.show();
    else this.accountStatusItem.hide();
    await this.refreshStatusAndNotify();

    // Initial background auto-quota refresh (skipped in OpenCodex telemetry mode)
    if (mode === "direct") void this.refreshQuotas({ manual: false });

    const intervalMin = Math.max(2, vscode.workspace.getConfiguration("pulse").get<number>("refreshIntervalMinutes", 5));
    this.pollTimer = setInterval(() => {
      if (this.operatingMode() === "direct") void this.refreshQuotas({ manual: false });
      if (
        vscode.workspace.getConfiguration("pulse").get<boolean>("agyAutoRefresh", false) &&
        this.installed.includes("agy") &&
        Date.now() - this.lastAgyAutoAt >= AGY_AUTO_REFRESH_MS
      ) {
        this.lastAgyAutoAt = Date.now();
        void this.refreshQuotas({ manual: true, accountId: "agy-main" });
      }
      void this.refreshStatusAndNotify();
    }, intervalMin * 60_000);
  }

  dispose(): void {
    if (this.pollTimer) clearInterval(this.pollTimer);
    for (const d of this.disposables) d.dispose();
    this.listeners.clear();
  }

  async openWebDashboard(): Promise<void> {
    const preferredPort = vscode.workspace
      .getConfiguration("pulse")
      .get<number>("localWebPort", DEFAULT_LOCAL_PORT);
    const url = await this.localWeb.ensureStarted(preferredPort);
    await vscode.env.openExternal(vscode.Uri.parse(url));
    vscode.window.setStatusBarMessage(`Pulse AI Web Dashboard: ${url}`, 5_000);
  }

  private async probeOpenCodexForWeb(): Promise<{
    url: string | null;
    connected: boolean;
    models: OpenCodexModelItem[];
    summary: OpenCodexTelemetrySummary | null;
    error: string | null;
  }> {
    const { url: configuredUrl, apiKey } = this.opencodexConfig();
    const targetUrl = configuredUrl || (this.operatingMode() === "opencodex" ? "http://127.0.0.1:10100" : "");
    if (!targetUrl) {
      return { url: null, connected: false, models: [], summary: null, error: null };
    }
    if (
      this.ocxStatus?.ok &&
      this.ocxModels.length > 0 &&
      (!configuredUrl || configuredUrl === targetUrl)
    ) {
      return {
        url: targetUrl,
        connected: true,
        models: this.ocxModels,
        summary: this.ocxRemoteTelemetry,
        error: null,
      };
    }
    if (
      this.ocxWebProbeCache &&
      this.ocxWebProbeCache.url === targetUrl &&
      Date.now() - this.ocxWebProbeCache.checkedAtMs < 30_000
    ) {
      return this.ocxWebProbeCache;
    }
    try {
      const [models, summary] = await Promise.all([
        testAndListOpenCodexModels(targetUrl, apiKey, 2_500),
        fetchOpenCodexUsage(targetUrl, apiKey, "7d", 2_500),
      ]);
      const res = {
        checkedAtMs: Date.now(),
        url: targetUrl,
        connected: true,
        models,
        summary,
        error: null,
      };
      this.ocxWebProbeCache = res;
      return res;
    } catch (err) {
      const res = {
        checkedAtMs: Date.now(),
        url: targetUrl,
        connected: false,
        models: [],
        summary: null,
        error: configuredUrl ? (err instanceof Error ? err.message : String(err)) : null,
      };
      this.ocxWebProbeCache = res;
      return res;
    }
  }

  async buildLocalWebSnapshot(): Promise<LocalDashboardSnapshot> {
    const state = this.state ?? (await this.store.read());
    const [cliRecords, vscodeRecords, paseoRecords, editorRecords, ocxToday, ocx7d, ocx30d, ocxAll, gateway] = await Promise.all([
      this.scanner.scanAll(state.accounts, 35),
      this.ledger.loadAll(),
      this.paseoLedger.loadAll(),
      this.getAllEditorRecords(),
      this.ocxScanner.scan("today").catch(() => null),
      this.ocxScanner.scan("7d").catch(() => null),
      this.ocxScanner.scan("30d").catch(() => null),
      this.ocxScanner.scan("all").catch(() => null),
      this.probeOpenCodexForWeb(),
    ]);

    let paseoHomesDetected = 0;
    await Promise.all(
      paseoCandidateDirs().map(async (dir) => {
        try {
          if ((await stat(dir)).isDirectory()) paseoHomesDetected += 1;
        } catch {
          // Ignore absent Paseo directories
        }
      }),
    );

    const dedup = new Map<string, (typeof cliRecords)[number]>();
    for (const r of cliRecords) {
      if (!dedup.has(r.id)) dedup.set(r.id, r);
    }
    for (const r of vscodeRecords) {
      if (!dedup.has(r.id)) dedup.set(r.id, r);
    }
    for (const r of paseoRecords) {
      if (!dedup.has(r.id)) dedup.set(r.id, r);
    }
    if (ocxAll) {
      for (const t of ocxAll.turns) {
        const overlapsCli = cliRecords.some(
          (c) => c.family === t.family && t.startedAtMs <= c.endedAtMs + 5_000 && t.endedAtMs >= c.startedAtMs - 5_000,
        );
        if (!overlapsCli && !dedup.has(t.id)) {
          dedup.set(t.id, t);
        }
      }
    }

    const sanitizedRecords = [...dedup.values()]
      .sort((a, b) => a.startedAtMs - b.startedAtMs)
      .map((r) => ({ ...r, projectRoot: sanitizeProjectRoot(r.projectRoot) }));
    const sanitizedEditor = editorRecords
      .sort((a, b) => a.startedAtMs - b.startedAtMs)
      .map((r) => ({ ...r, projectRoot: sanitizeProjectRoot(r.projectRoot) }));

    const ws = this.currentWorkspacePath();
    const extVersion = typeof this.context.extension?.packageJSON?.version === "string"
      ? this.context.extension.packageJSON.version
      : "0.1.0";

    return {
      mode: "local-server",
      origin: "vscode",
      version: extVersion,
      generatedAt: new Date().toISOString(),
      sources: {
        claudeFiles: this.scanner.lastCounts.claudeFiles,
        codexFiles: this.scanner.lastCounts.codexFiles,
        ledgerFiles: this.ledger.lastFileCount + this.paseoLedger.lastFileCount,
        editorFiles: this.editorLedger.lastFileCount,
        opencodexEntries: ocxAll?.rawEntries ?? 0,
        opencodexGatewayUrl: gateway.url,
        opencodexGatewayConnected: gateway.connected,
        paseoHomesDetected,
        vscodeLedgerDetected: this.ledger.lastFileCount > 0,
      },
      records: sanitizedRecords,
      editorRecords: sanitizedEditor,
      openCodex: {
        summary: gateway.summary ?? ocx7d?.summary ?? null,
        summariesByRange: {
          today: ocxToday?.summary ?? null,
          "7d": ocx7d?.summary ?? null,
          "30d": ocx30d?.summary ?? null,
          all: ocxAll?.summary ?? null,
        },
        models: gateway.models,
        gatewayUrl: gateway.url,
        gatewayConnected: gateway.connected,
        gatewayError: gateway.error,
      },
      vscodeInfo: {
        operatingMode: this.operatingMode(),
        workspaceName: ws ? basename(ws) : null,
      },
    };
  }

  async setReportFilter(preset: TimeRangePreset, family: Family | "all"): Promise<void> {
    this.reportPreset = preset;
    this.reportFamily = family;
    this.emitChange();
  }

  async getAllEditorRecords() {
    const persisted = await this.editorLedger.loadAll();
    const live = this.editorTracker.peekInFlight();
    return live ? [...persisted, live] : persisted;
  }

  async getAllRecords() {
    const state = this.state ?? (await this.store.read());
    const [cliRecords, ledgerRecords] = await Promise.all([
      this.scanner.scanAll(state.accounts, 35),
      this.ledger.loadAll(),
    ]);
    const combined = [...cliRecords, ...ledgerRecords];
    if (this.operatingMode() === "opencodex") {
      const ocx = await this.ocxScanner.scan("all").catch(() => null);
      if (ocx) {
        for (const t of ocx.turns) {
          const overlapsCli = cliRecords.some(
            (c) => c.family === t.family && t.startedAtMs <= c.endedAtMs + 5_000 && t.endedAtMs >= c.startedAtMs - 5_000,
          );
          if (!overlapsCli) combined.push(t);
        }
      }
    }
    return combined;
  }

  async testOpenCodexGateway(): Promise<void> {
    const { url, apiKey } = this.opencodexConfig();
    const checkedAt = new Date().toISOString();
    if (!url) {
      this.ocxStatus = { ok: false, checkedAt, message: "Gateway URL not configured" };
      this.emitChange();
      void vscode.window.showWarningMessage("Pulse AI: Set pulse.opencodexUrl in Settings first.");
      return;
    }
    try {
      const [models, remoteUsage] = await Promise.all([
        testAndListOpenCodexModels(url, apiKey),
        fetchOpenCodexUsage(url, apiKey, "7d"),
      ]);
      this.ocxModels = models;
      if (remoteUsage) this.ocxRemoteTelemetry = remoteUsage;
      this.ocxStatus = { ok: true, checkedAt, message: `${models.length} model(s)` };
      this.emitChange();
      void vscode.window.showInformationMessage(`Pulse AI: OpenCodex connected (${models.length} model(s)).`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.ocxStatus = { ok: false, checkedAt, message };
      this.emitChange();
      void vscode.window.showErrorMessage(`Pulse AI: OpenCodex test failed — ${message}`);
    }
  }

  async buildSnapshot(): Promise<DashboardSnapshot> {
    const state = this.state ?? (await this.store.read());
    const [records, editorRecords, ocxLocal] = await Promise.all([
      this.getAllRecords(),
      this.getAllEditorRecords(),
      this.ocxScanner.scan("7d").catch(() => null),
    ]);
    const todayReport = aggregateTimeReport(records, { preset: "today" }, { projectGroups: state.projectGroups, editorRecords });
    const weekReport = aggregateTimeReport(records, { preset: "7d" }, { projectGroups: state.projectGroups, editorRecords });
    const activeReport = aggregateTimeReport(
      records,
      { preset: this.reportPreset, ...(this.reportFamily === "all" ? {} : { family: this.reportFamily }) },
      { projectGroups: state.projectGroups, editorRecords },
    );
    const ocxUrl = this.opencodexConfig().url;

    return {
      locale: this.resolvedLocale(),
      operatingMode: this.operatingMode(),
      workspacePath: this.currentWorkspacePath(),
      installed: this.installed,
      state,
      usage: Object.fromEntries(this.usage.entries()),
      todayReport,
      weekReport,
      activeReport,
      reportPreset: this.reportPreset,
      reportFamily: this.reportFamily,
      openCodex: {
        configured: this.operatingMode() === "opencodex" && Boolean(ocxUrl),
        url: ocxUrl,
        models: this.ocxModels,
        status: this.ocxStatus,
        telemetry: this.ocxRemoteTelemetry ?? ocxLocal?.summary ?? null,
      },
    };
  }

  async refreshStatusAndNotify(): Promise<void> {
    const state = this.state ?? (await this.store.read());
    const [records, editorRecords] = await Promise.all([this.getAllRecords(), this.getAllEditorRecords()]);
    const todayReport = aggregateTimeReport(records, { preset: "today" }, { projectGroups: state.projectGroups, editorRecords });
    this.timeStatusItem.text = `$(pulse) ${formatDurationMs(todayReport.totals.totalWorkMs)}`;
    this.timeStatusItem.tooltip =
      todayReport.totals.codingMs > 0
        ? `Pulse AI — Today Total: ${formatDurationMs(todayReport.totals.totalWorkMs)} (Coding: ${formatDurationMs(todayReport.totals.codingMs)} · AI: ${formatDurationMs(todayReport.totals.wallClockMs)})`
        : "Pulse AI — Today's project AI time (click to open dashboard)";

    const ws = this.currentWorkspacePath();
    const primary = resolveActiveAccount(state, "claude", ws) ?? resolveActiveAccount(state, "codex", ws);
    if (primary) {
      const u = this.usage.get(primary.id);
      const peak = u ? peakUsage(u.windows) : null;
      const pctText = peak ? ` · ${formatPercent(peak.usedPercent)}` : "";
      this.accountStatusItem.text = `$(account) ${FAMILY_LABEL[primary.family]}: ${primary.label}${pctText}`;
    } else {
      this.accountStatusItem.text = "$(account) Pulse AI";
    }
    this.emitChange();
  }

  async refreshQuotas(options: { manual: boolean; accountId?: string }): Promise<number> {
    const state = this.state ?? (await this.store.read());
    const targets = options.accountId
      ? state.accounts.filter((a) => a.id === options.accountId)
      : state.accounts.filter((a) => !a.disabled && this.installed.includes(a.family));

    let refreshed = 0;
    const threshold = vscode.workspace.getConfiguration("pulse").get<number>("alertThresholdPercent", 92);

    await Promise.all(
      targets.map(async (acc) => {
        const res = await fetchQuotaForAccount(acc, { manual: options.manual });
        if (!res) return;
        this.usage.set(acc.id, res);
        if (acc.family === "agy" && !res.cached) {
          this.lastAgyAutoAt = Date.now();
        }
        if (!res.error) refreshed += 1;

        const peak = peakUsage(res.windows);
        if (peak && threshold < 100 && peak.usedPercent >= threshold && !this.alertedAccounts.has(acc.id)) {
          this.alertedAccounts.add(acc.id);
          const action = await vscode.window.showWarningMessage(
            `Pulse AI: ${FAMILY_LABEL[acc.family]} (${acc.label}) is at ${formatPercent(peak.usedPercent)} usage.`,
            "Switch Account",
          );
          if (action === "Switch Account") void this.showSwitchAccountPicker();
        } else if (peak && peak.usedPercent < threshold - 5) {
          this.alertedAccounts.delete(acc.id);
        }
      }),
    );

    await saveUsageCache(this.usage);
    await this.refreshStatusAndNotify();
    return refreshed;
  }

  async setActiveAccount(family: Family, accountId: string): Promise<void> {
    const { state } = await this.store.update((draft) => {
      draft.activeByFamily[family] = accountId;
    });
    this.state = state;
    syncTerminalEnvironment(this.context, state, this.currentWorkspacePath());
    await this.refreshStatusAndNotify();
  }

  async pinCurrentWorkspace(accountId: string): Promise<void> {
    const ws = this.currentWorkspacePath();
    if (!ws) {
      void vscode.window.showWarningMessage("Open a workspace folder first to pin an account.");
      return;
    }
    const { state } = await this.store.update((draft) => {
      const target = draft.accounts.find((a) => a.id === accountId);
      if (!target || !policyOf(target.family).supportsFolderPinning) return;
      draft.folderPins = draft.folderPins.filter((p) => !(p.path === ws && draft.accounts.find((a) => a.id === p.accountId)?.family === target.family));
      draft.folderPins.push({ path: ws, accountId });
    });
    this.state = state;
    syncTerminalEnvironment(this.context, state, ws);
    await this.refreshStatusAndNotify();
    void vscode.window.showInformationMessage("Pinned current workspace folder to selected account.");
  }

  async showSwitchAccountPicker(): Promise<void> {
    const state = this.state ?? (await this.store.read());
    const ws = this.currentWorkspacePath();
    const items: Array<vscode.QuickPickItem & { account?: PulseAccount }> = [];

    for (const family of FAMILIES) {
      const policy = policyOf(family);
      const accounts = state.accounts.filter((a) => a.family === family && !a.disabled);
      if (accounts.length === 0) continue;
      const active = resolveActiveAccount(state, family, ws);
      items.push({ label: FAMILY_LABEL[family], kind: vscode.QuickPickItemKind.Separator });
      for (const acc of accounts) {
        const u = this.usage.get(acc.id);
        const peak = u ? peakUsage(u.windows) : null;
        const isCurrent = active?.id === acc.id;
        items.push({
          label: `${isCurrent ? "$(check) " : ""}${acc.label}`,
          description: peak ? `${formatPercent(peak.usedPercent)} used` : policy.refreshPolicy === "manual" ? "Manual refresh" : "",
          detail: acc.home ? `Isolated home: ${acc.home}` : "Default CLI login",
          account: acc,
        });
      }
    }

    const picked = await vscode.window.showQuickPick(items, {
      title: "Pulse AI — Switch Active Terminal Account",
      placeHolder: "Select an account to inject into integrated terminals",
    });
    if (!picked?.account) return;
    await this.setActiveAccount(picked.account.family, picked.account.id);
    void vscode.window.showInformationMessage(
      `Pulse AI: Active ${FAMILY_LABEL[picked.account.family]} account set to "${picked.account.label}" (applies to new terminals).`,
    );
  }

  async openTerminalWithActiveAccount(family?: Family): Promise<void> {
    const state = this.state ?? (await this.store.read());
    const chosenFamily = family ?? "claude";
    const active = resolveActiveAccount(state, chosenFamily, this.currentWorkspacePath());
    const envOverrides = active ? envForAccount(active) : {};
    const env: Record<string, string | null> = {};
    for (const [k, v] of Object.entries(envOverrides)) env[k] = v;

    const terminal = vscode.window.createTerminal({
      name: `Pulse · ${FAMILY_LABEL[chosenFamily]}${active ? ` (${active.label})` : ""}`,
      env,
    });
    terminal.show();
  }

  async copyDigest(preset: "today" | "7d"): Promise<void> {
    const state = this.state ?? (await this.store.read());
    const [records, editorRecords] = await Promise.all([this.getAllRecords(), this.getAllEditorRecords()]);
    const report = aggregateTimeReport(records, { preset }, { projectGroups: state.projectGroups, editorRecords });
    const digest = formatStandupDigest(report);
    await vscode.env.clipboard.writeText(digest);
    void vscode.window.showInformationMessage(
      `Pulse AI: Copied ${preset === "today" ? "daily" : "7-day"} standup digest to clipboard.`,
    );
  }

  async exportReport(format?: TimeExportFormat): Promise<void> {
    const chosenFormat: TimeExportFormat | undefined =
      format ??
      ((
        await vscode.window.showQuickPick(
          [
            { label: "Markdown (.md)", value: "markdown" as const },
            { label: "CSV (.csv, Excel-safe UTF-8)", value: "csv" as const },
            { label: "JSON (.json)", value: "json" as const },
          ],
          { title: "Pulse AI — Export Project Time Report" },
        )
      )?.value);
    if (!chosenFormat) return;

    const state = this.state ?? (await this.store.read());
    const [records, editorRecords] = await Promise.all([this.getAllRecords(), this.getAllEditorRecords()]);
    const report = aggregateTimeReport(
      records,
      { preset: this.reportPreset, ...(this.reportFamily === "all" ? {} : { family: this.reportFamily }) },
      { projectGroups: state.projectGroups, editorRecords },
    );
    const res = await buildTimeExport({
      report,
      records,
      format: chosenFormat,
      granularity: "summary",
      saveToDisk: true,
    });
    await vscode.env.clipboard.writeText(res.content);
    if (res.savedPath) {
      const openBtn = await vscode.window.showInformationMessage(
        `Pulse AI: Saved ${res.filename} & copied to clipboard.`,
        "Open File",
      );
      if (openBtn === "Open File") {
        const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(res.savedPath));
        await vscode.window.showTextDocument(doc);
      }
    }
  }

  async addProjectGroup(name: string, paths: string[]): Promise<void> {
    const cleanPaths = paths.map((p) => p.trim()).filter(Boolean);
    if (!name.trim() || cleanPaths.length === 0) return;
    const { state } = await this.store.update((draft) => {
      draft.projectGroups.push({ id: `grp_${randomUUID().slice(0, 8)}`, name: name.trim(), projectPaths: cleanPaths });
    });
    this.state = state;
    await this.refreshStatusAndNotify();
  }
}
