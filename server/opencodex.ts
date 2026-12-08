import { readFile, stat } from "node:fs/promises";
import {
  matchOpenCodexProviderKey,
  mergeOpenCodexRuntimeStatus,
  mergeRemoteOpenCodexRuntimeStatus,
  normalizeOpenCodexUrl,
  parseOpenCodexModelsResponse,
  parseOpenCodexStatusJson,
  parseOpenCodexUsageJsonl,
  parseOpenCodexUsageReportJson,
  type OpenCodexModelItem,
  type OpenCodexRange,
  type OpenCodexRuntimeStatus,
  type OpenCodexTelemetrySummary,
} from "../shared/opencodex";
import type { TurnRecord } from "../shared/time-model";
import { openCodexUsageLogPath } from "./paths";
import { run, stripAnsi, type RunResult } from "./process";

const REDIRECT_REJECTED_MESSAGE = "OpenCodex gateway redirect rejected to protect credentials";

export class GatewayRedirectError extends Error {
  constructor(message = REDIRECT_REJECTED_MESSAGE) {
    super(message);
    this.name = "GatewayRedirectError";
  }
}

function isRedirectResponse(res: Response): boolean {
  return res.type === "opaqueredirect" || (res.status >= 300 && res.status < 400);
}

function isRedirectFailure(error: unknown): boolean {
  if (error instanceof GatewayRedirectError) return true;
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current != null; depth++) {
    const msg = current instanceof Error ? current.message : typeof current === "string" ? current : "";
    if (/redirect/i.test(msg)) return true;
    current = typeof current === "object" ? (current as { cause?: unknown }).cause : null;
  }
  return false;
}

async function fetchGatewayNoRedirect(
  fetchImpl: typeof fetch,
  endpoint: string,
  headers: Record<string, string>,
  timeoutMs: number,
): Promise<Response> {
  let res: Response;
  try {
    res = await fetchImpl(endpoint, {
      method: "GET",
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    if (isRedirectFailure(error)) {
      throw new GatewayRedirectError(REDIRECT_REJECTED_MESSAGE);
    }
    throw error;
  }
  if (isRedirectResponse(res)) {
    throw new GatewayRedirectError(`${REDIRECT_REJECTED_MESSAGE} (HTTP ${res.status})`);
  }
  return res;
}

function buildGatewayHeaders(apiKey?: string): Record<string, string> {
  const headers: Record<string, string> = { Accept: "application/json" };
  const key = (apiKey ?? "").trim();
  if (key) {
    headers.Authorization = `Bearer ${key}`;
    headers["x-opencodex-api-key"] = key;
  }
  return headers;
}

export async function fetchOpenCodexModels(
  url: string,
  apiKey?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<OpenCodexModelItem[]> {
  const normalized = normalizeOpenCodexUrl(url);
  const res = await fetchGatewayNoRedirect(fetchImpl, `${normalized.v1}/models`, buildGatewayHeaders(apiKey), 8_000);
  if (!res.ok) {
    throw new Error(`OpenCodex gateway returned HTTP ${res.status}`);
  }
  const data = await res.json().catch(() => ({}));
  return parseOpenCodexModelsResponse(data);
}

export async function fetchOpenCodexUsage(
  url: string,
  apiKey: string | undefined,
  range: OpenCodexRange = "7d",
  fetchImpl: typeof fetch = fetch,
  provider?: string,
): Promise<OpenCodexTelemetrySummary | null> {
  let normalized: { root: string; v1: string; origin: string };
  try {
    normalized = normalizeOpenCodexUrl(url);
  } catch {
    return null;
  }
  const provParam = provider?.trim() ? `&provider=${encodeURIComponent(provider.trim())}` : "";
  const candidates = [
    `${normalized.v1}/usage?range=${encodeURIComponent(range)}${provParam}`,
    `${normalized.root}/api/usage?range=${encodeURIComponent(range)}${provParam}`,
  ];
  const headers = buildGatewayHeaders(apiKey);
  for (const endpoint of candidates) {
    try {
      const res = await fetchGatewayNoRedirect(fetchImpl, endpoint, headers, 6_000);
      if (!res.ok) continue;
      const body = await res.json().catch(() => null);
      const parsed = parseOpenCodexUsageReportJson(body, "gateway-api");
      if (parsed) return parsed;
    } catch (error) {
      if (error instanceof GatewayRedirectError) return null;
      // Try next endpoint / return null cleanly
    }
  }
  return null;
}

interface LocalCacheEntry {
  file: string;
  range: OpenCodexRange;
  mtimeMs: number;
  size: number;
  turns: TurnRecord[];
  summary: OpenCodexTelemetrySummary;
}

let cachedLocal: LocalCacheEntry | null = null;

/** Reads and parses `~/.opencodex/usage.jsonl` with mtime+size caching. */
export async function readLocalOpenCodexTelemetry(
  range: OpenCodexRange = "7d",
  filePath: string = openCodexUsageLogPath(),
): Promise<{ turns: TurnRecord[]; summary: OpenCodexTelemetrySummary } | null> {
  let info;
  try {
    info = await stat(filePath);
  } catch {
    return null;
  }
  if (!info.isFile() || info.size === 0) return null;

  if (
    cachedLocal &&
    cachedLocal.file === filePath &&
    cachedLocal.range === range &&
    cachedLocal.mtimeMs === info.mtimeMs &&
    cachedLocal.size === info.size
  ) {
    return { turns: cachedLocal.turns, summary: cachedLocal.summary };
  }

  const raw = await readFile(filePath, "utf8").catch(() => "");
  if (!raw.trim()) return null;

  const parsed = parseOpenCodexUsageJsonl(raw, { range });
  if (parsed.rawEntries === 0) return null;

  cachedLocal = {
    file: filePath,
    range,
    mtimeMs: info.mtimeMs,
    size: info.size,
    turns: parsed.turns,
    summary: parsed.summary,
  };
  return { turns: parsed.turns, summary: parsed.summary };
}

export type OpenCodexCliRunner = (
  command: string,
  args: readonly string[],
  options: { env?: NodeJS.ProcessEnv; timeoutMs?: number },
) => Promise<RunResult>;

const OCX_FAST_TIMEOUT_MS = 8_000;
const OCX_QUOTA_TIMEOUT_MS = 15_000;
const OCX_REFRESH_TIMEOUT_MS = 25_000;

export function parseCliJson(stdout: string): unknown | null {
  const clean = stripAnsi(stdout).trim();
  if (!clean) return null;
  try {
    return JSON.parse(clean);
  } catch {
    const firstObj = clean.indexOf("{");
    const lastObj = clean.lastIndexOf("}");
    if (firstObj >= 0 && lastObj > firstObj) {
      try {
        return JSON.parse(clean.slice(firstObj, lastObj + 1));
      } catch {
        // Fall through to array/null check.
      }
    }
    const firstArr = clean.indexOf("[");
    const lastArr = clean.lastIndexOf("]");
    if (firstArr >= 0 && lastArr > firstArr) {
      try {
        return JSON.parse(clean.slice(firstArr, lastArr + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

function isMissingCliResult(res: RunResult): boolean {
  if (res.stdout.trim() || res.timedOut) return false;
  if (res.code === 127) return true;
  if (res.code === null) {
    return !res.stderr.trim() || /enoent|not found|no such file|cannot find/i.test(res.stderr);
  }
  return /enoent|command not found/i.test(res.stderr);
}

function summarizeCliFailure(label: string, res: RunResult): string {
  if (res.timedOut) return `${label} timed out`;
  const detail = stripAnsi(res.stderr).trim().split("\n")[0]?.trim();
  if (detail) return `${label}: ${detail}`;
  return `${label} failed${res.code === null ? "" : ` (exit ${res.code})`}`;
}

/** Executes read-only `ocx usage --range <range> --json` locally to fetch catalog-priced per-provider totals. */
export async function fetchLocalOpenCodexCliUsage(options: {
  command: string;
  env?: NodeJS.ProcessEnv;
  range?: OpenCodexRange;
  provider?: string;
  runner?: OpenCodexCliRunner;
}): Promise<OpenCodexTelemetrySummary | null> {
  const runCli: OpenCodexCliRunner =
    options.runner ?? ((cmd, args, opts) => run(cmd, args, { env: opts.env, timeoutMs: opts.timeoutMs }));
  const range = options.range ?? "7d";
  const args = ["usage", "--range", range];
  if (options.provider?.trim()) {
    args.push("--provider", options.provider.trim());
  }
  args.push("--json");
  try {
    const res = await runCli(options.command, args, { env: options.env, timeoutMs: OCX_FAST_TIMEOUT_MS });
    if (res.timedOut || res.code !== 0) return null;
    const parsedJson = parseCliJson(res.stdout);
    return parseOpenCodexUsageReportJson(parsedJson, "local-cli");
  } catch {
    return null;
  }
}

/**
 * Combines `ocx usage --json` (authoritative pricing catalog, throughput, and per-provider totals)
 * with local `usage.jsonl` metrics (TTFT, duration, and failure counts).
 */
export function mergeLocalOpenCodexTelemetry(
  cliSummary: OpenCodexTelemetrySummary | null,
  jsonlSummary: OpenCodexTelemetrySummary | null,
): OpenCodexTelemetrySummary | null {
  if (!cliSummary) return jsonlSummary;
  if (!jsonlSummary) return cliSummary;
  if (cliSummary.requests === 0 && jsonlSummary.requests > 0) return jsonlSummary;

  const baseProviders = cliSummary.providers.length > 0 ? cliSummary.providers : jsonlSummary.providers;
  const providers = baseProviders.map((p) => {
    const j = jsonlSummary.providers.find((cand) => matchOpenCodexProviderKey(cand.provider, p.provider));
    if (!j) return p;
    return {
      ...p,
      failedRequests: Math.max(p.failedRequests, j.failedRequests),
      avgTtftMs: p.avgTtftMs ?? j.avgTtftMs,
      avgDurationMs: p.avgDurationMs ?? j.avgDurationMs,
      estimatedCostUsd: p.estimatedCostUsd ?? j.estimatedCostUsd,
    };
  });

  const models = cliSummary.models.map((m) => {
    const j = jsonlSummary.models.find(
      (cand) =>
        cand.model.toLowerCase() === m.model.toLowerCase() &&
        matchOpenCodexProviderKey(cand.provider, m.provider),
    );
    if (!j) return m;
    return {
      ...m,
      failedRequests: Math.max(m.failedRequests, j.failedRequests),
      avgTtftMs: m.avgTtftMs ?? j.avgTtftMs,
      avgDurationMs: m.avgDurationMs ?? j.avgDurationMs,
      estimatedCostUsd: m.estimatedCostUsd ?? j.estimatedCostUsd,
    };
  });

  return {
    ...cliSummary,
    failedRequests: Math.max(cliSummary.failedRequests, jsonlSummary.failedRequests),
    avgTtftMs: cliSummary.avgTtftMs ?? jsonlSummary.avgTtftMs,
    avgDurationMs: cliSummary.avgDurationMs ?? jsonlSummary.avgDurationMs,
    estimatedCostUsd: cliSummary.estimatedCostUsd ?? jsonlSummary.estimatedCostUsd,
    providers,
    models,
  };
}

/**
 * Probes OpenCodex runtime status, configured providers, provider quota reports,
 * and pooled account quotas using read-only `ocx ... --json` commands.
 */
export async function probeOpenCodexRuntime(options: {
  command: string;
  env?: NodeJS.ProcessEnv;
  refresh?: boolean;
  runner?: OpenCodexCliRunner;
  nowMs?: number;
}): Promise<OpenCodexRuntimeStatus> {
  const runCli: OpenCodexCliRunner =
    options.runner ?? ((cmd, args, opts) => run(cmd, args, { env: opts.env, timeoutMs: opts.timeoutMs }));
  const nowMs = options.nowMs ?? Date.now();
  const execOpts = { env: options.env, timeoutMs: OCX_FAST_TIMEOUT_MS };

  const [statusRes, providerListRes] = await Promise.all([
    runCli(options.command, ["status", "--json"], execOpts),
    runCli(options.command, ["provider", "list", "--json"], execOpts),
  ]);

  const statusRaw = parseCliJson(statusRes.stdout);
  const providerListRaw = parseCliJson(providerListRes.stdout);

  if (!statusRaw && !providerListRaw && (isMissingCliResult(statusRes) || isMissingCliResult(providerListRes))) {
    return mergeOpenCodexRuntimeStatus({
      available: false,
      error: "ocx CLI not found",
      nowMs,
    });
  }

  const errors: string[] = [];
  if (!statusRaw) {
    errors.push(summarizeCliFailure("ocx status", statusRes));
  }
  if (!providerListRaw) {
    errors.push(summarizeCliFailure("ocx provider list", providerListRes));
  }

  const parsedStatus = parseOpenCodexStatusJson(statusRaw);
  let providerQuotasRaw: unknown = undefined;
  let accountListRaw: unknown = undefined;

  if (parsedStatus.proxyRunning) {
    const refreshArgs = options.refresh ? ["--refresh"] : [];
    const quotaOpts = {
      env: options.env,
      timeoutMs: options.refresh ? OCX_REFRESH_TIMEOUT_MS : OCX_QUOTA_TIMEOUT_MS,
    };
    const [quotasRes, accountsRes] = await Promise.all([
      runCli(options.command, ["provider", "quota", ...refreshArgs, "--json"], quotaOpts),
      runCli(options.command, ["account", "list", "--quota", ...refreshArgs, "--json"], quotaOpts),
    ]);
    providerQuotasRaw = parseCliJson(quotasRes.stdout);
    accountListRaw = parseCliJson(accountsRes.stdout);
    if (!providerQuotasRaw) {
      errors.push(summarizeCliFailure("ocx provider quota", quotasRes));
    }
    if (!accountListRaw) {
      errors.push(summarizeCliFailure("ocx account list", accountsRes));
    }
  }

  return mergeOpenCodexRuntimeStatus({
    available: true,
    statusRaw,
    providerListRaw,
    providerQuotasRaw,
    accountListRaw,
    error: errors.length > 0 ? errors.join(" · ") : null,
    nowMs,
  });
}

type RemoteJsonResult =
  | { ok: true; status: number; body: unknown }
  | { ok: false; error: string; redirected?: boolean };

async function getRemoteJson(
  fetchImpl: typeof fetch,
  endpoint: string,
  headers: Record<string, string>,
): Promise<RemoteJsonResult> {
  try {
    const res = await fetchGatewayNoRedirect(fetchImpl, endpoint, headers, 7_000);
    const body = await res.json().catch(() => null);
    return { ok: true, status: res.status, body };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
      redirected: error instanceof GatewayRedirectError,
    };
  }
}

/**
 * Probes a remote OpenCodex gateway via public HTTP data-plane endpoints
 * (`/healthz`, `/v1/models`, `/v1/hub-state`, `/v1/usage/windows`) without invoking local `ocx`.
 */
export async function probeRemoteOpenCodexGateway(options: {
  url: string;
  apiKey?: string;
  fetchImpl?: typeof fetch;
  nowMs?: number;
}): Promise<{ status: OpenCodexRuntimeStatus; models: OpenCodexModelItem[] | null }> {
  const nowMs = options.nowMs ?? Date.now();
  let normalized: { root: string; v1: string; origin: string };
  try {
    normalized = normalizeOpenCodexUrl(options.url);
  } catch {
    return {
      status: mergeRemoteOpenCodexRuntimeStatus({
        url: options.url,
        reachable: false,
        error: options.url.trim() ? "Invalid gateway URL" : null,
        nowMs,
      }),
      models: null,
    };
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  const publicHeaders = buildGatewayHeaders();
  const authHeaders = buildGatewayHeaders(options.apiKey);

  const [healthRes, modelsRes, hubStateRes, windowsRes] = await Promise.all([
    getRemoteJson(fetchImpl, `${normalized.root}/healthz`, publicHeaders),
    getRemoteJson(fetchImpl, `${normalized.v1}/models`, authHeaders),
    getRemoteJson(fetchImpl, `${normalized.v1}/hub-state`, authHeaders),
    getRemoteJson(fetchImpl, `${normalized.v1}/usage/windows`, authHeaders),
  ]);

  let authError: string | null = null;
  let error: string | null = null;
  let models: OpenCodexModelItem[] | null = null;

  const redirectedErr =
    (!modelsRes.ok && modelsRes.redirected ? modelsRes.error : null) ??
    (!hubStateRes.ok && hubStateRes.redirected ? hubStateRes.error : null) ??
    (!windowsRes.ok && windowsRes.redirected ? windowsRes.error : null) ??
    (!healthRes.ok && healthRes.redirected ? healthRes.error : null);

  if (redirectedErr) {
    authError = redirectedErr;
  } else if (modelsRes.ok) {
    if (modelsRes.status === 401 || modelsRes.status === 403) {
      authError = `Gateway authentication failed (HTTP ${modelsRes.status}). Check your OpenCodex API key.`;
    } else if (modelsRes.status >= 200 && modelsRes.status < 300) {
      models = parseOpenCodexModelsResponse(modelsRes.body);
    } else if (modelsRes.status >= 400) {
      error = `Gateway /v1/models returned HTTP ${modelsRes.status}`;
    }
  } else {
    error = modelsRes.error;
  }

  const healthRaw = healthRes.ok && healthRes.status >= 200 && healthRes.status < 300 ? healthRes.body : undefined;
  const hubStateRaw = !redirectedErr && hubStateRes.ok && hubStateRes.status === 200 ? hubStateRes.body : undefined;
  const usageWindowsRaw = !redirectedErr && windowsRes.ok && windowsRes.status === 200 ? windowsRes.body : undefined;
  const reachable = Boolean(healthRaw !== undefined || modelsRes.ok);

  if (!reachable && !error) {
    error =
      (!modelsRes.ok ? modelsRes.error : null) ??
      (!healthRes.ok ? healthRes.error : null) ??
      "Gateway unreachable";
  }

  return {
    status: mergeRemoteOpenCodexRuntimeStatus({
      url: normalized.root,
      reachable,
      healthRaw,
      models: models ?? [],
      hubStateRaw,
      usageWindowsRaw,
      authError,
      error,
      nowMs,
    }),
    models,
  };
}
