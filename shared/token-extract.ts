import type { Family } from "./policy";
import { estimateTokenCostUsd } from "./pricing";

export interface TurnTokenAccumulator {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWrite5mTokens: number;
  cacheWrite1hTokens: number;
  reasoningTokens: number;
}

export interface CodexCumulativeTotals {
  input: number;
  cached: number;
  cacheWrite: number;
  output: number;
  reasoning: number;
}

export interface ExtractedTurnTokens {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  cacheWrite5mTokens: number;
  cacheWrite1hTokens: number;
  reasoningTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
  cacheSavingsUsd: number;
}

function nonNegInt(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
}

export function createTurnTokenAccumulator(): TurnTokenAccumulator {
  return {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWrite5mTokens: 0,
    cacheWrite1hTokens: 0,
    reasoningTokens: 0,
  };
}

/** Extracts deduplicatable step-level token usage from a Claude JSONL assistant entry. */
export function extractClaudeStepUsage(
  entry: Record<string, unknown>,
  msg: Record<string, unknown> | null,
  fallbackIndex: number,
): { key: string; usage: TurnTokenAccumulator } | null {
  const rawUsage = msg?.usage && typeof msg.usage === "object" ? (msg.usage as Record<string, unknown>) : null;
  if (!rawUsage) return null;

  const msgId = typeof msg?.id === "string" && msg.id.trim() ? msg.id.trim() : null;
  const reqId = typeof entry.requestId === "string" && entry.requestId.trim() ? entry.requestId.trim() : null;
  const key = msgId ?? reqId ?? `idx-${fallbackIndex}`;

  const cacheCreationObj =
    rawUsage.cache_creation && typeof rawUsage.cache_creation === "object"
      ? (rawUsage.cache_creation as Record<string, unknown>)
      : null;
  const totalCacheCreate = nonNegInt(rawUsage.cache_creation_input_tokens);
  let cw5m = cacheCreationObj ? nonNegInt(cacheCreationObj.ephemeral_5m_input_tokens) : 0;
  const cw1h = cacheCreationObj ? nonNegInt(cacheCreationObj.ephemeral_1h_input_tokens) : 0;
  if (cw5m + cw1h === 0) {
    cw5m = totalCacheCreate;
  } else if (totalCacheCreate > cw5m + cw1h) {
    cw5m += totalCacheCreate - cw5m - cw1h;
  }

  const outDetails =
    rawUsage.output_tokens_details && typeof rawUsage.output_tokens_details === "object"
      ? (rawUsage.output_tokens_details as Record<string, unknown>)
      : null;

  return {
    key,
    usage: {
      inputTokens: nonNegInt(rawUsage.input_tokens),
      outputTokens: nonNegInt(rawUsage.output_tokens),
      cacheReadTokens: nonNegInt(rawUsage.cache_read_input_tokens),
      cacheWrite5mTokens: cw5m,
      cacheWrite1hTokens: cw1h,
      reasoningTokens: nonNegInt(outDetails?.thinking_tokens),
    },
  };
}

/** Extracts non-overlapping turn delta usage from a Codex `token_count` payload.info object. */
export function extractCodexTokenDelta(
  info: Record<string, unknown>,
  prevTotal: CodexCumulativeTotals | null,
): { nextTotal: CodexCumulativeTotals | null; delta: TurnTokenAccumulator | null } {
  const tu =
    info.total_token_usage && typeof info.total_token_usage === "object"
      ? (info.total_token_usage as Record<string, unknown>)
      : null;
  const includesReasoning = info.last_usage_includes_reasoning !== false;

  if (tu) {
    const cur: CodexCumulativeTotals = {
      input: nonNegInt(tu.input_tokens),
      cached: nonNegInt(tu.cached_input_tokens),
      cacheWrite: nonNegInt(tu.cache_write_input_tokens),
      output: nonNegInt(tu.output_tokens),
      reasoning: nonNegInt(tu.reasoning_output_tokens),
    };
    const isReset =
      !prevTotal ||
      cur.input < prevTotal.input ||
      cur.output < prevTotal.output ||
      cur.cached < prevTotal.cached;
    const rawInDelta = isReset ? cur.input : Math.max(0, cur.input - prevTotal.input);
    const cachedDelta = isReset ? cur.cached : Math.max(0, cur.cached - prevTotal.cached);
    const cacheWriteDelta = isReset ? cur.cacheWrite : Math.max(0, cur.cacheWrite - prevTotal.cacheWrite);
    const outDeltaBase = isReset ? cur.output : Math.max(0, cur.output - prevTotal.output);
    const reasonDelta = isReset ? cur.reasoning : Math.max(0, cur.reasoning - prevTotal.reasoning);

    return {
      nextTotal: cur,
      delta: {
        inputTokens: Math.max(0, rawInDelta - cachedDelta),
        outputTokens: includesReasoning ? outDeltaBase : outDeltaBase + reasonDelta,
        cacheReadTokens: cachedDelta,
        cacheWrite5mTokens: cacheWriteDelta,
        cacheWrite1hTokens: 0,
        reasoningTokens: reasonDelta,
      },
    };
  }

  const lu =
    info.last_token_usage && typeof info.last_token_usage === "object"
      ? (info.last_token_usage as Record<string, unknown>)
      : null;
  if (!lu) return { nextTotal: prevTotal, delta: null };

  const rawIn = nonNegInt(lu.input_tokens);
  const cached = nonNegInt(lu.cached_input_tokens);
  const outBase = nonNegInt(lu.output_tokens);
  const reason = nonNegInt(lu.reasoning_output_tokens);

  return {
    nextTotal: prevTotal,
    delta: {
      inputTokens: Math.max(0, rawIn - cached),
      outputTokens: includesReasoning ? outBase : outBase + reason,
      cacheReadTokens: cached,
      cacheWrite5mTokens: nonNegInt(lu.cache_write_input_tokens),
      cacheWrite1hTokens: 0,
      reasoningTokens: reason,
    },
  };
}

export function addTurnTokenUsage(acc: TurnTokenAccumulator, delta: TurnTokenAccumulator): void {
  acc.inputTokens += delta.inputTokens;
  acc.outputTokens += delta.outputTokens;
  acc.cacheReadTokens += delta.cacheReadTokens;
  acc.cacheWrite5mTokens += delta.cacheWrite5mTokens;
  acc.cacheWrite1hTokens += delta.cacheWrite1hTokens;
  acc.reasoningTokens += delta.reasoningTokens;
}

export function finalizeTurnTokens(
  acc: TurnTokenAccumulator,
  model: string | null | undefined,
  family: Family,
): ExtractedTurnTokens | null {
  const cost = estimateTokenCostUsd(model, family, {
    inputTokens: acc.inputTokens,
    outputTokens: acc.outputTokens,
    cacheReadTokens: acc.cacheReadTokens,
    cacheWrite5mTokens: acc.cacheWrite5mTokens,
    cacheWrite1hTokens: acc.cacheWrite1hTokens,
  });
  if (cost.totalTokens <= 0) return null;
  return {
    inputTokens: cost.inputTokens,
    outputTokens: cost.outputTokens,
    cacheReadTokens: cost.cacheReadTokens,
    cacheWriteTokens: cost.cacheWriteTokens,
    cacheWrite5mTokens: cost.cacheWrite5mTokens,
    cacheWrite1hTokens: cost.cacheWrite1hTokens,
    reasoningTokens: acc.reasoningTokens,
    totalTokens: cost.totalTokens,
    estimatedCostUsd: cost.billableCostUsd,
    cacheSavingsUsd: cost.cacheSavingsUsd,
  };
}
