import { z } from "zod";
import type { Family, OpenCodexTelemetrySummary } from "./model";
import { normalizeSyncUrl } from "./sync";
import type { TimeFilter, TurnRecord } from "./time-model";

const TelemetryFamilySchema = z.enum(["claude", "codex", "agy", "grok"]);
const TelemetryPresetSchema = z.enum(["today", "week", "7d", "30d", "month", "all", "custom"]);
const TelemetryOutcomeSchema = z.enum(["completed", "failed", "canceled", "interrupted"]);

export const OtelStatusSchema = z.object({
  enabled: z.boolean().default(false),
  configured: z.boolean().default(false),
  endpointOrigin: z.string().nullable().default(null),
  serviceName: z.string().default("paseo-pulse"),
  exportedCount: z.number().int().nonnegative().default(0),
  failedCount: z.number().int().nonnegative().default(0),
  lastExportAt: z.string().nullable().default(null),
  lastError: z.string().nullable().default(null),
});
export type OtelStatus = z.infer<typeof OtelStatusSchema>;

export const OtelTestResultSchema = z.object({
  ok: z.literal(true),
  endpoint: z.string(),
  httpStatus: z.number().int().nonnegative(),
  latencyMs: z.number().nonnegative(),
});
export type OtelTestResult = z.infer<typeof OtelTestResultSchema>;

export const TelemetryLogsQuerySchema = z.object({
  preset: TelemetryPresetSchema.default("7d"),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  projectId: z.string().optional(),
  groupId: z.string().optional(),
  family: TelemetryFamilySchema.optional(),
  accountId: z.string().optional(),
  includeBackground: z.boolean().optional(),
  outcome: TelemetryOutcomeSchema.optional(),
  model: z.string().trim().max(120).optional(),
  search: z.string().trim().max(120).optional(),
  limit: z.number().int().min(1).max(500).default(100),
  offset: z.number().int().min(0).default(0),
});
export type TelemetryLogsQuery = z.infer<typeof TelemetryLogsQuerySchema>;

// Compile-time guard ensuring TelemetryLogsQuery remains assignable to TimeFilter.
const _assertQueryIsTimeFilter: TelemetryLogsQuery extends TimeFilter ? true : never = true;
void _assertQueryIsTimeFilter;

export const TelemetryLatencySummarySchema = z.object({
  totalCount: z.number().int().nonnegative(),
  completedCount: z.number().int().nonnegative(),
  failedCount: z.number().int().nonnegative(),
  canceledCount: z.number().int().nonnegative(),
  interruptedCount: z.number().int().nonnegative(),
  errorRatePct: z.number().min(0).max(100),
  avgDurationMs: z.number().nonnegative(),
  p50DurationMs: z.number().nonnegative(),
  p95DurationMs: z.number().nonnegative(),
  p99DurationMs: z.number().nonnegative(),
  maxDurationMs: z.number().nonnegative(),
  totalTokens: z.number().nonnegative(),
  inputTokens: z.number().nonnegative(),
  outputTokens: z.number().nonnegative(),
  cacheReadTokens: z.number().nonnegative(),
  cacheWriteTokens: z.number().nonnegative(),
  cacheHitRatePct: z.number().min(0).max(100),
  estimatedCostUsd: z.number().nonnegative(),
  cacheSavingsUsd: z.number().nonnegative(),
  avgTokensPerSec: z.number().nonnegative(),
});
export type TelemetryLatencySummary = z.infer<typeof TelemetryLatencySummarySchema>;

export const TelemetryLogEntrySchema = z.object({
  id: z.string(),
  startedAtMs: z.number().int().nonnegative(),
  endedAtMs: z.number().int().nonnegative(),
  durationMs: z.number().nonnegative(),
  outcome: TelemetryOutcomeSchema,
  family: TelemetryFamilySchema,
  provider: z.string(),
  model: z.string().nullable(),
  projectId: z.string(),
  projectName: z.string(),
  projectRoot: z.string(),
  groupName: z.string().nullable(),
  accountLabel: z.string().nullable(),
  deviceLabel: z.string().nullable(),
  background: z.boolean(),
  inputTokens: z.number().nonnegative(),
  outputTokens: z.number().nonnegative(),
  cacheReadTokens: z.number().nonnegative(),
  cacheWriteTokens: z.number().nonnegative(),
  reasoningTokens: z.number().nonnegative(),
  totalTokens: z.number().nonnegative(),
  estimatedCostUsd: z.number().nonnegative(),
  cacheSavingsUsd: z.number().nonnegative(),
  tokensPerSec: z.number().nonnegative(),
  errorMessage: z.string().nullable(),
});
export type TelemetryLogEntry = z.infer<typeof TelemetryLogEntrySchema>;

export const TelemetryLogsResponseSchema = z.object({
  generatedAt: z.string(),
  totalMatched: z.number().int().nonnegative(),
  limit: z.number().int().positive(),
  offset: z.number().int().nonnegative(),
  hasMore: z.boolean(),
  summary: TelemetryLatencySummarySchema,
  availableModels: z.array(z.string()),
  entries: z.array(TelemetryLogEntrySchema),
});
export type TelemetryLogsResponse = z.infer<typeof TelemetryLogsResponseSchema>;

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function roundUsdTotal(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function recordCacheWriteTokens(rec: TurnRecord): number {
  return rec.cacheWriteTokens ?? (rec.cacheWrite5mTokens ?? 0) + (rec.cacheWrite1hTokens ?? 0);
}

function recordTotalTokens(rec: TurnRecord): number {
  if (rec.totalTokens !== undefined) return rec.totalTokens;
  return (
    (rec.inputTokens ?? 0) +
    (rec.outputTokens ?? 0) +
    (rec.cacheReadTokens ?? 0) +
    recordCacheWriteTokens(rec) +
    (rec.reasoningTokens ?? 0)
  );
}

/**
 * Normalizes an OTLP/HTTP trace collector endpoint URL without depending on DOM `URL`.
 * Public hosts require `https://`; localhost and RFC1918/internal hosts allow `http://`.
 */
export function normalizeOtelEndpoint(raw: string): {
  endpoint: string;
  origin: string;
  isLocalOrPrivate: boolean;
} {
  let normalized: { root: string; origin: string; isLocalOrPrivate: boolean };
  try {
    normalized = normalizeSyncUrl(raw);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(msg.replace(/Pulse Sync URLs?/gi, "OTLP endpoint"));
  }
  const endpoint = normalized.root.toLowerCase().endsWith("/v1/traces")
    ? normalized.root
    : `${normalized.root}/v1/traces`;
  return {
    endpoint,
    origin: normalized.origin,
    isLocalOrPrivate: normalized.isLocalOrPrivate,
  };
}

export function otelEndpointOrigin(raw: string | null | undefined): string | null {
  if (!raw || !raw.trim()) return null;
  try {
    return normalizeOtelEndpoint(raw).origin;
  } catch {
    return null;
  }
}

export function resolveBoundOtelHeaders(options: {
  targetEndpoint: string;
  headers: string;
  headersOrigin?: string | null;
  fallbackEndpoint?: string | null;
}): string {
  const cleanHeaders = options.headers.trim();
  if (!cleanHeaders) return "";
  const targetOrigin = otelEndpointOrigin(options.targetEndpoint);
  if (!targetOrigin) return "";
  const boundOrigin = otelEndpointOrigin(options.headersOrigin) ?? otelEndpointOrigin(options.fallbackEndpoint);
  return boundOrigin === targetOrigin ? cleanHeaders : "";
}

const FORBIDDEN_OTEL_HEADERS = new Set(["host", "content-type", "content-length"]);

/**
 * Parses comma-separated `Key=Value` or newline-separated `Key: Value` / `Key=Value` OTLP headers,
 * rejecting header injection characters and overriding content-type/host headers.
 */
export function parseOtelHeaders(raw: string): Record<string, string> {
  const clean = raw.trim();
  if (!clean) return {};
  const result: Record<string, string> = {};
  const lines = clean.split(/\r?\n+/);
  for (const line of lines) {
    const trimmedLine = line.trim();
    if (!trimmedLine) continue;
    const parts = trimmedLine.split(/,(?=\s*[A-Za-z0-9-]+\s*[=:])/);
    for (const part of parts) {
      const entry = part.trim();
      if (!entry) continue;
      const eqIdx = entry.indexOf("=");
      const colonIdx = entry.indexOf(":");
      const useColon = colonIdx > 0 && (eqIdx < 0 || colonIdx < eqIdx);
      const sepIdx = useColon ? colonIdx : eqIdx;
      if (sepIdx <= 0) {
        throw new Error(`Invalid OTLP header entry "${entry}"; expected Key=Value or Key: Value`);
      }
      const key = entry.slice(0, sepIdx).trim();
      const value = entry.slice(sepIdx + 1).trim();
      if (!/^[A-Za-z0-9-]+$/.test(key)) {
        throw new Error(`Invalid OTLP header name "${key}"`);
      }
      if (/[\r\n\0]/.test(value)) {
        throw new Error(`Invalid control character in OTLP header "${key}"`);
      }
      if (FORBIDDEN_OTEL_HEADERS.has(key.toLowerCase())) continue;
      result[key] = value;
    }
  }
  return result;
}

/** Computes nearest-rank percentile on a pre-sorted ascending numeric array. */
export function percentile(sortedAsc: readonly number[], p: number): number {
  if (sortedAsc.length === 0) return 0;
  if (p <= 0) return sortedAsc[0]!;
  if (p >= 100) return sortedAsc[sortedAsc.length - 1]!;
  const rank = Math.ceil((p / 100) * sortedAsc.length) - 1;
  const idx = Math.min(sortedAsc.length - 1, Math.max(0, rank));
  return sortedAsc[idx]!;
}

/** Computes latency distribution, error rate, cache hit rate, cost, and throughput across turns. */
export function computeTelemetrySummary(records: readonly TurnRecord[]): TelemetryLatencySummary {
  const durations: number[] = [];
  let completedCount = 0;
  let failedCount = 0;
  let canceledCount = 0;
  let interruptedCount = 0;
  let durationSum = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let totalTokens = 0;
  let estimatedCostUsd = 0;
  let cacheSavingsUsd = 0;
  let throughputOutputTokens = 0;
  let throughputDurationMs = 0;

  for (const rec of records) {
    const dur = Math.max(0, rec.durationMs);
    durations.push(dur);
    durationSum += dur;
    switch (rec.outcome) {
      case "completed":
        completedCount += 1;
        break;
      case "failed":
        failedCount += 1;
        break;
      case "canceled":
        canceledCount += 1;
        break;
      case "interrupted":
        interruptedCount += 1;
        break;
    }
    const inTok = rec.inputTokens ?? 0;
    const outTok = rec.outputTokens ?? 0;
    const crTok = rec.cacheReadTokens ?? 0;
    const cwTok = recordCacheWriteTokens(rec);
    inputTokens += inTok;
    outputTokens += outTok;
    cacheReadTokens += crTok;
    cacheWriteTokens += cwTok;
    totalTokens += recordTotalTokens(rec);
    estimatedCostUsd += rec.estimatedCostUsd ?? 0;
    cacheSavingsUsd += rec.cacheSavingsUsd ?? 0;
    if (outTok > 0 && dur > 0) {
      throughputOutputTokens += outTok;
      throughputDurationMs += dur;
    }
  }

  durations.sort((a, b) => a - b);
  const totalCount = records.length;
  const promptTotal = inputTokens + cacheReadTokens + cacheWriteTokens;

  return {
    totalCount,
    completedCount,
    failedCount,
    canceledCount,
    interruptedCount,
    errorRatePct: totalCount > 0 ? round1((failedCount / totalCount) * 100) : 0,
    avgDurationMs: totalCount > 0 ? Math.round(durationSum / totalCount) : 0,
    p50DurationMs: percentile(durations, 50),
    p95DurationMs: percentile(durations, 95),
    p99DurationMs: percentile(durations, 99),
    maxDurationMs: totalCount > 0 ? durations[totalCount - 1]! : 0,
    totalTokens,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    cacheHitRatePct: promptTotal > 0 ? round1((cacheReadTokens / promptTotal) * 100) : 0,
    estimatedCostUsd: roundUsdTotal(estimatedCostUsd),
    cacheSavingsUsd: roundUsdTotal(cacheSavingsUsd),
    avgTokensPerSec: throughputDurationMs > 0 ? round1(throughputOutputTokens / (throughputDurationMs / 1_000)) : 0,
  };
}

/** Filters, summarizes, sorts newest-first, and paginates turn records for the Telemetry Logs Inspector. */
export function buildTelemetryLogsResponse(
  records: readonly TurnRecord[],
  options: {
    query: Pick<TelemetryLogsQuery, "outcome" | "model" | "search" | "limit" | "offset">;
    groupNameOf?: (projectRoot: string) => string | null;
    nowMs?: number;
  },
): TelemetryLogsResponse {
  const { query, groupNameOf } = options;
  const limit = Math.min(500, Math.max(1, query.limit ?? 100));
  const offset = Math.max(0, query.offset ?? 0);
  const modelFilter = query.model?.trim() || null;
  const searchLower = query.search?.trim().toLowerCase() || "";

  const modelSet = new Set<string>();
  const matched: TurnRecord[] = [];

  for (const rec of records) {
    const modelLabel = rec.model?.trim() || null;
    if (modelLabel) modelSet.add(modelLabel);

    if (query.outcome && rec.outcome !== query.outcome) continue;
    if (modelFilter && (modelLabel ?? "default") !== modelFilter) continue;

    if (searchLower) {
      const groupName = groupNameOf ? groupNameOf(rec.projectRoot) : null;
      const haystack = [
        rec.id,
        rec.projectName,
        groupName,
        modelLabel,
        rec.provider,
        rec.family,
        rec.accountLabel,
        rec.deviceLabel,
        rec.errorMessage,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      if (!haystack.includes(searchLower)) continue;
    }

    matched.push(rec);
  }

  matched.sort((a, b) => b.endedAtMs - a.endedAtMs || b.startedAtMs - a.startedAtMs);
  const summary = computeTelemetrySummary(matched);
  const page = matched.slice(offset, offset + limit);

  const entries: TelemetryLogEntry[] = page.map((rec) => {
    const inTok = rec.inputTokens ?? 0;
    const outTok = rec.outputTokens ?? 0;
    const crTok = rec.cacheReadTokens ?? 0;
    const cwTok = recordCacheWriteTokens(rec);
    const reasonTok = rec.reasoningTokens ?? 0;
    const totTok = recordTotalTokens(rec);
    return {
      id: rec.id,
      startedAtMs: rec.startedAtMs,
      endedAtMs: rec.endedAtMs,
      durationMs: rec.durationMs,
      outcome: rec.outcome,
      family: rec.family,
      provider: rec.provider,
      model: rec.model ?? null,
      projectId: rec.projectId,
      projectName: rec.projectName,
      projectRoot: rec.projectRoot,
      groupName: groupNameOf ? groupNameOf(rec.projectRoot) : null,
      accountLabel: rec.accountLabel ?? null,
      deviceLabel: rec.deviceLabel ?? null,
      background: rec.background,
      inputTokens: inTok,
      outputTokens: outTok,
      cacheReadTokens: crTok,
      cacheWriteTokens: cwTok,
      reasoningTokens: reasonTok,
      totalTokens: totTok,
      estimatedCostUsd: roundUsdTotal(rec.estimatedCostUsd ?? 0),
      cacheSavingsUsd: roundUsdTotal(rec.cacheSavingsUsd ?? 0),
      tokensPerSec: rec.durationMs > 0 && outTok > 0 ? round1(outTok / (rec.durationMs / 1_000)) : 0,
      errorMessage: rec.errorMessage ?? null,
    };
  });

  return {
    generatedAt: new Date(options.nowMs ?? Date.now()).toISOString(),
    totalMatched: matched.length,
    limit,
    offset,
    hasMore: offset + entries.length < matched.length,
    summary,
    availableModels: [...modelSet].sort((a, b) => a.localeCompare(b)),
    entries,
  };
}

function fnvHex32(seed: string): string {
  let h1 = 0x811c9dc5;
  for (let i = 0; i < seed.length; i += 1) {
    h1 ^= seed.charCodeAt(i);
    h1 = Math.imul(h1, 0x01000193);
  }
  return (h1 >>> 0).toString(16).padStart(8, "0");
}

function deterministicHex(seed: string, words: number): string {
  let out = "";
  for (let i = 0; i < words; i += 1) {
    out += fnvHex32(`${i}:${seed}`);
  }
  return /^0+$/.test(out) ? `${out.slice(0, -1)}1` : out;
}

const GEN_AI_SYSTEM: Record<Family, string> = {
  claude: "anthropic",
  codex: "openai",
  agy: "google",
  grok: "xai",
};

type OtlpKeyValue =
  | { key: string; value: { stringValue: string } }
  | { key: string; value: { intValue: string } }
  | { key: string; value: { doubleValue: number } }
  | { key: string; value: { boolValue: boolean } };

function kvStr(key: string, val: string): OtlpKeyValue {
  return { key, value: { stringValue: val } };
}
function kvInt(key: string, val: number): OtlpKeyValue {
  return { key, value: { intValue: String(Math.max(0, Math.trunc(val))) } };
}
function kvDouble(key: string, val: number): OtlpKeyValue {
  return { key, value: { doubleValue: val } };
}
function kvBool(key: string, val: boolean): OtlpKeyValue {
  return { key, value: { boolValue: val } };
}

function otelOsType(platform: string | null | undefined): string | null {
  if (platform === "darwin" || platform === "linux") return platform;
  if (platform === "win32") return "windows";
  return null;
}

/**
 * Serializes turns into an OTLP/HTTP JSON `ExportTraceServiceRequest` conforming to
 * OpenTelemetry GenAI semantic conventions (`gen_ai.*`), never exporting raw local paths or prompts.
 */
export function toOtlpTracesPayload(
  turns: readonly TurnRecord[],
  options: {
    serviceName: string;
    serviceVersion?: string;
    hostName?: string | null;
    hostPlatform?: string | null;
    projectGroupNameOf?: (projectRoot: string) => string | null;
  },
): {
  resourceSpans: Array<{
    resource: { attributes: OtlpKeyValue[] };
    scopeSpans: Array<{
      scope: { name: string; version: string };
      spans: Array<{
        traceId: string;
        spanId: string;
        name: string;
        kind: number;
        startTimeUnixNano: string;
        endTimeUnixNano: string;
        attributes: OtlpKeyValue[];
        status: { code: number; message?: string };
      }>;
    }>;
  }>;
} {
  const version = options.serviceVersion?.trim() || "0.4.0";
  const resourceAttrs: OtlpKeyValue[] = [
    kvStr("service.name", options.serviceName.trim() || "paseo-pulse"),
    kvStr("service.version", version),
  ];
  if (options.hostName?.trim()) resourceAttrs.push(kvStr("host.name", options.hostName.trim()));
  const osType = otelOsType(options.hostPlatform);
  if (osType) resourceAttrs.push(kvStr("os.type", osType));

  const spans = turns.map((turn) => {
    const genAiSystem = GEN_AI_SYSTEM[turn.family];
    const modelName = turn.model?.trim() || null;
    const startMs = Math.max(0, Math.trunc(turn.startedAtMs));
    const endMs = Math.max(startMs, Math.trunc(turn.endedAtMs));
    const groupName = options.projectGroupNameOf ? options.projectGroupNameOf(turn.projectRoot) : null;
    const cacheWriteTotal = recordCacheWriteTokens(turn);

    const attrs: OtlpKeyValue[] = [
      kvStr("gen_ai.system", genAiSystem),
      kvStr("gen_ai.operation.name", "chat"),
    ];
    if (modelName) attrs.push(kvStr("gen_ai.request.model", modelName));
    if (turn.inputTokens !== undefined) attrs.push(kvInt("gen_ai.usage.input_tokens", turn.inputTokens));
    if (turn.outputTokens !== undefined) attrs.push(kvInt("gen_ai.usage.output_tokens", turn.outputTokens));
    if (turn.cacheReadTokens !== undefined) attrs.push(kvInt("gen_ai.usage.cache_read.input_tokens", turn.cacheReadTokens));
    if (turn.cacheWriteTokens !== undefined || cacheWriteTotal > 0) {
      attrs.push(kvInt("gen_ai.usage.cache_creation.input_tokens", cacheWriteTotal));
    }
    if (turn.reasoningTokens !== undefined) attrs.push(kvInt("gen_ai.usage.reasoning_tokens", turn.reasoningTokens));

    attrs.push(
      kvStr("pulse.turn.id", turn.id),
      kvStr("pulse.turn.outcome", turn.outcome),
      kvInt("pulse.turn.duration_ms", turn.durationMs),
      kvBool("pulse.turn.background", turn.background),
      kvStr("pulse.project.name", turn.projectName),
      kvStr("pulse.provider", turn.provider),
      kvStr("pulse.family", turn.family),
    );
    if (groupName) attrs.push(kvStr("pulse.project.group", groupName));
    if (turn.accountLabel) attrs.push(kvStr("pulse.account.label", turn.accountLabel));
    if (turn.deviceLabel) attrs.push(kvStr("pulse.device.label", turn.deviceLabel));
    if (turn.estimatedCostUsd !== undefined) attrs.push(kvDouble("pulse.cost.estimated_usd", turn.estimatedCostUsd));
    if (turn.cacheSavingsUsd !== undefined) attrs.push(kvDouble("pulse.cost.cache_savings_usd", turn.cacheSavingsUsd));

    return {
      traceId: deterministicHex(`${turn.agentId}:${turn.id}`, 4),
      spanId: deterministicHex(`span:${turn.id}:${turn.startedAtMs}`, 2),
      name: modelName ? `chat ${modelName}` : `chat ${genAiSystem}`,
      kind: 3,
      startTimeUnixNano: `${startMs}000000`,
      endTimeUnixNano: `${endMs}000000`,
      attributes: attrs,
      status: {
        code: turn.outcome === "failed" ? 2 : 1,
        ...(turn.errorMessage ? { message: turn.errorMessage } : {}),
      },
    };
  });

  return {
    resourceSpans: [
      {
        resource: { attributes: resourceAttrs },
        scopeSpans: [{ scope: { name: "paseo-pulse", version }, spans }],
      },
    ],
  };
}

function escapePromLabel(val: string): string {
  return val.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r?\n/g, "\\n");
}

function promLabels(pairs: ReadonlyArray<readonly [string, string]>): string {
  if (pairs.length === 0) return "";
  return `{${pairs.map(([k, v]) => `${k}="${escapePromLabel(v)}"`).join(",")}}`;
}

const PROM_DURATION_BUCKETS_SEC = [1, 5, 15, 30, 60, 120, 300] as const;

/** Formats Pulse turn & OpenCodex telemetry into Prometheus v0.0.4 text exposition format. */
export function formatPrometheusMetrics(input: {
  records: readonly TurnRecord[];
  openCodex?: OpenCodexTelemetrySummary | null;
  hostName?: string | null;
  version?: string;
  inFlightCount?: number;
}): string {
  const lines: string[] = [];
  const version = input.version?.trim() || "0.4.0";
  const host = input.hostName?.trim() || "unknown";

  lines.push("# HELP pulse_build_info Build and host metadata for this Pulse exporter.");
  lines.push("# TYPE pulse_build_info gauge");
  lines.push(`pulse_build_info${promLabels([["version", version], ["host", host]])} 1`);

  lines.push("# HELP pulse_in_flight_turns Number of currently active AI turns.");
  lines.push("# TYPE pulse_in_flight_turns gauge");
  lines.push(`pulse_in_flight_turns ${Math.max(0, Math.trunc(input.inFlightCount ?? 0))}`);

  const turnCounts = new Map<string, { labels: ReadonlyArray<readonly [string, string]>; count: number }>();
  const histGroups = new Map<
    string,
    {
      labels: ReadonlyArray<readonly [string, string]>;
      buckets: number[];
      sumSec: number;
      count: number;
    }
  >();
  const tokenGroups = new Map<
    string,
    {
      family: string;
      model: string;
      input: number;
      output: number;
      cache_read: number;
      cache_write: number;
      reasoning: number;
    }
  >();
  const costGroups = new Map<
    string,
    { labels: ReadonlyArray<readonly [string, string]>; costUsd: number; savingsUsd: number }
  >();

  for (const rec of input.records) {
    const model = rec.model?.trim() || "default";
    const project = rec.projectName.trim() || "unknown";

    const turnKey = `${rec.family}\0${model}\0${rec.outcome}\0${project}`;
    const existingTurn = turnCounts.get(turnKey);
    if (existingTurn) {
      existingTurn.count += 1;
    } else {
      turnCounts.set(turnKey, {
        labels: [
          ["family", rec.family],
          ["model", model],
          ["outcome", rec.outcome],
          ["project", project],
        ],
        count: 1,
      });
    }

    const histKey = `${rec.family}\0${model}\0${project}`;
    let hist = histGroups.get(histKey);
    if (!hist) {
      hist = {
        labels: [
          ["family", rec.family],
          ["model", model],
          ["project", project],
        ],
        buckets: new Array<number>(PROM_DURATION_BUCKETS_SEC.length).fill(0),
        sumSec: 0,
        count: 0,
      };
      histGroups.set(histKey, hist);
    }
    const sec = Math.max(0, rec.durationMs) / 1_000;
    hist.sumSec += sec;
    hist.count += 1;
    for (let i = 0; i < PROM_DURATION_BUCKETS_SEC.length; i += 1) {
      if (sec <= PROM_DURATION_BUCKETS_SEC[i]!) hist.buckets[i]! += 1;
    }

    const tokKey = `${rec.family}\0${model}`;
    let tok = tokenGroups.get(tokKey);
    if (!tok) {
      tok = { family: rec.family, model, input: 0, output: 0, cache_read: 0, cache_write: 0, reasoning: 0 };
      tokenGroups.set(tokKey, tok);
    }
    tok.input += rec.inputTokens ?? 0;
    tok.output += rec.outputTokens ?? 0;
    tok.cache_read += rec.cacheReadTokens ?? 0;
    tok.cache_write += recordCacheWriteTokens(rec);
    tok.reasoning += rec.reasoningTokens ?? 0;

    let cost = costGroups.get(histKey);
    if (!cost) {
      cost = {
        labels: [
          ["family", rec.family],
          ["model", model],
          ["project", project],
        ],
        costUsd: 0,
        savingsUsd: 0,
      };
      costGroups.set(histKey, cost);
    }
    cost.costUsd += rec.estimatedCostUsd ?? 0;
    cost.savingsUsd += rec.cacheSavingsUsd ?? 0;
  }

  lines.push("# HELP pulse_turns_total Completed AI turns partitioned by family, model, outcome, and project.");
  lines.push("# TYPE pulse_turns_total counter");
  for (const item of turnCounts.values()) {
    lines.push(`pulse_turns_total${promLabels(item.labels)} ${item.count}`);
  }

  lines.push("# HELP pulse_turn_duration_seconds Turn duration histogram in seconds.");
  lines.push("# TYPE pulse_turn_duration_seconds histogram");
  for (const h of histGroups.values()) {
    for (let i = 0; i < PROM_DURATION_BUCKETS_SEC.length; i += 1) {
      lines.push(
        `pulse_turn_duration_seconds_bucket${promLabels([...h.labels, ["le", String(PROM_DURATION_BUCKETS_SEC[i]!)]])} ${h.buckets[i]!}`,
      );
    }
    lines.push(`pulse_turn_duration_seconds_bucket${promLabels([...h.labels, ["le", "+Inf"]])} ${h.count}`);
    lines.push(`pulse_turn_duration_seconds_sum${promLabels(h.labels)} ${roundUsdTotal(h.sumSec)}`);
    lines.push(`pulse_turn_duration_seconds_count${promLabels(h.labels)} ${h.count}`);
  }

  lines.push("# HELP pulse_tokens_total Total tokens processed by family, model, and token type.");
  lines.push("# TYPE pulse_tokens_total counter");
  for (const t of tokenGroups.values()) {
    const types: ReadonlyArray<readonly [string, number]> = [
      ["input", t.input],
      ["output", t.output],
      ["cache_read", t.cache_read],
      ["cache_write", t.cache_write],
      ["reasoning", t.reasoning],
    ];
    for (const [kind, count] of types) {
      if (count > 0) {
        lines.push(`pulse_tokens_total${promLabels([["family", t.family], ["model", t.model], ["type", kind]])} ${count}`);
      }
    }
  }

  lines.push("# HELP pulse_estimated_cost_usd_total Estimated USD API equivalent spend.");
  lines.push("# TYPE pulse_estimated_cost_usd_total counter");
  for (const c of costGroups.values()) {
    lines.push(`pulse_estimated_cost_usd_total${promLabels(c.labels)} ${roundUsdTotal(c.costUsd)}`);
  }

  lines.push("# HELP pulse_cache_savings_usd_total Estimated USD savings from prompt caching.");
  lines.push("# TYPE pulse_cache_savings_usd_total counter");
  for (const c of costGroups.values()) {
    lines.push(`pulse_cache_savings_usd_total${promLabels(c.labels)} ${roundUsdTotal(c.savingsUsd)}`);
  }

  if (input.openCodex) {
    if (input.openCodex.avgTtftMs !== null) {
      lines.push("# HELP pulse_opencodex_ttft_avg_ms Mean OpenCodex time-to-first-token in milliseconds.");
      lines.push("# TYPE pulse_opencodex_ttft_avg_ms gauge");
      lines.push(`pulse_opencodex_ttft_avg_ms ${input.openCodex.avgTtftMs}`);
    }
    if (input.openCodex.avgDurationMs !== null) {
      lines.push("# HELP pulse_opencodex_latency_avg_ms Mean OpenCodex request latency in milliseconds.");
      lines.push("# TYPE pulse_opencodex_latency_avg_ms gauge");
      lines.push(`pulse_opencodex_latency_avg_ms ${input.openCodex.avgDurationMs}`);
    }
    if (input.openCodex.cacheHitRatePct !== null) {
      lines.push("# HELP pulse_opencodex_cache_hit_ratio OpenCodex prompt cache hit ratio (0..1).");
      lines.push("# TYPE pulse_opencodex_cache_hit_ratio gauge");
      lines.push(`pulse_opencodex_cache_hit_ratio ${roundUsdTotal(input.openCodex.cacheHitRatePct / 100)}`);
    }
  }

  return `${lines.join("\n")}\n`;
}
