import { z } from "zod";
import type { Family } from "./policy";
import { MachineWindowQuotaSchema } from "./quota-share";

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
  machine: MachineWindowQuotaSchema.optional(),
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
