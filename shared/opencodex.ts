import { z } from "zod";
import type { Family } from "./policy";
import { estimateTokenCostUsd, roundUsd } from "./pricing";
import type { TurnOutcome, TurnRecord } from "./time-model";

export const OpenCodexConnectionModeSchema = z.enum(["local", "gateway"]);
export type OpenCodexConnectionMode = z.infer<typeof OpenCodexConnectionModeSchema>;

/** Resolves explicit connection mode, defaulting to "gateway" if a gateway URL/profile is configured. */
export function resolveOpenCodexConnectionMode(
  explicit: OpenCodexConnectionMode | null | undefined,
  hasGatewayTarget: boolean,
): OpenCodexConnectionMode {
  if (explicit === "local" || explicit === "gateway") return explicit;
  return hasGatewayTarget ? "gateway" : "local";
}

export const OpenCodexProfileSchema = z.object({
  id: z.string(),
  name: z.string().trim().min(1).max(60),
  url: z.string().trim().min(1).max(500),
  hasApiKey: z.boolean().default(false),
});
export type OpenCodexProfile = z.infer<typeof OpenCodexProfileSchema>;

export const OpenCodexStoredProfileSchema = z.object({
  id: z.string(),
  name: z.string().trim().min(1).max(60),
  url: z.string().trim().min(1).max(500),
  apiKey: z.string().trim().max(500).default(""),
  apiKeyOrigin: z.string().trim().max(500).optional(),
});
export type OpenCodexStoredProfile = z.infer<typeof OpenCodexStoredProfileSchema>;

export const OpenCodexModelItemSchema = z.object({
  id: z.string(),
  provider: z.string().nullable().default(null),
});
export type OpenCodexModelItem = z.infer<typeof OpenCodexModelItemSchema>;

export const OpenCodexRangeSchema = z.enum(["today", "7d", "30d", "all"]);
export type OpenCodexRange = z.infer<typeof OpenCodexRangeSchema>;

export const OpenCodexTelemetryModelSchema = z.object({
  provider: z.string(),
  model: z.string(),
  requests: z.number().int().nonnegative(),
  failedRequests: z.number().int().nonnegative().default(0),
  totalTokens: z.number().nonnegative(),
  inputTokens: z.number().nonnegative(),
  outputTokens: z.number().nonnegative(),
  cachedInputTokens: z.number().nonnegative(),
  cacheHitRatePct: z.number().nullable().default(null),
  avgTtftMs: z.number().nullable().default(null),
  avgDurationMs: z.number().nullable().default(null),
  throughputTps: z.number().nullable().default(null),
  estimatedCostUsd: z.number().nullable().default(null),
});
export type OpenCodexTelemetryModel = z.infer<typeof OpenCodexTelemetryModelSchema>;

export const OpenCodexTelemetryProviderSchema = z.object({
  provider: z.string(),
  requests: z.number().int().nonnegative(),
  failedRequests: z.number().int().nonnegative().default(0),
  totalTokens: z.number().nonnegative(),
  inputTokens: z.number().nonnegative(),
  outputTokens: z.number().nonnegative(),
  cachedInputTokens: z.number().nonnegative(),
  cacheHitRatePct: z.number().nullable().default(null),
  avgTtftMs: z.number().nullable().default(null),
  avgDurationMs: z.number().nullable().default(null),
  throughputTps: z.number().nullable().default(null),
  estimatedCostUsd: z.number().nullable().default(null),
  sharePct: z.number().min(0).max(100).nullable().default(null),
  modelCount: z.number().int().nonnegative().default(0),
});
export type OpenCodexTelemetryProvider = z.infer<typeof OpenCodexTelemetryProviderSchema>;

export const OpenCodexTelemetrySummarySchema = z.object({
  source: z.enum(["local-jsonl", "local-cli", "gateway-api", "none"]),
  range: OpenCodexRangeSchema,
  requests: z.number().int().nonnegative(),
  failedRequests: z.number().int().nonnegative().default(0),
  totalTokens: z.number().nonnegative(),
  inputTokens: z.number().nonnegative(),
  outputTokens: z.number().nonnegative(),
  cachedInputTokens: z.number().nonnegative(),
  reasoningOutputTokens: z.number().nonnegative().default(0),
  cacheHitRatePct: z.number().nullable().default(null),
  avgTtftMs: z.number().nullable().default(null),
  avgDurationMs: z.number().nullable().default(null),
  estimatedCostUsd: z.number().nullable().default(null),
  providers: z.array(OpenCodexTelemetryProviderSchema).default([]),
  models: z.array(OpenCodexTelemetryModelSchema).default([]),
  updatedAt: z.string(),
});
export type OpenCodexTelemetrySummary = z.infer<typeof OpenCodexTelemetrySummarySchema>;

export const OpenCodexQuotaWindowSchema = z.object({
  label: z.string(),
  usedPercent: z.number().min(0).max(100),
  resetsAt: z.string().nullable().default(null),
  displayOnly: z.boolean().default(false),
});
export type OpenCodexQuotaWindow = z.infer<typeof OpenCodexQuotaWindowSchema>;

export const OpenCodexCreditsSchema = z.object({
  used: z.number().nonnegative(),
  limit: z.number().nonnegative(),
  remaining: z.number().nullable().default(null),
  percent: z.number().min(0).max(100).nullable().default(null),
  unit: z.enum(["usd", "credits"]).default("usd"),
  unlimited: z.boolean().default(false),
});
export type OpenCodexCredits = z.infer<typeof OpenCodexCreditsSchema>;

export const OpenCodexAccountStatusSchema = z.object({
  provider: z.string(),
  type: z.enum(["codex", "oauth", "api-key"]),
  id: z.string(),
  displayId: z.string(),
  label: z.string(),
  email: z.string().nullable().default(null),
  plan: z.string().nullable().default(null),
  masked: z.string().nullable().default(null),
  active: z.boolean().default(false),
  paused: z.boolean().default(false),
  pauseReason: z.string().nullable().default(null),
  needsReauth: z.boolean().default(false),
  validationPending: z.boolean().default(false),
  health: z.string().nullable().default(null),
  priority: z.number().nullable().default(null),
  windows: z.array(OpenCodexQuotaWindowSchema).default([]),
  peakUsedPercent: z.number().min(0).max(100).nullable().default(null),
  credits: OpenCodexCreditsSchema.nullable().default(null),
  quotaUnavailable: z.boolean().default(false),
  quotaFailure: z.string().nullable().default(null),
  quotaUnknownReason: z.string().nullable().default(null),
  quotaReadAt: z.string().nullable().default(null),
});
export type OpenCodexAccountStatus = z.infer<typeof OpenCodexAccountStatusSchema>;

export const OpenCodexProviderStatusSchema = z.object({
  name: z.string(),
  label: z.string().nullable().default(null),
  adapter: z.string().nullable().default(null),
  authMode: z.string().nullable().default(null),
  defaultModel: z.string().nullable().default(null),
  isDefault: z.boolean().default(false),
  active: z.boolean().default(true),
  modelCount: z.number().int().nonnegative().default(0),
  quotaSource: z.string().nullable().default(null),
  windows: z.array(OpenCodexQuotaWindowSchema).default([]),
  peakUsedPercent: z.number().min(0).max(100).nullable().default(null),
  credits: OpenCodexCreditsSchema.nullable().default(null),
  claudeExtraUsage: z.enum(["enabled", "disabled", "exhausted"]).nullable().default(null),
  quotaUpdatedAt: z.string().nullable().default(null),
  accountCount: z.number().int().nonnegative().default(0),
  readyAccountCount: z.number().int().nonnegative().default(0),
});
export type OpenCodexProviderStatus = z.infer<typeof OpenCodexProviderStatusSchema>;

export const OpenCodexRuntimeStatusSchema = z.object({
  source: z.enum(["local-cli", "remote-gateway"]).default("local-cli"),
  available: z.boolean(),
  cliVersion: z.string().nullable().default(null),
  runtimeRole: z.string().nullable().default(null),
  proxyRunning: z.boolean().default(false),
  proxyUrl: z.string().nullable().default(null),
  proxyMessage: z.string().nullable().default(null),
  defaultProvider: z.string().nullable().default(null),
  localCredentialCount: z.number().int().nonnegative().default(0),
  providers: z.array(OpenCodexProviderStatusSchema).default([]),
  accounts: z.array(OpenCodexAccountStatusSchema).default([]),
  notes: z.array(z.string()).default([]),
  error: z.string().nullable().default(null),
  updatedAt: z.string(),
});
export type OpenCodexRuntimeStatus = z.infer<typeof OpenCodexRuntimeStatusSchema>;

function normalizeGatewayAuthority(protocol: "http:" | "https:", authority: string): string {
  if (!authority || /\s/.test(authority)) {
    throw new Error("Invalid gateway URL");
  }
  if (authority.includes("@")) {
    throw new Error("Gateway URL must not include credentials");
  }
  if (authority.includes("\\")) {
    throw new Error("Invalid gateway URL");
  }
  const match = authority.startsWith("[")
    ? authority.match(/^(\[[0-9a-fA-F:]+\])(?::([0-9]+))?$/)
    : authority.match(/^([^:\s]+)(?::([0-9]+))?$/);
  if (!match) {
    throw new Error("Invalid gateway URL");
  }
  const host = match[1]!.toLowerCase();
  const portRaw = match[2];
  if (!portRaw) return host;
  const port = Number(portRaw);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error("Invalid gateway URL port");
  }
  if ((protocol === "http:" && port === 80) || (protocol === "https:" && port === 443)) {
    return host;
  }
  return `${host}:${port}`;
}

export function normalizeOpenCodexUrl(raw: string): { root: string; v1: string; origin: string } {
  const clean = raw.trim().replace(/\/+$/, "");
  if (!/^https?:\/\//i.test(clean)) {
    throw new Error("Gateway URL must start with http:// or https://");
  }
  const match = clean.match(/^(https?):\/\/([^/?#]*)([^?#]*)(.*)$/i);
  if (!match) {
    throw new Error("Invalid gateway URL");
  }
  const protocol = `${match[1]!.toLowerCase()}:` as "http:" | "https:";
  const authority = match[2] ?? "";
  const pathname = match[3] ?? "";
  const tail = match[4] ?? "";
  if (tail.startsWith("?") || tail.startsWith("#")) {
    throw new Error("Gateway URL must not include query parameters or fragments");
  }
  const normalizedAuthority = normalizeGatewayAuthority(protocol, authority);
  const origin = `${protocol}//${normalizedAuthority}`;
  const path = pathname.replace(/\/+$/, "");
  const basePath = path.endsWith("/v1") ? path.slice(0, -3) : path;
  const root = `${origin}${basePath}`;
  const v1 = `${root}/v1`;
  return { root, v1, origin };
}

/** Returns the normalized scheme+host+port origin for a gateway URL, or null if empty/invalid. */
export function openCodexGatewayOrigin(raw: string | null | undefined): string | null {
  if (!raw || !raw.trim()) return null;
  try {
    return normalizeOpenCodexUrl(raw).origin;
  } catch {
    return null;
  }
}

/**
 * Returns the trimmed API key only when its recorded (or fallback) gateway origin matches the target URL origin.
 * Prevents credentials from being sent to a different gateway after a URL change.
 */
export function resolveBoundOpenCodexApiKey(options: {
  targetUrl: string;
  key: string;
  keyOrigin?: string | null;
  fallbackUrl?: string | null;
}): string {
  const cleanKey = options.key.trim();
  if (!cleanKey) return "";
  const targetOrigin = openCodexGatewayOrigin(options.targetUrl);
  if (!targetOrigin) return "";
  const boundOrigin = openCodexGatewayOrigin(options.keyOrigin) ?? openCodexGatewayOrigin(options.fallbackUrl);
  return boundOrigin === targetOrigin ? cleanKey : "";
}

const PROVIDER_ALIAS_GROUPS: ReadonlyArray<readonly string[]> = [
  ["openai", "chatgpt", "codex"],
  ["anthropic", "claude"],
  ["google", "gemini", "antigravity", "agy"],
  ["xai", "grok"],
];

function canonicalOpenCodexProviderAlias(name: string): string {
  const clean = name.trim().toLowerCase();
  for (const group of PROVIDER_ALIAS_GROUPS) {
    if (group.includes(clean)) return group[0]!;
  }
  return clean;
}

/** Matches OpenCodex provider names across common aliases (e.g. `openai` <-> `chatgpt`, `anthropic` <-> `claude`). */
export function matchOpenCodexProviderKey(a: string, b: string): boolean {
  const cleanA = a.trim().toLowerCase();
  const cleanB = b.trim().toLowerCase();
  if (!cleanA || !cleanB) return false;
  return cleanA === cleanB || canonicalOpenCodexProviderAlias(cleanA) === canonicalOpenCodexProviderAlias(cleanB);
}

export function mapOpenCodexFamily(
  provider?: string | null,
  client?: string | null,
  model?: string | null,
): Family {
  const p = (provider ?? "").toLowerCase();
  const c = (client ?? "").toLowerCase();
  const m = (model ?? "").toLowerCase();
  if (p.includes("anthropic") || p.includes("claude") || c.includes("claude") || m.includes("claude")) {
    return "claude";
  }
  if (p.includes("xai") || p.includes("grok") || c.includes("grok") || m.includes("grok")) {
    return "grok";
  }
  if (p.includes("google") || p.includes("gemini") || p.includes("antigravity") || p === "agy" || m.includes("gemini")) {
    return "agy";
  }
  return "codex";
}

export function parseOpenCodexModelsResponse(raw: unknown): OpenCodexModelItem[] {
  if (!raw || typeof raw !== "object") return [];
  const obj = raw as { data?: unknown; models?: unknown };
  const list = Array.isArray(obj.data) ? obj.data : Array.isArray(obj.models) ? obj.models : [];
  const seen = new Map<string, OpenCodexModelItem>();

  for (const item of list) {
    if (typeof item === "string") {
      const id = item.trim();
      if (id && !seen.has(id)) seen.set(id, { id, provider: null });
      continue;
    }
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const id = typeof rec.id === "string" ? rec.id.trim() : typeof rec.model === "string" ? rec.model.trim() : "";
    if (!id) continue;
    const prov =
      typeof rec.owned_by === "string"
        ? rec.owned_by.trim() || null
        : typeof rec.provider === "string"
          ? rec.provider.trim() || null
          : null;
    if (!seen.has(id)) seen.set(id, { id, provider: prov });
  }

  return [...seen.values()].sort((a, b) => a.id.localeCompare(b.id));
}

export function formatTokensCompact(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(Math.round(n));
}

function stableHex(seed: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < seed.length; i += 1) {
    const c = seed.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return (h1 >>> 0).toString(16).padStart(8, "0") + (h2 >>> 0).toString(16).padStart(8, "0");
}

function localDateKeyTz(ms: number, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(ms));
  const y = parts.find((p) => p.type === "year")?.value ?? "1970";
  const m = parts.find((p) => p.type === "month")?.value ?? "01";
  const d = parts.find((p) => p.type === "day")?.value ?? "01";
  return `${y}-${m}-${d}`;
}

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

function pickStr(...vals: unknown[]): string | null {
  for (const v of vals) {
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return null;
}

/**
 * Parses `~/.opencodex/usage.jsonl` entries into both synthetic `TurnRecord[]` (for unified time
 * ledgers) and rich OpenCodex telemetry (tokens, cache hit %, TTFT, failure counts).
 */
export function parseOpenCodexUsageJsonl(
  raw: string,
  options: { range?: OpenCodexRange; nowMs?: number; timeZone?: string } = {},
): { turns: TurnRecord[]; summary: OpenCodexTelemetrySummary; rawEntries: number } {
  const range = options.range ?? "7d";
  const nowMs = options.nowMs ?? Date.now();
  const timeZone = options.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? "UTC";

  const today = localDateKeyTz(nowMs, timeZone);
  const fromDate =
    range === "today"
      ? today
      : range === "7d"
        ? localDateKeyTz(nowMs - 6 * 86_400_000, timeZone)
        : range === "30d"
          ? localDateKeyTz(nowMs - 29 * 86_400_000, timeZone)
          : null;

  const lines = String(raw ?? "").split("\n");
  const turns: TurnRecord[] = [];
  let rawEntries = 0;

  let requests = 0;
  let failedRequests = 0;
  let totalTokens = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let cachedInputTokens = 0;
  let reasoningOutputTokens = 0;
  let totalCostUsd = 0;
  let ttftSum = 0;
  let ttftCount = 0;
  let durSum = 0;
  let durCount = 0;

  interface ModelAcc {
    provider: string;
    model: string;
    requests: number;
    failedRequests: number;
    totalTokens: number;
    inputTokens: number;
    outputTokens: number;
    cachedInputTokens: number;
    costUsd: number;
    ttftSum: number;
    ttftCount: number;
    durSum: number;
    durCount: number;
  }
  const modelsMap = new Map<string, ModelAcc>();
  interface ProviderAcc {
    provider: string;
    models: Set<string>;
    requests: number;
    failedRequests: number;
    totalTokens: number;
    inputTokens: number;
    outputTokens: number;
    cachedInputTokens: number;
    costUsd: number;
    ttftSum: number;
    ttftCount: number;
    durSum: number;
    durCount: number;
  }
  const providersMap = new Map<string, ProviderAcc>();

  for (const line of lines) {
    if (!line.trim()) continue;
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (!obj || typeof obj !== "object") continue;

    const ts = num(obj.timestamp);
    const dur = num(obj.durationMs);
    if (ts <= 0 || dur < 0) continue;
    rawEntries += 1;

    if (fromDate) {
      const dayKey = localDateKeyTz(ts, timeZone);
      if (dayKey < fromDate || dayKey > today) continue;
    }

    const providerStr = pickStr(obj.provider) ?? "openai";
    const clientStr = pickStr(obj.client);
    const modelStr = pickStr(obj.servedModel, obj.resolvedModel, obj.model, obj.requestedModel) ?? "default";
    const status = typeof obj.status === "number" ? obj.status : 200;
    const isInterrupted = status === 499;
    const isFailed = !isInterrupted && (status >= 400 || status === 0);
    const outcome: TurnOutcome = isInterrupted ? "interrupted" : isFailed ? "failed" : "completed";

    const family = mapOpenCodexFamily(providerStr, clientStr, modelStr);
    const reqId = pickStr(obj.requestId) ?? stableHex(`${ts}:${dur}:${modelStr}`);
    const convId = pickStr(obj.conversationId) ?? reqId;
    const startedAtMs = Math.max(0, Math.round(ts));
    const clampedDur = Math.min(Math.round(dur), 2 * 60 * 60_000);
    const endedAtMs = startedAtMs + clampedDur;

    const u = obj.usage && typeof obj.usage === "object" ? (obj.usage as Record<string, unknown>) : {};
    const inTok = num(u.inputTokens);
    const outTok = num(u.outputTokens);
    const cachedTok = Math.max(num(u.cachedInputTokens), num(u.cacheReadInputTokens));
    const cacheWriteTok = Math.max(num(u.cacheWriteInputTokens), num(u.cacheCreationInputTokens));
    const reasonTok = num(u.reasoningOutputTokens);
    const totTok = Math.max(num(obj.totalTokens), num(u.totalTokens), inTok + outTok);
    const inputIsUncached =
      cachedTok === 0 ||
      (num(obj.totalTokens) > 0 && num(obj.totalTokens) >= inTok + cachedTok + outTok - 2) ||
      (family === "claude" && inTok < cachedTok);
    const uncachedIn = inputIsUncached ? inTok : Math.max(0, inTok - cachedTok);
    const cost = estimateTokenCostUsd(modelStr, family, {
      inputTokens: uncachedIn,
      outputTokens: outTok,
      cacheReadTokens: cachedTok,
      cacheWriteTokens: cacheWriteTok,
    });
    const firstOut = typeof obj.firstOutputMs === "number" && obj.firstOutputMs > 0 && obj.firstOutputMs <= clampedDur + 5_000
      ? obj.firstOutputMs
      : null;

    if (clampedDur >= 500) {
      turns.push({
        id: `ocx-${stableHex(reqId)}`,
        projectId: "proj-opencodex-gateway",
        projectName: "opencodex-gateway",
        projectRoot: "/opencodex-gateway",
        workspaceId: null,
        agentId: `opencodex:${convId}`,
        provider: "opencodex",
        family,
        model: modelStr,
        accountId: "opencodex",
        accountLabel: "OpenCodex",
        startedAtMs,
        endedAtMs,
        durationMs: clampedDur,
        outcome,
        background: false,
        ...(cost.totalTokens > 0
          ? {
              inputTokens: uncachedIn,
              outputTokens: outTok,
              cacheReadTokens: cachedTok,
              cacheWriteTokens: cacheWriteTok,
              reasoningTokens: reasonTok,
              totalTokens: cost.totalTokens,
              estimatedCostUsd: cost.billableCostUsd,
              cacheSavingsUsd: cost.cacheSavingsUsd,
            }
          : {}),
      });
    }

    requests += 1;
    if (isFailed || isInterrupted) failedRequests += 1;
    totalTokens += totTok;
    inputTokens += inTok;
    outputTokens += outTok;
    cachedInputTokens += cachedTok;
    reasoningOutputTokens += reasonTok;
    totalCostUsd += cost.billableCostUsd;
    if (firstOut !== null) {
      ttftSum += firstOut;
      ttftCount += 1;
    }
    if (clampedDur > 0) {
      durSum += clampedDur;
      durCount += 1;
    }

    const key = `${providerStr}:${modelStr}`;
    let m = modelsMap.get(key);
    if (!m) {
      m = {
        provider: providerStr,
        model: modelStr,
        requests: 0,
        failedRequests: 0,
        totalTokens: 0,
        inputTokens: 0,
        outputTokens: 0,
        cachedInputTokens: 0,
        costUsd: 0,
        ttftSum: 0,
        ttftCount: 0,
        durSum: 0,
        durCount: 0,
      };
      modelsMap.set(key, m);
    }
    m.requests += 1;
    if (isFailed || isInterrupted) m.failedRequests += 1;
    m.totalTokens += totTok;
    m.inputTokens += inTok;
    m.outputTokens += outTok;
    m.cachedInputTokens += cachedTok;
    m.costUsd += cost.billableCostUsd;
    if (firstOut !== null) {
      m.ttftSum += firstOut;
      m.ttftCount += 1;
    }
    if (clampedDur > 0) {
      m.durSum += clampedDur;
      m.durCount += 1;
    }

    const provKey = providerStr.toLowerCase();
    let p = providersMap.get(provKey);
    if (!p) {
      p = {
        provider: providerStr,
        models: new Set<string>(),
        requests: 0,
        failedRequests: 0,
        totalTokens: 0,
        inputTokens: 0,
        outputTokens: 0,
        cachedInputTokens: 0,
        costUsd: 0,
        ttftSum: 0,
        ttftCount: 0,
        durSum: 0,
        durCount: 0,
      };
      providersMap.set(provKey, p);
    }
    p.models.add(modelStr);
    p.requests += 1;
    if (isFailed || isInterrupted) p.failedRequests += 1;
    p.totalTokens += totTok;
    p.inputTokens += inTok;
    p.outputTokens += outTok;
    p.cachedInputTokens += cachedTok;
    p.costUsd += cost.billableCostUsd;
    if (firstOut !== null) {
      p.ttftSum += firstOut;
      p.ttftCount += 1;
    }
    if (clampedDur > 0) {
      p.durSum += clampedDur;
      p.durCount += 1;
    }
  }

  const models: OpenCodexTelemetryModel[] = [...modelsMap.values()]
    .map((m) => ({
      provider: m.provider,
      model: m.model,
      requests: m.requests,
      failedRequests: m.failedRequests,
      totalTokens: m.totalTokens,
      inputTokens: m.inputTokens,
      outputTokens: m.outputTokens,
      cachedInputTokens: m.cachedInputTokens,
      cacheHitRatePct: m.inputTokens > 0 ? Math.min(100, Math.round((m.cachedInputTokens / m.inputTokens) * 1000) / 10) : null,
      avgTtftMs: m.ttftCount > 0 ? Math.round(m.ttftSum / m.ttftCount) : null,
      avgDurationMs: m.durCount > 0 ? Math.round(m.durSum / m.durCount) : null,
      throughputTps: null,
      estimatedCostUsd: m.costUsd > 0 ? roundUsd(m.costUsd) : null,
    }))
    .sort((a, b) => b.totalTokens - a.totalTokens || b.requests - a.requests);

  const providers: OpenCodexTelemetryProvider[] = [...providersMap.values()]
    .map((p) => {
      const shareRaw =
        totalTokens > 0
          ? (p.totalTokens / totalTokens) * 100
          : requests > 0
            ? (p.requests / requests) * 100
            : null;
      return {
        provider: p.provider,
        requests: p.requests,
        failedRequests: p.failedRequests,
        totalTokens: p.totalTokens,
        inputTokens: p.inputTokens,
        outputTokens: p.outputTokens,
        cachedInputTokens: p.cachedInputTokens,
        cacheHitRatePct: p.inputTokens > 0 ? Math.min(100, Math.round((p.cachedInputTokens / p.inputTokens) * 1000) / 10) : null,
        avgTtftMs: p.ttftCount > 0 ? Math.round(p.ttftSum / p.ttftCount) : null,
        avgDurationMs: p.durCount > 0 ? Math.round(p.durSum / p.durCount) : null,
        throughputTps: null,
        estimatedCostUsd: p.costUsd > 0 ? roundUsd(p.costUsd) : null,
        sharePct: shareRaw !== null ? Math.min(100, Math.max(0, Math.round(shareRaw * 10) / 10)) : null,
        modelCount: p.models.size,
      };
    })
    .sort((a, b) => b.totalTokens - a.totalTokens || b.requests - a.requests);

  return {
    turns,
    rawEntries,
    summary: {
      source: "local-jsonl",
      range,
      requests,
      failedRequests,
      totalTokens,
      inputTokens,
      outputTokens,
      cachedInputTokens,
      reasoningOutputTokens,
      cacheHitRatePct: inputTokens > 0 ? Math.min(100, Math.round((cachedInputTokens / inputTokens) * 1000) / 10) : null,
      avgTtftMs: ttftCount > 0 ? Math.round(ttftSum / ttftCount) : null,
      avgDurationMs: durCount > 0 ? Math.round(durSum / durCount) : null,
      estimatedCostUsd: totalCostUsd > 0 ? roundUsd(totalCostUsd) : null,
      providers,
      models,
      updatedAt: new Date(nowMs).toISOString(),
    },
  };
}

/** Parses `ocx usage --json` or gateway `GET /v1/usage` JSON responses. */
export function parseOpenCodexUsageReportJson(
  raw: unknown,
  source: "local-jsonl" | "local-cli" | "gateway-api" = "local-jsonl",
): OpenCodexTelemetrySummary | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const s = obj.summary && typeof obj.summary === "object" ? (obj.summary as Record<string, unknown>) : null;
  if (!s || typeof s.requests !== "number") return null;

  const rangeRaw = typeof obj.range === "string" ? obj.range : "30d";
  const range: OpenCodexRange =
    rangeRaw === "today" || rangeRaw === "1d"
      ? "today"
      : rangeRaw === "7d"
        ? "7d"
        : rangeRaw === "all"
          ? "all"
          : "30d";

  const inTok = num(s.inputTokens);
  const cachedTok = Math.max(num(s.cachedInputTokens), num(s.cacheReadInputTokens));
  const outTok = num(s.outputTokens);
  const totTok = Math.max(num(s.totalTokens), inTok + outTok);
  const estCost = typeof s.estimatedCostUsd === "number" && Number.isFinite(s.estimatedCostUsd) ? s.estimatedCostUsd : null;

  const rawModels = Array.isArray(obj.models) ? obj.models : [];
  const models: OpenCodexTelemetryModel[] = [];
  for (const item of rawModels) {
    if (!item || typeof item !== "object") continue;
    const m = item as Record<string, unknown>;
    const modelName = typeof m.model === "string" ? m.model.trim() : "";
    if (!modelName) continue;
    const mIn = num(m.inputTokens);
    const mCached = Math.max(num(m.cachedInputTokens), num(m.cacheReadInputTokens));
    const mHit =
      typeof m.cacheHitRate === "number" && Number.isFinite(m.cacheHitRate)
        ? Math.min(100, Math.round(m.cacheHitRate * 1000) / 10)
        : mIn > 0
          ? Math.min(100, Math.round((mCached / mIn) * 1000) / 10)
          : null;
    models.push({
      provider: typeof m.provider === "string" ? m.provider : "openai",
      model: modelName,
      requests: Math.max(0, Math.round(num(m.requests))),
      failedRequests: 0,
      totalTokens: Math.max(num(m.totalTokens), mIn + num(m.outputTokens)),
      inputTokens: mIn,
      outputTokens: num(m.outputTokens),
      cachedInputTokens: mCached,
      cacheHitRatePct: mHit,
      avgTtftMs: null,
      avgDurationMs: null,
      throughputTps:
        typeof m.throughputTokensPerSec === "number" && Number.isFinite(m.throughputTokensPerSec)
          ? Math.round(m.throughputTokensPerSec * 10) / 10
          : null,
      estimatedCostUsd:
        typeof m.estimatedCostUsd === "number" && Number.isFinite(m.estimatedCostUsd) ? m.estimatedCostUsd : null,
    });
  }

  models.sort((a, b) => b.totalTokens - a.totalTokens || b.requests - a.requests);

  const sumReqs = Math.max(0, Math.round(num(s.requests)));
  const modelCountByProv = new Map<string, number>();
  for (const m of models) {
    const k = m.provider.toLowerCase();
    modelCountByProv.set(k, (modelCountByProv.get(k) ?? 0) + 1);
  }

  const rawProviders = Array.isArray(obj.providers) ? obj.providers : [];
  const providers: OpenCodexTelemetryProvider[] = [];
  for (const item of rawProviders) {
    if (!item || typeof item !== "object") continue;
    const p = item as Record<string, unknown>;
    const provName = pickStr(p.provider);
    if (!provName) continue;
    const pReqs = Math.max(0, Math.round(num(p.requests)));
    const pIn = num(p.inputTokens);
    const pOut = num(p.outputTokens);
    const pCached = Math.max(num(p.cachedInputTokens), num(p.cacheReadInputTokens));
    const pTok = Math.max(num(p.totalTokens), pIn + pOut);
    const pHit =
      typeof p.cacheHitRate === "number" && Number.isFinite(p.cacheHitRate)
        ? Math.min(100, Math.max(0, Math.round(p.cacheHitRate * 1000) / 10))
        : pIn > 0
          ? Math.min(100, Math.round((pCached / pIn) * 1000) / 10)
          : null;
    const pShare =
      typeof p.shareRatio === "number" && Number.isFinite(p.shareRatio)
        ? Math.min(100, Math.max(0, Math.round(p.shareRatio * 1000) / 10))
        : totTok > 0
          ? Math.min(100, Math.round((pTok / totTok) * 1000) / 10)
          : sumReqs > 0
            ? Math.min(100, Math.round((pReqs / sumReqs) * 1000) / 10)
            : null;
    providers.push({
      provider: provName,
      requests: pReqs,
      failedRequests: 0,
      totalTokens: pTok,
      inputTokens: pIn,
      outputTokens: pOut,
      cachedInputTokens: pCached,
      cacheHitRatePct: pHit,
      avgTtftMs: null,
      avgDurationMs: null,
      throughputTps:
        typeof p.throughputTokensPerSec === "number" && Number.isFinite(p.throughputTokensPerSec)
          ? Math.round(p.throughputTokensPerSec * 10) / 10
          : null,
      estimatedCostUsd:
        typeof p.estimatedCostUsd === "number" && Number.isFinite(p.estimatedCostUsd) ? p.estimatedCostUsd : null,
      sharePct: pShare,
      modelCount: modelCountByProv.get(provName.toLowerCase()) ?? 0,
    });
  }

  // Synthesize per-provider rollup from `models[]` when older gateways omit `providers[]`.
  if (providers.length === 0 && models.length > 0) {
    const rollup = new Map<
      string,
      {
        provider: string;
        requests: number;
        totalTokens: number;
        inputTokens: number;
        outputTokens: number;
        cachedInputTokens: number;
        cost: number;
        hasCost: boolean;
        modelCount: number;
      }
    >();
    for (const m of models) {
      const k = m.provider.toLowerCase();
      let acc = rollup.get(k);
      if (!acc) {
        acc = {
          provider: m.provider,
          requests: 0,
          totalTokens: 0,
          inputTokens: 0,
          outputTokens: 0,
          cachedInputTokens: 0,
          cost: 0,
          hasCost: false,
          modelCount: 0,
        };
        rollup.set(k, acc);
      }
      acc.requests += m.requests;
      acc.totalTokens += m.totalTokens;
      acc.inputTokens += m.inputTokens;
      acc.outputTokens += m.outputTokens;
      acc.cachedInputTokens += m.cachedInputTokens;
      if (m.estimatedCostUsd !== null) {
        acc.cost += m.estimatedCostUsd;
        acc.hasCost = true;
      }
      acc.modelCount += 1;
    }
    for (const acc of rollup.values()) {
      const shareRaw =
        totTok > 0
          ? (acc.totalTokens / totTok) * 100
          : sumReqs > 0
            ? (acc.requests / sumReqs) * 100
            : null;
      providers.push({
        provider: acc.provider,
        requests: acc.requests,
        failedRequests: 0,
        totalTokens: acc.totalTokens,
        inputTokens: acc.inputTokens,
        outputTokens: acc.outputTokens,
        cachedInputTokens: acc.cachedInputTokens,
        cacheHitRatePct:
          acc.inputTokens > 0 ? Math.min(100, Math.round((acc.cachedInputTokens / acc.inputTokens) * 1000) / 10) : null,
        avgTtftMs: null,
        avgDurationMs: null,
        throughputTps: null,
        estimatedCostUsd: acc.hasCost ? roundUsd(acc.cost) : null,
        sharePct: shareRaw !== null ? Math.min(100, Math.max(0, Math.round(shareRaw * 10) / 10)) : null,
        modelCount: acc.modelCount,
      });
    }
  }

  providers.sort((a, b) => b.totalTokens - a.totalTokens || b.requests - a.requests);

  const generatedMs = typeof obj.generatedAt === "number" && Number.isFinite(obj.generatedAt) ? obj.generatedAt : Date.now();
  return {
    source,
    range,
    requests: sumReqs,
    failedRequests: 0,
    totalTokens: totTok,
    inputTokens: inTok,
    outputTokens: outTok,
    cachedInputTokens: cachedTok,
    reasoningOutputTokens: num(s.reasoningOutputTokens),
    cacheHitRatePct: inTok > 0 ? Math.min(100, Math.round((cachedTok / inTok) * 1000) / 10) : null,
    avgTtftMs: null,
    avgDurationMs: null,
    estimatedCostUsd: estCost,
    providers,
    models,
    updatedAt: new Date(generatedMs).toISOString(),
  };
}

function clampPct(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.min(100, Math.max(0, Math.round(value * 10) / 10));
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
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
