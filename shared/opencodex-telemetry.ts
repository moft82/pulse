import { estimateTokenCostUsd, roundUsd } from "./pricing";
import type { TurnOutcome, TurnRecord } from "./time-model";
import {
  mapOpenCodexFamily,
  type OpenCodexRange,
  type OpenCodexTelemetryModel,
  type OpenCodexTelemetryProvider,
  type OpenCodexTelemetrySummary,
} from "./opencodex-schemas";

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
