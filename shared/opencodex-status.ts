import type {
  OpenCodexAccountStatus,
  OpenCodexCredits,
  OpenCodexModelItem,
  OpenCodexProviderStatus,
  OpenCodexQuotaWindow,
  OpenCodexRuntimeStatus,
} from "./opencodex-schemas";

function clampPct(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.min(100, Math.max(0, Math.round(value * 10) / 10));
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function pickStr(...vals: unknown[]): string | null {
  for (const v of vals) {
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return null;
}

/** Normalizes OpenCodex reset timestamps (accepts Unix seconds, Unix ms, or ISO strings). */
export function normalizeOpenCodexResetAt(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    const ms = value < 10_000_000_000 ? value * 1000 : value;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return new Date(parsed).toISOString();
  }
  return null;
}

/** Extracts normalized quota windows, credits, and peak utilization from an OpenCodex quota DTO. */
export function extractOpenCodexQuota(rawQuota: unknown): {
  windows: OpenCodexQuotaWindow[];
  peakUsedPercent: number | null;
  credits: OpenCodexCredits | null;
  claudeExtraUsage: "enabled" | "disabled" | "exhausted" | null;
  updatedAt: string | null;
} {
  const q = asRecord(rawQuota);
  if (!q) {
    return { windows: [], peakUsedPercent: null, credits: null, claudeExtraUsage: null, updatedAt: null };
  }

  const windows: OpenCodexQuotaWindow[] = [];
  const pushWindow = (label: string, pctRaw: unknown, resetRaw: unknown, displayOnly = false) => {
    const pct = clampPct(pctRaw);
    const cleanLabel = label.trim();
    if (pct === null || !cleanLabel) return;
    windows.push({
      label: cleanLabel,
      usedPercent: pct,
      resetsAt: normalizeOpenCodexResetAt(resetRaw),
      displayOnly,
    });
  };

  if (q.fiveHourPercent !== undefined) {
    pushWindow("5h", q.fiveHourPercent, q.fiveHourResetAt);
  } else if (q.shortPercent !== undefined) {
    pushWindow("5h", q.shortPercent, q.shortResetAt);
  }
  pushWindow("Weekly", q.weeklyPercent, q.weeklyResetAt);
  pushWindow("Monthly", q.monthlyPercent, q.monthlyResetAt);

  const routedLabels = new Set<string>();
  if (Array.isArray(q.customWindows)) {
    for (const item of q.customWindows) {
      const w = asRecord(item);
      if (!w) continue;
      const rawLabel = pickStr(w.label);
      const label = pickStr(w.displayLabel, w.label);
      if (rawLabel) routedLabels.add(rawLabel);
      if (label) pushWindow(label, w.percent, w.resetAt, false);
    }
  }
  if (Array.isArray(q.displayWindows)) {
    for (const item of q.displayWindows) {
      const w = asRecord(item);
      if (!w) continue;
      const rawLabel = pickStr(w.label);
      if (rawLabel && routedLabels.has(rawLabel)) continue;
      const label = pickStr(w.displayLabel, w.label);
      if (label) pushWindow(label, w.percent, w.resetAt, true);
    }
  }

  let peakUsedPercent: number | null = null;
  const activeWindows = windows.filter((w) => !w.displayOnly);
  const peakPool = activeWindows.length > 0 ? activeWindows : windows;
  for (const w of peakPool) {
    if (peakUsedPercent === null || w.usedPercent > peakUsedPercent) {
      peakUsedPercent = w.usedPercent;
    }
  }

  let credits: OpenCodexCredits | null = null;
  const cUsd = asRecord(q.creditsUsd);
  if (cUsd && typeof cUsd.used === "number" && typeof cUsd.limit === "number") {
    credits = {
      used: Math.max(0, cUsd.used),
      limit: Math.max(0, cUsd.limit),
      remaining: typeof cUsd.remaining === "number" && Number.isFinite(cUsd.remaining) ? cUsd.remaining : null,
      percent: clampPct(cUsd.percent),
      unit: "usd",
      unlimited: cUsd.unlimited === true,
    };
  } else if (
    typeof q.kiroCreditsUsed === "number" &&
    Number.isFinite(q.kiroCreditsUsed) &&
    typeof q.kiroCreditsLimit === "number" &&
    Number.isFinite(q.kiroCreditsLimit)
  ) {
    const used = Math.max(0, q.kiroCreditsUsed);
    const limit = Math.max(0, q.kiroCreditsLimit);
    credits = {
      used,
      limit,
      remaining: Math.max(0, limit - used),
      percent: limit > 0 ? clampPct((used / limit) * 100) : null,
      unit: "credits",
      unlimited: false,
    };
  }

  const extraRaw = q.claudeExtraUsage;
  const claudeExtraUsage =
    extraRaw === "enabled" || extraRaw === "disabled" || extraRaw === "exhausted" ? extraRaw : null;

  return {
    windows,
    peakUsedPercent,
    credits,
    claudeExtraUsage,
    updatedAt: normalizeOpenCodexResetAt(q.updatedAt),
  };
}

export interface ParsedOpenCodexStatusJson {
  cliVersion: string | null;
  runtimeRole: string | null;
  proxyRunning: boolean;
  proxyUrl: string | null;
  proxyMessage: string | null;
  defaultProvider: string | null;
  localCredentialCount: number;
}

/** Parses `ocx status --json` output into proxy health, runtime role, and CLI metadata. */
export function parseOpenCodexStatusJson(raw: unknown): ParsedOpenCodexStatusJson {
  const obj = asRecord(raw);
  if (!obj) {
    return {
      cliVersion: null,
      runtimeRole: null,
      proxyRunning: false,
      proxyUrl: null,
      proxyMessage: null,
      defaultProvider: null,
      localCredentialCount: 0,
    };
  }
  const proxy = asRecord(obj.proxy);
  const startupRefusal = asRecord(proxy?.startupRefusal);
  const health = asRecord(proxy?.health);
  const dashboard = asRecord(obj.dashboard);
  const listen = asRecord(obj.listen);
  const versionSkew = asRecord(obj.versionSkew);
  const localCreds = asRecord(obj.localCredentials);

  const host = pickStr(listen?.hostname) ?? "127.0.0.1";
  const port = typeof listen?.port === "number" && Number.isFinite(listen.port) ? listen.port : null;
  const fallbackListenUrl = port !== null ? `http://${host}:${port}` : null;

  return {
    cliVersion: pickStr(versionSkew?.cliVersion, obj.cliVersion),
    runtimeRole: pickStr(obj.runtimeRole),
    proxyRunning: proxy?.running === true,
    proxyUrl: pickStr(dashboard?.url) ?? fallbackListenUrl,
    proxyMessage: pickStr(startupRefusal?.message, health?.message),
    defaultProvider: pickStr(obj.defaultProvider),
    localCredentialCount:
      typeof localCreds?.count === "number" && Number.isFinite(localCreds.count)
        ? Math.max(0, Math.round(localCreds.count))
        : 0,
  };
}

export interface ParsedOpenCodexProviderMeta {
  name: string;
  adapter: string | null;
  authMode: string | null;
  defaultModel: string | null;
  isDefault: boolean;
  active: boolean;
  modelCount: number;
}

/** Parses `ocx provider list --json` output into configured provider metadata. */
export function parseOpenCodexProviderListJson(raw: unknown): ParsedOpenCodexProviderMeta[] {
  const obj = asRecord(raw);
  if (!obj || !Array.isArray(obj.configured)) return [];
  const out: ParsedOpenCodexProviderMeta[] = [];
  for (const item of obj.configured) {
    const p = asRecord(item);
    const name = pickStr(p?.name);
    if (!p || !name) continue;
    const models = Array.isArray(p.models) ? p.models : [];
    out.push({
      name,
      adapter: pickStr(p.adapter),
      authMode: pickStr(p.authMode),
      defaultModel: pickStr(p.defaultModel),
      isDefault: p.isDefault === true,
      active: p.active !== false,
      modelCount: models.length,
    });
  }
  return out;
}

export interface ParsedOpenCodexProviderQuota {
  provider: string;
  label: string | null;
  source: string | null;
  windows: OpenCodexQuotaWindow[];
  peakUsedPercent: number | null;
  credits: OpenCodexCredits | null;
  claudeExtraUsage: "enabled" | "disabled" | "exhausted" | null;
  updatedAt: string | null;
}

/** Parses `ocx provider quota [--refresh] --json` reports into normalized provider quota entries. */
export function parseOpenCodexProviderQuotasJson(raw: unknown): ParsedOpenCodexProviderQuota[] {
  const obj = asRecord(raw);
  if (!obj || !Array.isArray(obj.reports)) return [];
  const out: ParsedOpenCodexProviderQuota[] = [];
  for (const item of obj.reports) {
    const r = asRecord(item);
    const provider = pickStr(r?.provider);
    if (!r || !provider) continue;
    const rawQuota = asRecord(r.quota);
    const agg = asRecord(r.aggregation);
    const currentAcct = asRecord(agg?.currentAccount);
    const currentAcctQuota = asRecord(currentAcct?.quota);
    const aggWeekly = asRecord(agg?.weekly);
    const aggShort = asRecord(agg?.short);
    const enrichedQuota = rawQuota
      ? {
          ...rawQuota,
          weeklyResetAt:
            rawQuota.weeklyResetAt ?? currentAcctQuota?.weeklyResetAt ?? aggWeekly?.nextRecoveryAt,
          fiveHourResetAt:
            rawQuota.fiveHourResetAt ?? currentAcctQuota?.fiveHourResetAt ?? currentAcctQuota?.shortResetAt ?? aggShort?.nextRecoveryAt,
          shortResetAt:
            rawQuota.shortResetAt ?? currentAcctQuota?.shortResetAt ?? aggShort?.nextRecoveryAt,
        }
      : r.quota;
    const extracted = extractOpenCodexQuota(enrichedQuota);
    out.push({
      provider,
      label: pickStr(r.label),
      source: pickStr(r.source),
      windows: extracted.windows,
      peakUsedPercent: extracted.peakUsedPercent,
      credits: extracted.credits,
      claudeExtraUsage: extracted.claudeExtraUsage,
      updatedAt: extracted.updatedAt ?? normalizeOpenCodexResetAt(r.updatedAt),
    });
  }
  return out;
}

/** Parses `ocx account list --quota [--refresh] --json` output into normalized accounts and routing notes. */
export function parseOpenCodexAccountListJson(raw: unknown): {
  accounts: OpenCodexAccountStatus[];
  notes: string[];
} {
  const obj = asRecord(raw);
  if (!obj) return { accounts: [], notes: [] };
  const rawAccounts = Array.isArray(obj.accounts) ? obj.accounts : [];
  const notes = Array.isArray(obj.notes)
    ? obj.notes.filter((n): n is string => typeof n === "string" && n.trim().length > 0).map((n) => n.trim())
    : [];

  const accounts: OpenCodexAccountStatus[] = [];
  for (const item of rawAccounts) {
    const a = asRecord(item);
    if (!a) continue;
    const provider = pickStr(a.provider);
    const id = pickStr(a.id);
    if (!provider || !id) continue;
    const typeRaw = a.type;
    const type: OpenCodexAccountStatus["type"] =
      typeRaw === "codex" || typeRaw === "oauth" || typeRaw === "api-key" ? typeRaw : "oauth";
    const displayId = id === "__main__" ? "main" : id;
    const label = pickStr(a.label, a.alias, a.email, a.masked, displayId) ?? displayId;
    const pauseDetails = asRecord(a.pauseDetails);
    const quotaUnavailable = a.quotaUnavailable === true;
    const extracted = quotaUnavailable
      ? { windows: [], peakUsedPercent: null, credits: null, claudeExtraUsage: null, updatedAt: null }
      : extractOpenCodexQuota(a.quota);

    accounts.push({
      provider,
      type,
      id,
      displayId,
      label,
      email: pickStr(a.email),
      plan: typeof a.plan === "string" && a.plan.trim() ? a.plan.trim() : null,
      masked: pickStr(a.masked),
      active: a.active === true,
      paused: a.paused === true,
      pauseReason: pickStr(pauseDetails?.reason),
      needsReauth: a.needsReauth === true,
      validationPending: a.validationPending === true,
      health: pickStr(a.health),
      priority: typeof a.priority === "number" && Number.isFinite(a.priority) ? a.priority : null,
      windows: extracted.windows,
      peakUsedPercent: extracted.peakUsedPercent,
      credits: extracted.credits,
      quotaUnavailable,
      quotaFailure: pickStr(a.quotaFailure),
      quotaUnknownReason: pickStr(a.quotaUnknownReason),
      quotaReadAt: normalizeOpenCodexResetAt(a.quotaReadAt) ?? extracted.updatedAt,
    });
  }

  return { accounts, notes };
}

/** Merges `ocx status`, `ocx provider list`, `ocx provider quota`, and `ocx account list` JSON payloads. */
export function mergeOpenCodexRuntimeStatus(input: {
  available: boolean;
  statusRaw?: unknown;
  providerListRaw?: unknown;
  providerQuotasRaw?: unknown;
  accountListRaw?: unknown;
  error?: string | null;
  nowMs?: number;
}): OpenCodexRuntimeStatus {
  const nowIso = new Date(input.nowMs ?? Date.now()).toISOString();
  if (!input.available) {
    return {
      source: "local-cli",
      available: false,
      cliVersion: null,
      runtimeRole: null,
      proxyRunning: false,
      proxyUrl: null,
      proxyMessage: null,
      defaultProvider: null,
      localCredentialCount: 0,
      providers: [],
      accounts: [],
      notes: [],
      error: input.error ?? "ocx CLI not found",
      updatedAt: nowIso,
    };
  }

  const status = parseOpenCodexStatusJson(input.statusRaw);
  const configuredProviders = parseOpenCodexProviderListJson(input.providerListRaw);
  const quotaReports = parseOpenCodexProviderQuotasJson(input.providerQuotasRaw);
  const { accounts, notes } = parseOpenCodexAccountListJson(input.accountListRaw);

  const byName = new Map<string, OpenCodexProviderStatus>();
  const ensureProvider = (name: string): OpenCodexProviderStatus => {
    let existing = byName.get(name);
    if (!existing) {
      existing = {
        name,
        label: null,
        adapter: null,
        authMode: null,
        defaultModel: null,
        isDefault: status.defaultProvider === name,
        active: true,
        modelCount: 0,
        quotaSource: null,
        windows: [],
        peakUsedPercent: null,
        credits: null,
        claudeExtraUsage: null,
        quotaUpdatedAt: null,
        accountCount: 0,
        readyAccountCount: 0,
      };
      byName.set(name, existing);
    }
    return existing;
  };

  for (const cfg of configuredProviders) {
    const p = ensureProvider(cfg.name);
    p.adapter = cfg.adapter;
    p.authMode = cfg.authMode;
    p.defaultModel = cfg.defaultModel;
    p.isDefault = cfg.isDefault || status.defaultProvider === cfg.name;
    p.active = cfg.active;
    p.modelCount = cfg.modelCount;
  }

  for (const q of quotaReports) {
    const p = ensureProvider(q.provider);
    if (q.label) p.label = q.label;
    p.quotaSource = q.source;
    p.windows = q.windows;
    p.peakUsedPercent = q.peakUsedPercent;
    p.credits = q.credits;
    p.claudeExtraUsage = q.claudeExtraUsage;
    p.quotaUpdatedAt = q.updatedAt;
  }

  for (const acc of accounts) {
    const p = ensureProvider(acc.provider);
    p.accountCount += 1;
    const ready =
      !acc.paused &&
      !acc.needsReauth &&
      !acc.validationPending &&
      (acc.peakUsedPercent === null || acc.peakUsedPercent < 100);
    if (ready) p.readyAccountCount += 1;
  }

  const providers = [...byName.values()].sort((a, b) => {
    if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1;
    const aRich = a.accountCount > 0 || a.windows.length > 0 ? 1 : 0;
    const bRich = b.accountCount > 0 || b.windows.length > 0 ? 1 : 0;
    if (aRich !== bRich) return bRich - aRich;
    return a.name.localeCompare(b.name);
  });

  return {
    source: "local-cli",
    available: true,
    cliVersion: status.cliVersion,
    runtimeRole: status.runtimeRole,
    proxyRunning: status.proxyRunning,
    proxyUrl: status.proxyUrl,
    proxyMessage: status.proxyMessage,
    defaultProvider: status.defaultProvider,
    localCredentialCount: status.localCredentialCount,
    providers,
    accounts,
    notes,
    error: input.error ?? null,
    updatedAt: nowIso,
  };
}

/** Merges public OpenCodex HTTP data-plane endpoints (`/healthz`, `/v1/models`, `/v1/hub-state`, `/v1/usage/windows`). */
export function mergeRemoteOpenCodexRuntimeStatus(input: {
  url: string;
  reachable: boolean;
  healthRaw?: unknown;
  models?: readonly OpenCodexModelItem[];
  hubStateRaw?: unknown;
  usageWindowsRaw?: unknown;
  authError?: string | null;
  error?: string | null;
  nowMs?: number;
}): OpenCodexRuntimeStatus {
  const nowIso = new Date(input.nowMs ?? Date.now()).toISOString();
  const health = asRecord(input.healthRaw);
  const hubState = asRecord(input.hubStateRaw);
  const healthVersion = pickStr(health?.version);
  const hubVersion = pickStr(hubState?.hubVersion);
  const authError = input.authError?.trim() || null;
  const err = authError ?? (input.error?.trim() || null);
  const proxyUrl = input.url.trim() || null;

  if (!input.reachable || authError) {
    return {
      source: "remote-gateway",
      available: input.reachable,
      cliVersion: hubVersion ?? healthVersion,
      runtimeRole: hubState ? "hub" : input.reachable ? "remote" : null,
      proxyRunning: false,
      proxyUrl,
      proxyMessage: err,
      defaultProvider: null,
      localCredentialCount: 0,
      providers: [],
      accounts: [],
      notes: [],
      error: err,
      updatedAt: nowIso,
    };
  }

  const byKey = new Map<string, OpenCodexProviderStatus>();
  const ensureProvider = (rawName: string): OpenCodexProviderStatus => {
    const clean = rawName.trim();
    const key = clean.toLowerCase();
    let existing = byKey.get(key);
    if (!existing) {
      existing = {
        name: clean,
        label: null,
        adapter: null,
        authMode: null,
        defaultModel: null,
        isDefault: false,
        active: true,
        modelCount: 0,
        quotaSource: null,
        windows: [],
        peakUsedPercent: null,
        credits: null,
        claudeExtraUsage: null,
        quotaUpdatedAt: null,
        accountCount: 0,
        readyAccountCount: 0,
      };
      byKey.set(key, existing);
    }
    return existing;
  };

  const oauthLoggedIn = new Set<string>();
  const rawOauth = Array.isArray(hubState?.oauth) ? hubState.oauth : [];
  for (const entry of rawOauth) {
    const o = asRecord(entry);
    const prov = pickStr(o?.provider);
    if (!prov || o?.loggedIn !== true) continue;
    oauthLoggedIn.add(prov.toLowerCase());
  }

  const rawProviders = Array.isArray(hubState?.providers) ? hubState.providers : [];
  for (const entry of rawProviders) {
    const p = asRecord(entry);
    const name = pickStr(p?.name);
    if (!p || !name || p.disabled === true) continue;
    const item = ensureProvider(name);
    item.adapter = pickStr(p.adapter);
    item.authMode = pickStr(p.authMode);
    const hasCred = p.hasCredential === true || oauthLoggedIn.has(name.toLowerCase());
    if (item.authMode === "key" && !hasCred) {
      item.active = false;
    }
  }

  for (const prov of oauthLoggedIn) {
    const item = ensureProvider(prov);
    if (!item.authMode) item.authMode = "oauth";
    item.active = true;
  }

  const namedModelCounts = new Map<string, { rawName: string; count: number }>();
  let fallbackGatewayCount = 0;
  for (const m of input.models ?? []) {
    const prov = m.provider?.trim();
    if (!prov) {
      fallbackGatewayCount += 1;
      continue;
    }
    const key = prov.toLowerCase();
    const cur = namedModelCounts.get(key);
    if (cur) cur.count += 1;
    else namedModelCounts.set(key, { rawName: prov, count: 1 });
  }

  for (const [, { rawName, count }] of namedModelCounts) {
    const item = ensureProvider(rawName);
    item.modelCount = count;
    item.active = true;
  }
  if (byKey.size === 0 && fallbackGatewayCount > 0) {
    const gw = ensureProvider("gateway");
    gw.label = "OpenCodex Gateway";
    gw.modelCount = fallbackGatewayCount;
  }

  const usageObj = asRecord(input.usageWindowsRaw);
  const rawWindows = Array.isArray(usageObj?.windows) ? usageObj.windows : [];
  for (const entry of rawWindows) {
    const w = asRecord(entry);
    if (!w) continue;
    const pct = clampPct(w.percent);
    const rawProv = pickStr(w.provider) ?? "openai";
    const provKey = rawProv.toLowerCase();
    const targetName =
      provKey === "chatgpt" && byKey.has("openai") && !byKey.has("chatgpt")
        ? "openai"
        : rawProv;
    const item = ensureProvider(targetName);
    item.quotaSource = "hub-usage-windows";
    const rawLabel = pickStr(w.label) ?? "Quota";
    const strippedLabel = rawLabel.toLowerCase().startsWith(`${provKey} `)
      ? rawLabel.slice(rawProv.length + 1).trim() || rawLabel
      : rawLabel;
    if (pct !== null) {
      item.windows.push({
        label: strippedLabel,
        usedPercent: pct,
        resetsAt: normalizeOpenCodexResetAt(w.resetsAt),
        displayOnly: false,
      });
    }
  }

  for (const item of byKey.values()) {
    let peak: number | null = null;
    for (const w of item.windows) {
      if (peak === null || w.usedPercent > peak) peak = w.usedPercent;
    }
    item.peakUsedPercent = peak;
  }

  const providers = [...byKey.values()].sort((a, b) => {
    const aRich = a.windows.length > 0 || a.modelCount > 0 ? 1 : 0;
    const bRich = b.windows.length > 0 || b.modelCount > 0 ? 1 : 0;
    if (aRich !== bRich) return bRich - aRich;
    return a.name.localeCompare(b.name);
  });

  return {
    source: "remote-gateway",
    available: true,
    cliVersion: hubVersion ?? healthVersion,
    runtimeRole: hubState ? "hub" : "remote",
    proxyRunning: true,
    proxyUrl,
    proxyMessage: null,
    defaultProvider: null,
    localCredentialCount: 0,
    providers,
    accounts: [],
    notes: [],
    error: err,
    updatedAt: nowIso,
  };
}
