import { z } from "zod";
import type { Family, OpenCodexTelemetryProvider, UsageWindow } from "../shared/model";
import { estimateTokenCostUsd, roundUsd } from "../shared/pricing";
import type { MachineWindowQuota } from "../shared/quota-share";
import { computeTurnTokens, type TurnRecord } from "../shared/time-model";
import { currentCycle, type Sample } from "./history";
import { readJson, writeJsonAtomic } from "./json-file";
import { quotaAttributionPath } from "./paths";
import { mergeIntervalsMs } from "./time-tracker";

const RESET_DROP_PCT = 15;
const RESET_SHIFT_MS = 60_000;
const OVERLAP_PAD_BEFORE_MS = 120_000;
const OVERLAP_PAD_AFTER_MS = 60_000;

export const QuotaCycleStateSchema = z.object({
  cycleStartMs: z.number().nonnegative(),
  resetsAt: z.string().nullable(),
  baselinePercent: z.number().min(0).max(100),
  localDeltaPercent: z.number().min(0).max(100),
  externalDeltaPercent: z.number().min(0).max(100),
  lastUsedPercent: z.number().min(0).max(100),
  lastObservedAtMs: z.number().nonnegative(),
});
export type QuotaCycleState = z.infer<typeof QuotaCycleStateSchema>;

export type QuotaAttributionMap = Record<string, QuotaCycleState>;

const QuotaAttributionFileSchema = z.record(z.string(), QuotaCycleStateSchema);

export interface WindowTurnMetrics {
  wallClockMs: number;
  activeTurnMs: number;
  turnCount: number;
  actualTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
}

export interface WindowTurnTarget {
  family: Family;
  startMs: number;
  endMs: number;
  accountId?: string | null;
  accountKey?: string | null;
  accountKind?: "main" | "managed";
  singleAccountInFamily?: boolean;
  windowId?: string;
  windowLabel?: string;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function clampPct(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(0, value));
}

export async function loadQuotaAttribution(pathFn: () => string = quotaAttributionPath): Promise<QuotaAttributionMap> {
  const raw = await readJson(pathFn()).catch(() => undefined);
  const parsed = QuotaAttributionFileSchema.safeParse(raw);
  return parsed.success ? parsed.data : {};
}

export async function saveQuotaAttribution(
  state: QuotaAttributionMap,
  pathFn: () => string = quotaAttributionPath,
): Promise<void> {
  await writeJsonAtomic(pathFn(), state, 0o600);
}

/** Maps an OpenCodex provider slug (e.g. `anthropic`, `openai`, `google`, `xai`) to Pulse `Family`. */
export function openCodexProviderToFamily(providerName: string): Family | null {
  const clean = providerName.trim().toLowerCase();
  if (!clean) return null;
  if (clean.includes("anthropic") || clean.includes("claude")) return "claude";
  if (clean.includes("openai") || clean.includes("codex") || clean.includes("chatgpt")) return "codex";
  if (clean.includes("google") || clean.includes("gemini") || clean.includes("antigravity") || clean === "agy") {
    return "agy";
  }
  if (clean.includes("xai") || clean.includes("grok")) return "grok";
  return null;
}

export function quotaWindowLengthMs(window: { id?: string; label: string }): number | null {
  const name = `${window.id ?? ""} ${window.label}`;
  if (/five|5h|5-hour|session/i.test(name)) return 5 * 3_600_000;
  if (/week|seven|7d/i.test(name)) return 7 * 86_400_000;
  if (/month|30d/i.test(name)) return 30 * 86_400_000;
  if (/\b(day|24h|daily)\b/i.test(name)) return 86_400_000;
  return null;
}

export function quotaWindowBounds(
  window: { id?: string; label: string; resetsAt: string | null },
  nowMs: number,
): { startMs: number; endMs: number; lengthMs: number } {
  const lengthMs = quotaWindowLengthMs(window) ?? 7 * 86_400_000;
  const resetsMs = window.resetsAt ? Date.parse(window.resetsAt) : Number.NaN;
  if (Number.isFinite(resetsMs) && resetsMs > nowMs && resetsMs - lengthMs <= nowMs) {
    return { startMs: resetsMs - lengthMs, endMs: resetsMs, lengthMs };
  }
  return { startMs: nowMs - lengthMs, endMs: nowMs, lengthMs };
}

function matchesWindowModelFilter(rec: TurnRecord, target: WindowTurnTarget): boolean {
  const wText = `${target.windowId ?? ""} ${target.windowLabel ?? ""}`.toLowerCase();
  if (!wText.trim()) return true;
  const model = (rec.model ?? "").trim().toLowerCase();

  if (target.family === "agy") {
    if (/(?:^|[^a-z])3p(?:[^a-z]|$)|claude|gpt/.test(wText)) {
      return Boolean(model && /(claude|gpt|sonnet|opus|haiku|o1|o3|o4)/.test(model));
    }
    if (wText.includes("gemini")) {
      return !model || model.includes("gemini");
    }
    return true;
  }

  if (target.family === "claude" && !wText.includes("all")) {
    if (wText.includes("sonnet")) return model.includes("sonnet");
    if (wText.includes("opus")) return model.includes("opus");
    if (wText.includes("haiku")) return model.includes("haiku");
  }
  return true;
}

function matchesTargetAccount(rec: TurnRecord, target: WindowTurnTarget): boolean {
  if (target.accountKey && rec.accountKey) {
    return rec.accountKey === target.accountKey;
  }
  if (!target.accountId) return true;
  if (rec.accountId) return rec.accountId === target.accountId;
  if (rec.accountKey && !target.accountKey) {
    return target.singleAccountInFamily === true;
  }
  return target.accountKind === "main" || target.singleAccountInFamily === true;
}

export function summarizeTurnsForWindow(turns: readonly TurnRecord[], target: WindowTurnTarget): WindowTurnMetrics {
  const intervals: Array<[number, number]> = [];
  let activeTurnMs = 0;
  let turnCount = 0;
  let actualTokens = 0;
  let totalTokens = 0;
  let estimatedCostUsd = 0;

  for (const rec of turns) {
    if (rec.family !== target.family) continue;
    if (!matchesTargetAccount(rec, target)) continue;
    if (!matchesWindowModelFilter(rec, target)) continue;

    const clippedStart = Math.max(rec.startedAtMs, target.startMs);
    const clippedEnd = Math.min(rec.endedAtMs, target.endMs);
    if (clippedEnd <= clippedStart) continue;

    const rawSpan = Math.max(1, rec.endedAtMs - rec.startedAtMs);
    const weight = (clippedEnd - clippedStart) / rawSpan;
    const tok = computeTurnTokens(rec);
    let cost = rec.estimatedCostUsd ?? 0;
    if (tok.totalTokens > 0 && rec.estimatedCostUsd === undefined) {
      cost = estimateTokenCostUsd(rec.model, rec.family, {
        inputTokens: tok.inputTokens,
        outputTokens: tok.outputTokens,
        cacheReadTokens: tok.cacheReadTokens,
        cacheWriteTokens: tok.cacheWriteTokens,
        cacheWrite5mTokens: rec.cacheWrite5mTokens,
        cacheWrite1hTokens: rec.cacheWrite1hTokens,
      }).billableCostUsd;
    }

    intervals.push([clippedStart, clippedEnd]);
    activeTurnMs += clippedEnd - clippedStart;
    turnCount += 1;
    actualTokens += Math.round(tok.actualTokens * weight);
    totalTokens += Math.round(tok.totalTokens * weight);
    estimatedCostUsd += cost * weight;
  }

  return {
    wallClockMs: mergeIntervalsMs(intervals),
    activeTurnMs,
    turnCount,
    actualTokens,
    totalTokens,
    estimatedCostUsd: roundUsd(estimatedCostUsd),
  };
}

function pairWeight(local: WindowTurnMetrics, remote: WindowTurnMetrics): { localW: number; remoteW: number } {
  if (local.estimatedCostUsd > 0 && remote.estimatedCostUsd > 0) {
    return { localW: local.estimatedCostUsd, remoteW: remote.estimatedCostUsd };
  }
  if (local.actualTokens > 0 && remote.actualTokens > 0) {
    return { localW: local.actualTokens, remoteW: remote.actualTokens };
  }
  if (local.totalTokens > 0 && remote.totalTokens > 0) {
    return { localW: local.totalTokens, remoteW: remote.totalTokens };
  }
  if (local.activeTurnMs > 0 || remote.activeTurnMs > 0) {
    return { localW: local.activeTurnMs, remoteW: remote.activeTurnMs };
  }
  return { localW: local.turnCount, remoteW: remote.turnCount };
}

function gatewayWeight(local: WindowTurnMetrics, gateway: OpenCodexTelemetryProvider): { localW: number; totalW: number } {
  const gwActual = gateway.inputTokens + gateway.outputTokens;
  if (local.estimatedCostUsd > 0 && gateway.estimatedCostUsd !== null && gateway.estimatedCostUsd > 0) {
    return { localW: local.estimatedCostUsd, totalW: gateway.estimatedCostUsd };
  }
  if (local.actualTokens > 0 && gwActual > 0) {
    return { localW: local.actualTokens, totalW: gwActual };
  }
  if (local.totalTokens > 0 && gateway.totalTokens > 0) {
    return { localW: local.totalTokens, totalW: gateway.totalTokens };
  }
  return { localW: local.turnCount, totalW: gateway.requests };
}

function attributePositiveDelta(input: {
  delta: number;
  intervalStartMs: number;
  intervalEndMs: number;
  target: Omit<WindowTurnTarget, "startMs" | "endMs">;
  localTurns: readonly TurnRecord[];
  remoteTurns: readonly TurnRecord[];
  hasInFlight?: boolean;
}): { localDelta: number; externalDelta: number } {
  const localWin = summarizeTurnsForWindow(input.localTurns, {
    ...input.target,
    startMs: input.intervalStartMs,
    endMs: input.intervalEndMs,
  });
  const remoteWin = input.remoteTurns.length > 0
    ? summarizeTurnsForWindow(input.remoteTurns, {
        ...input.target,
        startMs: input.intervalStartMs,
        endMs: input.intervalEndMs,
      })
    : null;

  const hasLocalActivity = localWin.turnCount > 0 || input.hasInFlight === true;
  if (!hasLocalActivity) {
    return { localDelta: 0, externalDelta: input.delta };
  }
  if (remoteWin && remoteWin.turnCount > 0) {
    const { localW, remoteW } = pairWeight(localWin, remoteWin);
    const denom = localW + remoteW;
    if (denom > 0) {
      const share = Math.min(1, Math.max(0, localW / denom));
      return {
        localDelta: input.delta * share,
        externalDelta: input.delta * (1 - share),
      };
    }
  }
  return { localDelta: input.delta, externalDelta: 0 };
}

export function seedCycleFromHistory(input: {
  window: Pick<UsageWindow, "id" | "label" | "usedPercent" | "resetsAt">;
  bounds: { startMs: number; endMs: number };
  historySamples: readonly Sample[];
  localTurns: readonly TurnRecord[];
  remoteTurns: readonly TurnRecord[];
  target: Omit<WindowTurnTarget, "startMs" | "endMs">;
  nowMs: number;
}): QuotaCycleState {
  const cycleSamples = currentCycle(input.historySamples).filter(
    ([at]) => at >= input.bounds.startMs && at <= input.nowMs,
  );
  const currentPct = clampPct(input.window.usedPercent);

  if (cycleSamples.length === 0) {
    const localSinceStart = summarizeTurnsForWindow(input.localTurns, {
      ...input.target,
      startMs: input.bounds.startMs,
      endMs: input.nowMs,
    });
    const hadLocalBeforeNow = localSinceStart.turnCount > 0;
    const baselinePercent = currentPct <= 1 ? 0 : hadLocalBeforeNow ? currentPct : 0;
    const externalDeltaPercent = !hadLocalBeforeNow && currentPct > 0 ? currentPct : 0;
    return {
      cycleStartMs: input.bounds.startMs,
      resetsAt: input.window.resetsAt,
      baselinePercent,
      localDeltaPercent: 0,
      externalDeltaPercent,
      lastUsedPercent: currentPct,
      lastObservedAtMs: input.nowMs,
    };
  }

  const [t0, rawU0] = cycleSamples[0]!;
  const u0 = clampPct(rawU0);
  const localBeforeFirst = summarizeTurnsForWindow(input.localTurns, {
    ...input.target,
    startMs: input.bounds.startMs,
    endMs: t0,
  });
  let baselinePercent = 0;
  let localDeltaPercent = 0;
  let externalDeltaPercent = 0;

  if (u0 <= 1) {
    baselinePercent = 0;
  } else if (localBeforeFirst.turnCount === 0) {
    baselinePercent = 0;
    externalDeltaPercent = u0;
  } else {
    baselinePercent = u0;
  }

  for (let i = 1; i < cycleSamples.length; i += 1) {
    const prev = cycleSamples[i - 1]!;
    const cur = cycleSamples[i]!;
    const delta = clampPct(cur[1]) - clampPct(prev[1]);
    if (delta > 0) {
      const split = attributePositiveDelta({
        delta,
        intervalStartMs: prev[0] - OVERLAP_PAD_BEFORE_MS,
        intervalEndMs: cur[0] + OVERLAP_PAD_AFTER_MS,
        target: input.target,
        localTurns: input.localTurns,
        remoteTurns: input.remoteTurns,
      });
      localDeltaPercent += split.localDelta;
      externalDeltaPercent += split.externalDelta;
    }
  }

  const lastSample = cycleSamples[cycleSamples.length - 1]!;
  const tailDelta = currentPct - clampPct(lastSample[1]);
  if (tailDelta > 0 && input.nowMs > lastSample[0]) {
    const split = attributePositiveDelta({
      delta: tailDelta,
      intervalStartMs: lastSample[0] - OVERLAP_PAD_BEFORE_MS,
      intervalEndMs: input.nowMs,
      target: input.target,
      localTurns: input.localTurns,
      remoteTurns: input.remoteTurns,
    });
    localDeltaPercent += split.localDelta;
    externalDeltaPercent += split.externalDelta;
  }

  return {
    cycleStartMs: input.bounds.startMs,
    resetsAt: input.window.resetsAt,
    baselinePercent,
    localDeltaPercent: clampPct(localDeltaPercent),
    externalDeltaPercent: clampPct(externalDeltaPercent),
    lastUsedPercent: currentPct,
    lastObservedAtMs: input.nowMs,
  };
}

function sameCycle(prev: QuotaCycleState, window: Pick<UsageWindow, "usedPercent" | "resetsAt">): boolean {
  const prevResetMs = prev.resetsAt ? Date.parse(prev.resetsAt) : Number.NaN;
  const curResetMs = window.resetsAt ? Date.parse(window.resetsAt) : Number.NaN;
  if (Number.isFinite(prevResetMs) && Number.isFinite(curResetMs) && curResetMs - prevResetMs > RESET_SHIFT_MS) {
    return false;
  }
  if (clampPct(window.usedPercent) < prev.lastUsedPercent - RESET_DROP_PCT) {
    return false;
  }
  return true;
}

export function recordQuotaSnapshot(
  map: QuotaAttributionMap,
  input: {
    key: string;
    window: Pick<UsageWindow, "id" | "label" | "usedPercent" | "resetsAt">;
    bounds: { startMs: number; endMs: number };
    historySamples: readonly Sample[];
    localTurns: readonly TurnRecord[];
    remoteTurns: readonly TurnRecord[];
    target: Omit<WindowTurnTarget, "startMs" | "endMs">;
    hasInFlight?: boolean;
    nowMs: number;
  },
): boolean {
  const prev = map[input.key];
  const currentPct = clampPct(input.window.usedPercent);

  if (!prev) {
    map[input.key] = seedCycleFromHistory({
      window: input.window,
      bounds: input.bounds,
      historySamples: input.historySamples,
      localTurns: input.localTurns,
      remoteTurns: input.remoteTurns,
      target: input.target,
      nowMs: input.nowMs,
    });
    return true;
  }

  if (!sameCycle(prev, input.window)) {
    const split = currentPct > 0
      ? attributePositiveDelta({
          delta: currentPct,
          intervalStartMs: Math.max(input.bounds.startMs, prev.lastObservedAtMs),
          intervalEndMs: input.nowMs,
          target: input.target,
          localTurns: input.localTurns,
          remoteTurns: input.remoteTurns,
          hasInFlight: input.hasInFlight,
        })
      : { localDelta: 0, externalDelta: 0 };

    map[input.key] = {
      cycleStartMs: input.bounds.startMs,
      resetsAt: input.window.resetsAt,
      baselinePercent: 0,
      localDeltaPercent: clampPct(split.localDelta),
      externalDeltaPercent: clampPct(split.externalDelta),
      lastUsedPercent: currentPct,
      lastObservedAtMs: input.nowMs,
    };
    return true;
  }

  const delta = currentPct - prev.lastUsedPercent;
  let localDelta = prev.localDeltaPercent;
  let externalDelta = prev.externalDeltaPercent;
  if (delta > 0) {
    const split = attributePositiveDelta({
      delta,
      intervalStartMs: prev.lastObservedAtMs - OVERLAP_PAD_BEFORE_MS,
      intervalEndMs: input.nowMs,
      target: input.target,
      localTurns: input.localTurns,
      remoteTurns: input.remoteTurns,
      hasInFlight: input.hasInFlight,
    });
    localDelta = clampPct(localDelta + split.localDelta);
    externalDelta = clampPct(externalDelta + split.externalDelta);
  }

  const unchanged =
    localDelta === prev.localDeltaPercent &&
    externalDelta === prev.externalDeltaPercent &&
    currentPct === prev.lastUsedPercent &&
    input.window.resetsAt === prev.resetsAt &&
    input.nowMs - prev.lastObservedAtMs < 60_000;
  if (unchanged) return false;

  map[input.key] = {
    cycleStartMs: prev.cycleStartMs,
    resetsAt: input.window.resetsAt ?? prev.resetsAt,
    baselinePercent: prev.baselinePercent,
    localDeltaPercent: localDelta,
    externalDeltaPercent: externalDelta,
    lastUsedPercent: currentPct,
    lastObservedAtMs: input.nowMs,
  };
  return true;
}

export function computeMachineWindowQuota(input: {
  window: { usedPercent: number };
  localMetrics: WindowTurnMetrics;
  remoteMetrics?: WindowTurnMetrics | null;
  gatewaySummary?: OpenCodexTelemetryProvider | null;
  cycleState?: QuotaCycleState | null;
}): MachineWindowQuota {
  const totalPct = clampPct(input.window.usedPercent);
  const baseFields = {
    localWallClockMs: input.localMetrics.wallClockMs,
    localActiveTurnMs: input.localMetrics.activeTurnMs,
    localTurnCount: input.localMetrics.turnCount,
    localActualTokens: input.localMetrics.actualTokens,
    localTotalTokens: input.localMetrics.totalTokens,
    localEstimatedCostUsd: input.localMetrics.estimatedCostUsd,
  };

  if (totalPct <= 0) {
    return {
      usedPercent: 0,
      shareOfUsedPct: 0,
      isPartialSinceTracking: false,
      baselinePercent: 0,
      basis: "none",
      ...baseFields,
    };
  }

  // Tier 2: Remote/shared OpenCodex gateway summary provides pool denominator
  if (input.gatewaySummary && (input.gatewaySummary.totalTokens > 0 || input.gatewaySummary.requests > 0)) {
    const { localW, totalW } = gatewayWeight(input.localMetrics, input.gatewaySummary);
    const share = totalW > 0 ? Math.min(1, Math.max(0, localW / Math.max(totalW, localW))) : 0;
    const used = round1(totalPct * share);
    return {
      usedPercent: used,
      shareOfUsedPct: round1(share * 100),
      isPartialSinceTracking: false,
      baselinePercent: 0,
      basis: "gateway_share",
      ...baseFields,
    };
  }

  // Tier 3: Multi-device Pulse Sync provides remote-device denominator
  if (
    input.remoteMetrics &&
    (input.remoteMetrics.turnCount > 0 || input.remoteMetrics.totalTokens > 0 || input.remoteMetrics.estimatedCostUsd > 0)
  ) {
    const { localW, remoteW } = pairWeight(input.localMetrics, input.remoteMetrics);
    const denom = localW + remoteW;
    const share = denom > 0 ? Math.min(1, Math.max(0, localW / denom)) : 0;
    const used = round1(totalPct * share);
    return {
      usedPercent: used,
      shareOfUsedPct: round1(share * 100),
      isPartialSinceTracking: false,
      baselinePercent: 0,
      basis: "synced_devices",
      ...baseFields,
    };
  }

  // Zero local turns in this window guarantees 0% from this machine.
  if (input.localMetrics.turnCount === 0) {
    return {
      usedPercent: 0,
      shareOfUsedPct: 0,
      isPartialSinceTracking: false,
      baselinePercent: 0,
      basis: "none",
      ...baseFields,
    };
  }

  // Tiers 4 & 5: Poll-delta ledger
  const cycle = input.cycleState;
  if (cycle) {
    if (cycle.baselinePercent === 0 && (cycle.localDeltaPercent > 0 || cycle.externalDeltaPercent > 0)) {
      const used = round1(Math.min(totalPct, cycle.localDeltaPercent));
      const share = totalPct > 0 ? round1(Math.min(100, (used / totalPct) * 100)) : 0;
      return {
        usedPercent: used,
        shareOfUsedPct: share,
        isPartialSinceTracking: false,
        baselinePercent: 0,
        basis: "tracked_delta",
        ...baseFields,
      };
    }

    if (cycle.localDeltaPercent > 0) {
      const used = round1(Math.min(totalPct, cycle.localDeltaPercent));
      const share = totalPct > 0 ? round1(Math.min(100, (used / totalPct) * 100)) : 0;
      return {
        usedPercent: used,
        shareOfUsedPct: share,
        isPartialSinceTracking: true,
        baselinePercent: round1(cycle.baselinePercent),
        basis: "tracked_delta",
        ...baseFields,
      };
    }
  }

  // Tier 6: Local turns exist in this window mid-cycle, awaiting 2nd poll delta or cycle reset
  return {
    usedPercent: null,
    shareOfUsedPct: null,
    isPartialSinceTracking: false,
    baselinePercent: round1(totalPct),
    basis: "local_only",
    ...baseFields,
  };
}
