import { randomUUID } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { PluginHandlerContext, PluginHookAgent } from "@getpaseo/plugin/server";
import type { Family, PersonalUsageSummary, ProjectGroup, UsagePeriodSummary, WorkspaceCollectionRule } from "../shared/model";
import { folderName } from "../shared/format";
import { estimateTokenCostUsd, roundUsd } from "../shared/pricing";
import {
  TurnRecordSchema,
  computeTurnTokens,
  type AccountTimeSlice,
  type DayTimeSlice,
  type EditorActivityRecord,
  type GroupTimeBreakdown,
  type HourTimeSlice,
  type LanguageCodingSlice,
  type ModelTimeSlice,
  type ProjectTimeBreakdown,
  type RecentHourTimeSlice,
  type TimeFilter,
  type TimeReport,
  type TurnOutcome,
  type TurnRecord,
} from "../shared/time-model";
import { appendJsonLine, Mutex, readJson, writeJsonAtomic } from "./json-file";
import { inflightTurnsPath, timeLedgerDir } from "./paths";
import { ProjectResolver, type PaseoWorkspaceItem } from "./project-resolver";
import { normalizeFolder } from "./routing";
import { canonicalPathKey, isWorkspaceUsageEnabled, normalizeAssignedProjectKey, sameWorkspacePath } from "./workspace-policy";

type PaseoApi = PluginHandlerContext["paseo"];

export const MAX_RECOVERED_TURN_MS = 2 * 60 * 60_000;
const HEARTBEAT_MS = 30_000;

const InFlightTurnSchema = z.object({
  id: z.string(),
  agentId: z.string(),
  turnId: z.string().nullable(),
  projectId: z.string(),
  projectName: z.string(),
  projectRoot: z.string(),
  repoKey: z.string().nullable().optional(),
  workspaceId: z.string().nullable(),
  provider: z.string(),
  family: z.enum(["claude", "codex", "agy", "grok"]),
  model: z.string().nullable().default(null),
  accountId: z.string().nullable(),
  accountLabel: z.string().nullable(),
  startedAtMs: z.number().int().nonnegative(),
  lastSeenAtMs: z.number().int().nonnegative(),
  background: z.boolean().default(false),
});
export type InFlightTurn = z.infer<typeof InFlightTurnSchema>;

// --------------------------------------------------------------------------- Pure time & cost math

export function mergeIntervalsMs(intervals: ReadonlyArray<readonly [number, number]>): number {
  const valid = intervals.filter(([s, e]) => Number.isFinite(s) && Number.isFinite(e) && e > s);
  if (valid.length === 0) return 0;
  valid.sort((a, b) => a[0] - b[0]);
  let total = 0;
  let curStart = valid[0]![0];
  let curEnd = valid[0]![1];
  for (let i = 1; i < valid.length; i += 1) {
    const [start, end] = valid[i]!;
    if (start <= curEnd) {
      if (end > curEnd) curEnd = end;
    } else {
      total += curEnd - curStart;
      curStart = start;
      curEnd = end;
    }
  }
  return total + (curEnd - curStart);
}

const dateHourFormatterCache = new Map<string, Intl.DateTimeFormat>();

function getDateHourFormatter(timeZone?: string): Intl.DateTimeFormat {
  const key = timeZone ?? "__local__";
  let fmt = dateHourFormatterCache.get(key);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    dateHourFormatterCache.set(key, fmt);
  }
  return fmt;
}

export function localDateHourParts(
  ms: number,
  timeZone?: string,
): { date: string; hour: number; hourKey: string; minute: number; second: number } {
  const parts = getDateHourFormatter(timeZone).formatToParts(ms);
  const str = (type: string, fallback: string) => parts.find((p) => p.type === type)?.value ?? fallback;
  const year = str("year", "1970");
  const month = str("month", "01").padStart(2, "0");
  const day = str("day", "01").padStart(2, "0");
  const hour = Number(str("hour", "00")) % 24;
  const minute = Number(str("minute", "00"));
  const second = Number(str("second", "00"));
  const date = `${year}-${month}-${day}`;
  const hourKey = `${date}T${String(hour).padStart(2, "0")}`;
  return { date, hour, hourKey, minute, second };
}

export function localDateKey(ms: number, timeZone?: string): string {
  return localDateHourParts(ms, timeZone).date;
}

export function ledgerMonthKey(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function localMidnightMs(dateKey: string, timeZone?: string): number {
  const [y, m, d] = dateKey.split("-").map(Number);
  const year = y ?? 1970;
  const month = (m ?? 1) - 1;
  const day = d ?? 1;
  const targetWall = Date.UTC(year, month, day, 0, 0, 0);
  let guess = targetWall;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    }).formatToParts(guess);
    const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
    const seen = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour") % 24, get("minute"), get("second"));
    const delta = targetWall - seen;
    if (delta === 0) break;
    guess += delta;
  }
  return guess;
}

function addDaysToDateKey(dateKey: string, days: number): string {
  const [y, m, d] = dateKey.split("-").map(Number);
  const dt = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, (d ?? 1) + days));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
}

/** Returns 0 for Monday .. 6 for Sunday for a `YYYY-MM-DD` date key. */
export function weekdayIndexMon0(dateKey: string): number {
  const [y, m, d] = dateKey.split("-").map(Number);
  const utcDay = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1)).getUTCDay();
  return (utcDay + 6) % 7;
}

export interface DaySliceInterval {
  date: string;
  startMs: number;
  endMs: number;
}

export interface HourSliceInterval {
  date: string;
  hour: number;
  hourKey: string;
  startMs: number;
  endMs: number;
}

export function splitIntervalByLocalHour(startMs: number, endMs: number, timeZone?: string): HourSliceInterval[] {
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return [];
  const slices: HourSliceInterval[] = [];
  let cursor = startMs;
  let guard = 0;
  while (cursor < endMs && guard < 2000) {
    guard += 1;
    const p = localDateHourParts(cursor, timeZone);
    const subSec = ((cursor % 1000) + 1000) % 1000;
    const elapsedInHourMs = (p.minute * 60 + p.second) * 1000 + subSec;
    const remainingMs = Math.max(1, 3_600_000 - elapsedInHourMs);
    const sliceEnd = Math.min(endMs, cursor + remainingMs);
    if (sliceEnd > cursor) {
      slices.push({
        date: p.date,
        hour: p.hour,
        hourKey: p.hourKey,
        startMs: cursor,
        endMs: sliceEnd,
      });
    }
    if (sliceEnd <= cursor) break;
    cursor = sliceEnd;
  }
  return slices;
}

export function splitIntervalByLocalDay(startMs: number, endMs: number, timeZone?: string): DaySliceInterval[] {
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return [];
  const slices: DaySliceInterval[] = [];
  let cursor = startMs;
  let guard = 0;
  while (cursor < endMs && guard < 366) {
    guard += 1;
    const date = localDateKey(cursor, timeZone);
    const nextDate = addDaysToDateKey(date, 1);
    const nextMidnight = localMidnightMs(nextDate, timeZone);
    const sliceEnd = nextMidnight > cursor ? Math.min(endMs, nextMidnight) : endMs;
    if (sliceEnd > cursor) slices.push({ date, startMs: cursor, endMs: sliceEnd });
    if (sliceEnd <= cursor) break;
    cursor = sliceEnd;
  }
  return slices;
}

export interface ResolvedRange {
  fromMs: number | null;
  toMs: number | null;
  fromDate: string | null;
  toDate: string | null;
  periodDays: number;
}

export function resolveTimeRange(filter: TimeFilter, nowMs: number = Date.now(), timeZone?: string): ResolvedRange {
  const todayKey = localDateKey(nowMs, timeZone);
  const tomorrowStart = localMidnightMs(addDaysToDateKey(todayKey, 1), timeZone);

  switch (filter.preset) {
    case "today":
      return { fromMs: localMidnightMs(todayKey, timeZone), toMs: tomorrowStart, fromDate: todayKey, toDate: todayKey, periodDays: 1 };
    case "week": {
      const offsetFromMon = weekdayIndexMon0(todayKey);
      const startKey = addDaysToDateKey(todayKey, -offsetFromMon);
      return {
        fromMs: localMidnightMs(startKey, timeZone),
        toMs: tomorrowStart,
        fromDate: startKey,
        toDate: todayKey,
        periodDays: offsetFromMon + 1,
      };
    }
    case "7d": {
      const startKey = addDaysToDateKey(todayKey, -6);
      return { fromMs: localMidnightMs(startKey, timeZone), toMs: tomorrowStart, fromDate: startKey, toDate: todayKey, periodDays: 7 };
    }
    case "30d": {
      const startKey = addDaysToDateKey(todayKey, -29);
      return { fromMs: localMidnightMs(startKey, timeZone), toMs: tomorrowStart, fromDate: startKey, toDate: todayKey, periodDays: 30 };
    }
    case "month": {
      const startKey = `${todayKey.slice(0, 7)}-01`;
      const dayOfMonth = Math.max(1, Number(todayKey.slice(8, 10)) || 1);
      return { fromMs: localMidnightMs(startKey, timeZone), toMs: tomorrowStart, fromDate: startKey, toDate: todayKey, periodDays: dayOfMonth };
    }
    case "custom": {
      const fromDate = filter.from ?? null;
      const toDate = filter.to ?? null;
      const fromMs = fromDate ? localMidnightMs(fromDate, timeZone) : null;
      const toMs = toDate ? localMidnightMs(addDaysToDateKey(toDate, 1), timeZone) : null;
      const periodDays = fromMs !== null && toMs !== null && toMs > fromMs ? Math.max(1, Math.round((toMs - fromMs) / 86_400_000)) : 30;
      return { fromMs, toMs, fromDate, toDate, periodDays };
    }
    case "all":
    default:
      return { fromMs: null, toMs: null, fromDate: null, toDate: null, periodDays: 30 };
  }
}

export function matchProjectGroup(projectRoot: string, groups: readonly ProjectGroup[]): ProjectGroup | null {
  if (!/^(repo|project|local|priv):/.test(projectRoot)) {
    for (const group of groups) {
      for (const path of group.projectPaths) {
        if (sameWorkspacePath(path, projectRoot)) return group;
      }
    }
  }
  if (projectRoot.startsWith("project:")) {
    return groups.find((group) => normalizeAssignedProjectKey(group.name) === projectRoot) ?? null;
  }
  return null;
}

export function clipRecordToRange(record: TurnRecord, range: ResolvedRange): TurnRecord | null {
  const start = range.fromMs !== null ? Math.max(record.startedAtMs, range.fromMs) : record.startedAtMs;
  const end = range.toMs !== null ? Math.min(record.endedAtMs, range.toMs) : record.endedAtMs;
  if (end <= start) return null;
  return { ...record, startedAtMs: start, endedAtMs: end, durationMs: end - start };
}

export function filterTurnRecords(
  records: readonly TurnRecord[],
  filter: TimeFilter,
  nowMs: number = Date.now(),
  timeZone?: string,
  defaultIncludeBackground = false,
  projectGroups: readonly ProjectGroup[] = [],
): { range: ResolvedRange; matched: TurnRecord[] } {
  const range = resolveTimeRange(filter, nowMs, timeZone);
  const includeBg = filter.includeBackground ?? defaultIncludeBackground;
  const matched: TurnRecord[] = [];
  for (const record of records) {
    if (!includeBg && record.background) continue;
    if (filter.projectId && record.projectId !== filter.projectId) continue;
    if (filter.groupId) {
      const grp = matchProjectGroup(record.projectRoot, projectGroups);
      if (filter.groupId === "__ungrouped__") {
        if (grp !== null) continue;
      } else if (grp?.id !== filter.groupId) {
        continue;
      }
    }
    if (filter.family && record.family !== filter.family) continue;
    if (filter.accountId && record.accountId !== filter.accountId) continue;
    const clipped = clipRecordToRange(record, range);
    if (clipped) matched.push(clipped);
  }
  return { range, matched };
}

export interface AggregateOptions {
  nowMs?: number;
  timeZone?: string;
  inFlightCount?: number;
  defaultIncludeBackground?: boolean;
  /** Optional user-defined client/task groups combining multiple repositories. */
  projectGroups?: readonly ProjectGroup[];
  /** Optional privacy-safe keyboard/editor coding heartbeat sessions. */
  editorRecords?: readonly EditorActivityRecord[];
  /** Optional synced remote-device turn records to merge cleanly by id and repoKey. */
  extraRecords?: readonly TurnRecord[];
}

/**
 * Merges synced remote-device turn records with local turns:
 * - Deduplicates by `id` (local record takes precedence).
 * - Maps remote turns sharing a canonical `repoKey` onto the matching local project identity.
 */
export function mergeRemoteTurnRecords(local: readonly TurnRecord[], remote: readonly TurnRecord[]): TurnRecord[] {
  if (remote.length === 0) return [...local];
  const seenIds = new Set<string>();
  const localByRepo = new Map<string, { projectId: string; projectName: string; projectRoot: string }>();
  for (const r of local) {
    seenIds.add(r.id);
    if (r.repoKey && !localByRepo.has(r.repoKey)) {
      localByRepo.set(r.repoKey, {
        projectId: r.projectId,
        projectName: r.projectName,
        projectRoot: r.projectRoot,
      });
    }
  }
  const merged: TurnRecord[] = [...local];
  for (const rem of remote) {
    if (seenIds.has(rem.id)) continue;
    seenIds.add(rem.id);
    const localProj = rem.repoKey ? localByRepo.get(rem.repoKey) : undefined;
    merged.push(
      localProj
        ? {
            ...rem,
            projectId: localProj.projectId,
            projectName: localProj.projectName,
            projectRoot: localProj.projectRoot,
          }
        : rem,
    );
  }
  return merged;
}

function clipEditorRecordToRange(record: EditorActivityRecord, range: ResolvedRange): EditorActivityRecord | null {
  const start = range.fromMs !== null ? Math.max(record.startedAtMs, range.fromMs) : record.startedAtMs;
  const end = range.toMs !== null ? Math.min(record.endedAtMs, range.toMs) : record.endedAtMs;
  if (end <= start) return null;
  const rawSpan = record.endedAtMs - record.startedAtMs;
  const weight = rawSpan > 0 ? (end - start) / rawSpan : 1;
  return {
    ...record,
    startedAtMs: start,
    endedAtMs: end,
    durationMs: end - start,
    eventCount: Math.max(1, Math.round(record.eventCount * weight)),
  };
}

function filterEditorRecords(
  records: readonly EditorActivityRecord[],
  filter: TimeFilter,
  range: ResolvedRange,
  projectGroups: readonly ProjectGroup[],
): EditorActivityRecord[] {
  if (filter.family || filter.accountId) return [];
  const matched: EditorActivityRecord[] = [];
  for (const record of records) {
    if (filter.projectId && record.projectId !== filter.projectId) continue;
    if (filter.groupId) {
      const grp = matchProjectGroup(record.projectRoot, projectGroups);
      if (filter.groupId === "__ungrouped__") {
        if (grp !== null) continue;
      } else if (grp?.id !== filter.groupId) {
        continue;
      }
    }
    const clipped = clipEditorRecordToRange(record, range);
    if (clipped) matched.push(clipped);
  }
  return matched;
}

export function aggregateTimeReport(records: readonly TurnRecord[], filter: TimeFilter, options: AggregateOptions = {}): TimeReport {
  const nowMs = options.nowMs ?? Date.now();
  const timeZone = options.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? "UTC";
  const groupsConfig = options.projectGroups ?? [];
  const { range, matched } = filterTurnRecords(records, filter, nowMs, timeZone, options.defaultIncludeBackground ?? false, groupsConfig);
  const matchedEditor = filterEditorRecords(options.editorRecords ?? [], filter, range, groupsConfig);

  // For `all`, derive periodDays from the observed span (at least 1 day).
  let periodDays = range.periodDays;
  if (filter.preset === "all" && (matched.length > 0 || matchedEditor.length > 0)) {
    let minStart = Infinity;
    let maxEnd = -Infinity;
    for (const r of matched) {
      if (r.startedAtMs < minStart) minStart = r.startedAtMs;
      if (r.endedAtMs > maxEnd) maxEnd = r.endedAtMs;
    }
    for (const r of matchedEditor) {
      if (r.startedAtMs < minStart) minStart = r.startedAtMs;
      if (r.endedAtMs > maxEnd) maxEnd = r.endedAtMs;
    }
    if (Number.isFinite(minStart) && Number.isFinite(maxEnd) && maxEnd > minStart) {
      periodDays = Math.max(1, Math.ceil((maxEnd - minStart) / 86_400_000));
    }
  }

  const allIntervals: Array<[number, number]> = [];
  let totalActiveMs = 0;
  let totalWastedMs = 0;
  let totalFailed = 0;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalCacheReadTokens = 0;
  let totalCacheWriteTokens = 0;
  let totalActualTokens = 0;
  let totalCachedTokens = 0;
  let totalTokensSum = 0;
  let totalEstimatedCostUsd = 0;
  let totalCacheSavingsUsd = 0;

  interface ModelAcc {
    model: string;
    family: Family;
    activeTurnMs: number;
    intervals: Array<[number, number]>;
    turnCount: number;
    failedTurnCount: number;
    wastedTurnMs: number;
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
    actualTokens: number;
    cachedTokens: number;
    totalTokens: number;
    estimatedCostUsd: number;
    cacheSavingsUsd: number;
  }

  interface ProjectAcc {
    projectId: string;
    projectName: string;
    projectRoot: string;
    groupId: string | null;
    groupName: string | null;
    activeTurnMs: number;
    wastedTurnMs: number;
    intervals: Array<[number, number]>;
    codingIntervals: Array<[number, number]>;
    codingEventCount: number;
    turnCount: number;
    failedTurnCount: number;
    lastActiveMs: number;
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
    actualTokens: number;
    cachedTokens: number;
    totalTokens: number;
    estimatedCostUsd: number;
    cacheSavingsUsd: number;
    accounts: Map<string, { accountId: string | null; accountLabel: string; family: Family; activeTurnMs: number; intervals: Array<[number, number]>; turnCount: number; actualTokens: number; cachedTokens: number; totalTokens: number; estimatedCostUsd: number }>;
    models: Map<string, ModelAcc>;
    days: Map<string, { activeTurnMs: number; intervals: Array<[number, number]>; codingIntervals: Array<[number, number]>; turnIds: Set<string>; actualTokens: number; cachedTokens: number; totalTokens: number; estimatedCostUsd: number }>;
  }

  interface GroupAcc {
    groupId: string;
    groupName: string;
    projectNames: Set<string>;
    activeTurnMs: number;
    wastedTurnMs: number;
    intervals: Array<[number, number]>;
    codingIntervals: Array<[number, number]>;
    turnCount: number;
    failedTurnCount: number;
    actualTokens: number;
    cachedTokens: number;
    totalTokens: number;
    estimatedCostUsd: number;
  }

  interface HourAcc {
    activeTurnMs: number;
    intervals: Array<[number, number]>;
    turnIds: Set<string>;
    actualTokens: number;
    cachedTokens: number;
    totalTokens: number;
    estimatedCostUsd: number;
  }

  const projectsMap = new Map<string, ProjectAcc>();
  const groupsMap = new Map<string, GroupAcc>();
  const globalDays = new Map<string, { activeTurnMs: number; intervals: Array<[number, number]>; codingIntervals: Array<[number, number]>; turnIds: Set<string>; actualTokens: number; cachedTokens: number; totalTokens: number; estimatedCostUsd: number }>();
  const globalHours = new Map<number, HourAcc>();
  const recentHourBuckets = new Map<string, HourAcc & { date: string; hour: number }>();
  const familiesMap = new Map<Family, { activeTurnMs: number; intervals: Array<[number, number]>; turnCount: number; actualTokens: number; cachedTokens: number; totalTokens: number; estimatedCostUsd: number }>();
  const globalModels = new Map<string, ModelAcc>();
  const languageMap = new Map<string, { intervals: Array<[number, number]>; eventCount: number }>();
  const allCodingIntervals: Array<[number, number]> = [];
  let totalCodingEventCount = 0;

  for (const rec of matched) {
    const tok = computeTurnTokens(rec);
    const recIn = tok.inputTokens;
    const recOut = tok.outputTokens;
    const recCacheRead = tok.cacheReadTokens;
    const recCacheWrite = tok.cacheWriteTokens;
    const recActual = tok.actualTokens;
    const recCached = tok.cachedTokens;
    const recTot = tok.totalTokens;
    let recCost = rec.estimatedCostUsd ?? 0;
    let recSavings = rec.cacheSavingsUsd ?? 0;
    if (recTot > 0 && rec.estimatedCostUsd === undefined) {
      const priced = estimateTokenCostUsd(rec.model, rec.family, {
        inputTokens: recIn,
        outputTokens: recOut,
        cacheReadTokens: recCacheRead,
        cacheWriteTokens: recCacheWrite,
        cacheWrite5mTokens: rec.cacheWrite5mTokens,
        cacheWrite1hTokens: rec.cacheWrite1hTokens,
      });
      recCost = priced.billableCostUsd;
      recSavings = priced.cacheSavingsUsd;
    }

    totalActiveMs += rec.durationMs;
    totalInputTokens += recIn;
    totalOutputTokens += recOut;
    totalCacheReadTokens += recCacheRead;
    totalCacheWriteTokens += recCacheWrite;
    totalActualTokens += recActual;
    totalCachedTokens += recCached;
    totalTokensSum += recTot;
    totalEstimatedCostUsd += recCost;
    totalCacheSavingsUsd += recSavings;
    if (rec.outcome === "failed") {
      totalFailed += 1;
      totalWastedMs += rec.durationMs;
    }
    allIntervals.push([rec.startedAtMs, rec.endedAtMs]);

    const matchedGroup = matchProjectGroup(rec.projectRoot, groupsConfig);

    let proj = projectsMap.get(rec.projectId);
    if (!proj) {
      proj = {
        projectId: rec.projectId,
        projectName: rec.projectName,
        projectRoot: rec.projectRoot,
        groupId: matchedGroup?.id ?? null,
        groupName: matchedGroup?.name ?? null,
        activeTurnMs: 0,
        wastedTurnMs: 0,
        intervals: [],
        codingIntervals: [],
        codingEventCount: 0,
        turnCount: 0,
        failedTurnCount: 0,
        lastActiveMs: 0,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        actualTokens: 0,
        cachedTokens: 0,
        totalTokens: 0,
        estimatedCostUsd: 0,
        cacheSavingsUsd: 0,
        accounts: new Map(),
        models: new Map(),
        days: new Map(),
      };
      projectsMap.set(rec.projectId, proj);
    }
    proj.activeTurnMs += rec.durationMs;
    proj.inputTokens += recIn;
    proj.outputTokens += recOut;
    proj.cacheReadTokens += recCacheRead;
    proj.cacheWriteTokens += recCacheWrite;
    proj.actualTokens += recActual;
    proj.cachedTokens += recCached;
    proj.totalTokens += recTot;
    proj.estimatedCostUsd += recCost;
    proj.cacheSavingsUsd += recSavings;
    if (rec.outcome === "failed") {
      proj.failedTurnCount += 1;
      proj.wastedTurnMs += rec.durationMs;
    }
    proj.intervals.push([rec.startedAtMs, rec.endedAtMs]);
    proj.turnCount += 1;
    if (rec.endedAtMs > proj.lastActiveMs) proj.lastActiveMs = rec.endedAtMs;

    const accKey = `${rec.family}:${rec.accountId ?? "unassigned"}`;
    let acc = proj.accounts.get(accKey);
    if (!acc) {
      acc = {
        accountId: rec.accountId,
        accountLabel: rec.accountLabel ?? "Default",
        family: rec.family,
        activeTurnMs: 0,
        intervals: [],
        turnCount: 0,
        actualTokens: 0,
        cachedTokens: 0,
        totalTokens: 0,
        estimatedCostUsd: 0,
      };
      proj.accounts.set(accKey, acc);
    }
    acc.activeTurnMs += rec.durationMs;
    acc.intervals.push([rec.startedAtMs, rec.endedAtMs]);
    acc.turnCount += 1;
    acc.actualTokens += recActual;
    acc.cachedTokens += recCached;
    acc.totalTokens += recTot;
    acc.estimatedCostUsd += recCost;

    if (groupsConfig.length > 0) {
      const gId = matchedGroup?.id ?? "__ungrouped__";
      const gName = matchedGroup?.name ?? "Ungrouped";
      let gAcc = groupsMap.get(gId);
      if (!gAcc) {
        gAcc = {
          groupId: gId,
          groupName: gName,
          projectNames: new Set(),
          activeTurnMs: 0,
          wastedTurnMs: 0,
          intervals: [],
          codingIntervals: [],
          turnCount: 0,
          failedTurnCount: 0,
          actualTokens: 0,
          cachedTokens: 0,
          totalTokens: 0,
          estimatedCostUsd: 0,
        };
        groupsMap.set(gId, gAcc);
      }
      gAcc.projectNames.add(rec.projectName);
      gAcc.activeTurnMs += rec.durationMs;
      gAcc.actualTokens += recActual;
      gAcc.cachedTokens += recCached;
      gAcc.totalTokens += recTot;
      gAcc.estimatedCostUsd += recCost;
      if (rec.outcome === "failed") {
        gAcc.failedTurnCount += 1;
        gAcc.wastedTurnMs += rec.durationMs;
      }
      gAcc.intervals.push([rec.startedAtMs, rec.endedAtMs]);
      gAcc.turnCount += 1;
    }

    const modelName = rec.model?.trim() || "default";
    const modelKey = `${rec.family}:${modelName}`;
    for (const targetMap of [proj.models, globalModels]) {
      let m = targetMap.get(modelKey);
      if (!m) {
        m = {
          model: modelName,
          family: rec.family,
          activeTurnMs: 0,
          intervals: [],
          turnCount: 0,
          failedTurnCount: 0,
          wastedTurnMs: 0,
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          actualTokens: 0,
          cachedTokens: 0,
          totalTokens: 0,
          estimatedCostUsd: 0,
          cacheSavingsUsd: 0,
        };
        targetMap.set(modelKey, m);
      }
      m.activeTurnMs += rec.durationMs;
      m.intervals.push([rec.startedAtMs, rec.endedAtMs]);
      m.turnCount += 1;
      m.inputTokens += recIn;
      m.outputTokens += recOut;
      m.cacheReadTokens += recCacheRead;
      m.cacheWriteTokens += recCacheWrite;
      m.actualTokens += recActual;
      m.cachedTokens += recCached;
      m.totalTokens += recTot;
      m.estimatedCostUsd += recCost;
      m.cacheSavingsUsd += recSavings;
      if (rec.outcome === "failed") {
        m.failedTurnCount += 1;
        m.wastedTurnMs += rec.durationMs;
      }
    }

    let fam = familiesMap.get(rec.family);
    if (!fam) {
      fam = { activeTurnMs: 0, intervals: [], turnCount: 0, actualTokens: 0, cachedTokens: 0, totalTokens: 0, estimatedCostUsd: 0 };
      familiesMap.set(rec.family, fam);
    }
    fam.activeTurnMs += rec.durationMs;
    fam.intervals.push([rec.startedAtMs, rec.endedAtMs]);
    fam.turnCount += 1;
    fam.actualTokens += recActual;
    fam.cachedTokens += recCached;
    fam.totalTokens += recTot;
    fam.estimatedCostUsd += recCost;

    const slices = splitIntervalByLocalDay(rec.startedAtMs, rec.endedAtMs, timeZone);
    const totalSliceSpan = Math.max(1, rec.endedAtMs - rec.startedAtMs);
    for (const slice of slices) {
      const sliceDuration = slice.endMs - slice.startMs;
      const weight = sliceDuration / totalSliceSpan;

      let pDay = proj.days.get(slice.date);
      if (!pDay) {
        pDay = { activeTurnMs: 0, intervals: [], codingIntervals: [], turnIds: new Set(), actualTokens: 0, cachedTokens: 0, totalTokens: 0, estimatedCostUsd: 0 };
        proj.days.set(slice.date, pDay);
      }
      pDay.activeTurnMs += sliceDuration;
      pDay.intervals.push([slice.startMs, slice.endMs]);
      pDay.turnIds.add(rec.id);
      pDay.actualTokens += Math.round(recActual * weight);
      pDay.cachedTokens += Math.round(recCached * weight);
      pDay.totalTokens += Math.round(recTot * weight);
      pDay.estimatedCostUsd += recCost * weight;

      let gDay = globalDays.get(slice.date);
      if (!gDay) {
        gDay = { activeTurnMs: 0, intervals: [], codingIntervals: [], turnIds: new Set(), actualTokens: 0, cachedTokens: 0, totalTokens: 0, estimatedCostUsd: 0 };
        globalDays.set(slice.date, gDay);
      }
      gDay.activeTurnMs += sliceDuration;
      gDay.intervals.push([slice.startMs, slice.endMs]);
      gDay.turnIds.add(rec.id);
      gDay.actualTokens += Math.round(recActual * weight);
      gDay.cachedTokens += Math.round(recCached * weight);
      gDay.totalTokens += Math.round(recTot * weight);
      gDay.estimatedCostUsd += recCost * weight;
    }

    const hourSlices = splitIntervalByLocalHour(rec.startedAtMs, rec.endedAtMs, timeZone);
    for (const hSlice of hourSlices) {
      const hDuration = hSlice.endMs - hSlice.startMs;
      const weight = hDuration / totalSliceSpan;
      const wActual = Math.round(recActual * weight);
      const wCached = Math.round(recCached * weight);
      const wTotal = Math.round(recTot * weight);
      const wCost = recCost * weight;

      let gHour = globalHours.get(hSlice.hour);
      if (!gHour) {
        gHour = { activeTurnMs: 0, intervals: [], turnIds: new Set(), actualTokens: 0, cachedTokens: 0, totalTokens: 0, estimatedCostUsd: 0 };
        globalHours.set(hSlice.hour, gHour);
      }
      gHour.activeTurnMs += hDuration;
      gHour.intervals.push([hSlice.startMs, hSlice.endMs]);
      gHour.turnIds.add(rec.id);
      gHour.actualTokens += wActual;
      gHour.cachedTokens += wCached;
      gHour.totalTokens += wTotal;
      gHour.estimatedCostUsd += wCost;

      let rHour = recentHourBuckets.get(hSlice.hourKey);
      if (!rHour) {
        rHour = {
          date: hSlice.date,
          hour: hSlice.hour,
          activeTurnMs: 0,
          intervals: [],
          turnIds: new Set(),
          actualTokens: 0,
          cachedTokens: 0,
          totalTokens: 0,
          estimatedCostUsd: 0,
        };
        recentHourBuckets.set(hSlice.hourKey, rHour);
      }
      rHour.activeTurnMs += hDuration;
      rHour.intervals.push([hSlice.startMs, hSlice.endMs]);
      rHour.turnIds.add(rec.id);
      rHour.actualTokens += wActual;
      rHour.cachedTokens += wCached;
      rHour.totalTokens += wTotal;
      rHour.estimatedCostUsd += wCost;
    }
  }

  for (const rec of matchedEditor) {
    allCodingIntervals.push([rec.startedAtMs, rec.endedAtMs]);
    totalCodingEventCount += rec.eventCount;

    const matchedGroup = groupsConfig.length > 0 ? matchProjectGroup(rec.projectRoot, groupsConfig) : null;
    if (matchedGroup) {
      let grp = groupsMap.get(matchedGroup.id);
      if (!grp) {
        grp = {
          groupId: matchedGroup.id,
          groupName: matchedGroup.name,
          projectNames: new Set(),
          activeTurnMs: 0,
          wastedTurnMs: 0,
          intervals: [],
          codingIntervals: [],
          turnCount: 0,
          failedTurnCount: 0,
          actualTokens: 0,
          cachedTokens: 0,
          totalTokens: 0,
          estimatedCostUsd: 0,
        };
        groupsMap.set(matchedGroup.id, grp);
      }
      grp.projectNames.add(rec.projectName);
      grp.codingIntervals.push([rec.startedAtMs, rec.endedAtMs]);
    }

    let proj = projectsMap.get(rec.projectId);
    if (!proj) {
      proj = {
        projectId: rec.projectId,
        projectName: rec.projectName,
        projectRoot: rec.projectRoot,
        groupId: matchedGroup?.id ?? null,
        groupName: matchedGroup?.name ?? null,
        activeTurnMs: 0,
        wastedTurnMs: 0,
        intervals: [],
        codingIntervals: [],
        codingEventCount: 0,
        turnCount: 0,
        failedTurnCount: 0,
        lastActiveMs: 0,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        actualTokens: 0,
        cachedTokens: 0,
        totalTokens: 0,
        estimatedCostUsd: 0,
        cacheSavingsUsd: 0,
        accounts: new Map(),
        models: new Map(),
        days: new Map(),
      };
      projectsMap.set(rec.projectId, proj);
    }
    proj.codingIntervals.push([rec.startedAtMs, rec.endedAtMs]);
    proj.codingEventCount += rec.eventCount;
    if (rec.endedAtMs > proj.lastActiveMs) proj.lastActiveMs = rec.endedAtMs;

    const langKey = rec.language || "unknown";
    let langEntry = languageMap.get(langKey);
    if (!langEntry) {
      langEntry = { intervals: [], eventCount: 0 };
      languageMap.set(langKey, langEntry);
    }
    langEntry.intervals.push([rec.startedAtMs, rec.endedAtMs]);
    langEntry.eventCount += rec.eventCount;

    for (const slice of splitIntervalByLocalDay(rec.startedAtMs, rec.endedAtMs, timeZone)) {
      let pDay = proj.days.get(slice.date);
      if (!pDay) {
        pDay = { activeTurnMs: 0, intervals: [], codingIntervals: [], turnIds: new Set(), actualTokens: 0, cachedTokens: 0, totalTokens: 0, estimatedCostUsd: 0 };
        proj.days.set(slice.date, pDay);
      }
      pDay.codingIntervals.push([slice.startMs, slice.endMs]);

      let gDay = globalDays.get(slice.date);
      if (!gDay) {
        gDay = { activeTurnMs: 0, intervals: [], codingIntervals: [], turnIds: new Set(), actualTokens: 0, cachedTokens: 0, totalTokens: 0, estimatedCostUsd: 0 };
        globalDays.set(slice.date, gDay);
      }
      gDay.codingIntervals.push([slice.startMs, slice.endMs]);
    }
  }

  const toModelSlices = (map: Map<string, ModelAcc>): ModelTimeSlice[] =>
    [...map.values()]
      .map((m) => ({
        model: m.model,
        family: m.family,
        activeTurnMs: m.activeTurnMs,
        wallClockMs: mergeIntervalsMs(m.intervals),
        turnCount: m.turnCount,
        failedTurnCount: m.failedTurnCount,
        wastedTurnMs: m.wastedTurnMs,
        avgTurnMs: m.turnCount > 0 ? Math.round(m.activeTurnMs / m.turnCount) : 0,
        successRatePct: m.turnCount > 0 ? Math.round(((m.turnCount - m.failedTurnCount) / m.turnCount) * 1000) / 10 : 100,
        inputTokens: m.inputTokens,
        outputTokens: m.outputTokens,
        cacheReadTokens: m.cacheReadTokens,
        cacheWriteTokens: m.cacheWriteTokens,
        actualTokens: m.actualTokens,
        cachedTokens: m.cachedTokens,
        totalTokens: m.totalTokens,
        estimatedCostUsd: roundUsd(m.estimatedCostUsd),
        cacheSavingsUsd: roundUsd(m.cacheSavingsUsd),
      }))
      .sort((a, b) => b.activeTurnMs - a.activeTurnMs);

  const projects: ProjectTimeBreakdown[] = [...projectsMap.values()]
    .map((proj): ProjectTimeBreakdown => {
      const byAccount: AccountTimeSlice[] = [...proj.accounts.values()]
        .map((acc) => ({
          accountId: acc.accountId,
          accountLabel: acc.accountLabel,
          family: acc.family,
          activeTurnMs: acc.activeTurnMs,
          wallClockMs: mergeIntervalsMs(acc.intervals),
          turnCount: acc.turnCount,
          actualTokens: acc.actualTokens,
          cachedTokens: acc.cachedTokens,
          totalTokens: acc.totalTokens,
          estimatedCostUsd: roundUsd(acc.estimatedCostUsd),
        }))
        .sort((a, b) => b.activeTurnMs - a.activeTurnMs);

      const byDay: DayTimeSlice[] = [...proj.days.entries()]
        .map(([date, d]) => ({
          date,
          activeTurnMs: d.activeTurnMs,
          wallClockMs: mergeIntervalsMs(d.intervals),
          codingMs: mergeIntervalsMs(d.codingIntervals),
          totalWorkMs: mergeIntervalsMs([...d.intervals, ...d.codingIntervals]),
          turnCount: d.turnIds.size,
          actualTokens: d.actualTokens,
          cachedTokens: d.cachedTokens,
          totalTokens: d.totalTokens,
          estimatedCostUsd: roundUsd(d.estimatedCostUsd),
        }))
        .sort((a, b) => a.date.localeCompare(b.date));

      return {
        projectId: proj.projectId,
        projectName: proj.projectName,
        projectRoot: proj.projectRoot,
        groupId: proj.groupId,
        groupName: proj.groupName,
        activeTurnMs: proj.activeTurnMs,
        wallClockMs: mergeIntervalsMs(proj.intervals),
        codingMs: mergeIntervalsMs(proj.codingIntervals),
        totalWorkMs: mergeIntervalsMs([...proj.intervals, ...proj.codingIntervals]),
        wastedTurnMs: proj.wastedTurnMs,
        turnCount: proj.turnCount,
        failedTurnCount: proj.failedTurnCount,
        avgTurnMs: proj.turnCount > 0 ? Math.round(proj.activeTurnMs / proj.turnCount) : 0,
        lastActiveAt: proj.lastActiveMs > 0 ? new Date(proj.lastActiveMs).toISOString() : null,
        inputTokens: proj.inputTokens,
        outputTokens: proj.outputTokens,
        cacheReadTokens: proj.cacheReadTokens,
        cacheWriteTokens: proj.cacheWriteTokens,
        actualTokens: proj.actualTokens,
        cachedTokens: proj.cachedTokens,
        totalTokens: proj.totalTokens,
        estimatedCostUsd: roundUsd(proj.estimatedCostUsd),
        cacheSavingsUsd: roundUsd(proj.cacheSavingsUsd),
        byAccount,
        byModel: toModelSlices(proj.models),
        byDay,
      };
    })
    .sort((a, b) => b.totalWorkMs - a.totalWorkMs || b.activeTurnMs - a.activeTurnMs || b.codingMs - a.codingMs);

  const groups: GroupTimeBreakdown[] = [...groupsMap.values()]
    .map((g) => ({
      groupId: g.groupId,
      groupName: g.groupName,
      projectCount: g.projectNames.size,
      projectNames: [...g.projectNames].sort(),
      activeTurnMs: g.activeTurnMs,
      wallClockMs: mergeIntervalsMs(g.intervals),
      wastedTurnMs: g.wastedTurnMs,
      turnCount: g.turnCount,
      failedTurnCount: g.failedTurnCount,
      actualTokens: g.actualTokens,
      cachedTokens: g.cachedTokens,
      totalTokens: g.totalTokens,
      estimatedCostUsd: roundUsd(g.estimatedCostUsd),
    }))
    .sort((a, b) => b.wallClockMs - a.wallClockMs || b.activeTurnMs - a.activeTurnMs);

  const byDay: DayTimeSlice[] = [...globalDays.entries()]
    .map(([date, d]) => ({
      date,
      activeTurnMs: d.activeTurnMs,
      wallClockMs: mergeIntervalsMs(d.intervals),
      codingMs: mergeIntervalsMs(d.codingIntervals),
      totalWorkMs: mergeIntervalsMs([...d.intervals, ...d.codingIntervals]),
      turnCount: d.turnIds.size,
      actualTokens: d.actualTokens,
      cachedTokens: d.cachedTokens,
      totalTokens: d.totalTokens,
      estimatedCostUsd: roundUsd(d.estimatedCostUsd),
    }))
    .sort((a, b) => a.date.localeCompare(b.date));

  const byHour: HourTimeSlice[] =
    matched.length === 0
      ? []
      : Array.from({ length: 24 }, (_, hour) => {
          const h = globalHours.get(hour);
          if (!h) {
            return {
              hour,
              activeTurnMs: 0,
              wallClockMs: 0,
              turnCount: 0,
              actualTokens: 0,
              cachedTokens: 0,
              totalTokens: 0,
              estimatedCostUsd: 0,
            };
          }
          return {
            hour,
            activeTurnMs: h.activeTurnMs,
            wallClockMs: mergeIntervalsMs(h.intervals),
            turnCount: h.turnIds.size,
            actualTokens: h.actualTokens,
            cachedTokens: h.cachedTokens,
            totalTokens: h.totalTokens,
            estimatedCostUsd: roundUsd(h.estimatedCostUsd),
          };
        });

  const recentHours: RecentHourTimeSlice[] = (() => {
    if (matched.length === 0) return [];
    const nowParts = localDateHourParts(nowMs, timeZone);
    const subSec = ((nowMs % 1000) + 1000) % 1000;
    const currentHourStart = nowMs - ((nowParts.minute * 60 + nowParts.second) * 1000 + subSec);
    const slots: Array<{ date: string; hour: number; hourKey: string }> = [];
    const seenHourKeys = new Set<string>();
    for (let step = 0; step < 26 && slots.length < 24; step += 1) {
      const p = localDateHourParts(currentHourStart - step * 3_600_000, timeZone);
      if (seenHourKeys.has(p.hourKey)) continue;
      seenHourKeys.add(p.hourKey);
      slots.push({ date: p.date, hour: p.hour, hourKey: p.hourKey });
    }
    slots.reverse();
    return slots.map((slot) => {
      const b = recentHourBuckets.get(slot.hourKey);
      if (!b) {
        return {
          hourKey: slot.hourKey,
          date: slot.date,
          hour: slot.hour,
          activeTurnMs: 0,
          wallClockMs: 0,
          turnCount: 0,
          actualTokens: 0,
          cachedTokens: 0,
          totalTokens: 0,
          estimatedCostUsd: 0,
        };
      }
      return {
        hourKey: slot.hourKey,
        date: slot.date,
        hour: slot.hour,
        activeTurnMs: b.activeTurnMs,
        wallClockMs: mergeIntervalsMs(b.intervals),
        turnCount: b.turnIds.size,
        actualTokens: b.actualTokens,
        cachedTokens: b.cachedTokens,
        totalTokens: b.totalTokens,
        estimatedCostUsd: roundUsd(b.estimatedCostUsd),
      };
    });
  })();

  const byFamily = [...familiesMap.entries()]
    .map(([family, f]) => ({
      family,
      activeTurnMs: f.activeTurnMs,
      wallClockMs: mergeIntervalsMs(f.intervals),
      turnCount: f.turnCount,
      actualTokens: f.actualTokens,
      cachedTokens: f.cachedTokens,
      totalTokens: f.totalTokens,
      estimatedCostUsd: roundUsd(f.estimatedCostUsd),
    }))
    .sort((a, b) => b.activeTurnMs - a.activeTurnMs);

  const byLanguage: LanguageCodingSlice[] = [...languageMap.entries()]
    .map(([language, l]) => ({
      language,
      codingMs: mergeIntervalsMs(l.intervals),
      eventCount: l.eventCount,
    }))
    .sort((a, b) => b.codingMs - a.codingMs || a.language.localeCompare(b.language));

  return {
    generatedAt: new Date(nowMs).toISOString(),
    timeZone,
    range: {
      preset: filter.preset,
      from: range.fromDate,
      to: range.toDate,
      periodDays,
    },
    totals: {
      activeTurnMs: totalActiveMs,
      wallClockMs: mergeIntervalsMs(allIntervals),
      codingMs: mergeIntervalsMs(allCodingIntervals),
      totalWorkMs: mergeIntervalsMs([...allIntervals, ...allCodingIntervals]),
      codingEventCount: totalCodingEventCount,
      wastedTurnMs: totalWastedMs,
      turnCount: matched.length,
      failedTurnCount: totalFailed,
      avgTurnMs: matched.length > 0 ? Math.round(totalActiveMs / matched.length) : 0,
      projectCount: projects.length,
      inFlightCount: options.inFlightCount ?? 0,
      inputTokens: totalInputTokens,
      outputTokens: totalOutputTokens,
      cacheReadTokens: totalCacheReadTokens,
      cacheWriteTokens: totalCacheWriteTokens,
      actualTokens: totalActualTokens,
      cachedTokens: totalCachedTokens,
      totalTokens: totalTokensSum,
      estimatedCostUsd: roundUsd(totalEstimatedCostUsd),
      cacheSavingsUsd: roundUsd(totalCacheSavingsUsd),
    },
    groups,
    projects,
    byDay,
    byHour,
    recentHours,
    byFamily,
    byModel: toModelSlices(globalModels),
    byLanguage,
  };
}

function periodSummaryFromReport(report: TimeReport): UsagePeriodSummary {
  return {
    wallClockMs: report.totals.wallClockMs,
    activeTurnMs: report.totals.activeTurnMs,
    turnCount: report.totals.turnCount,
    actualTokens: report.totals.actualTokens ?? 0,
    cachedTokens: report.totals.cachedTokens ?? 0,
    totalTokens: report.totals.totalTokens,
    estimatedCostUsd: report.totals.estimatedCostUsd,
  };
}

export function summarizeTodayWorkspaces(matched: readonly TurnRecord[]): {
  byWorkspace: Record<string, number>;
  byProjectRoot: Record<string, number>;
} {
  const wsIntervals = new Map<string, Array<[number, number]>>();
  const rootIntervals = new Map<string, Array<[number, number]>>();
  for (const rec of matched) {
    if (rec.workspaceId) {
      let list = wsIntervals.get(rec.workspaceId);
      if (!list) wsIntervals.set(rec.workspaceId, (list = []));
      list.push([rec.startedAtMs, rec.endedAtMs]);
    }
    const root = rec.projectRoot.trim();
    if (root && !/^(repo|project|local|priv):/.test(root)) {
      const key = canonicalPathKey(root);
      let rList = rootIntervals.get(key);
      if (!rList) rootIntervals.set(key, (rList = []));
      rList.push([rec.startedAtMs, rec.endedAtMs]);
    }
  }
  const byWorkspace: Record<string, number> = {};
  for (const [wsId, intervals] of wsIntervals) {
    const ms = mergeIntervalsMs(intervals);
    if (ms > 0) byWorkspace[wsId] = ms;
  }
  const byProjectRoot: Record<string, number> = {};
  for (const [rootKey, intervals] of rootIntervals) {
    const ms = mergeIntervalsMs(intervals);
    if (ms > 0) byProjectRoot[rootKey] = ms;
  }
  return { byWorkspace, byProjectRoot };
}

export function summarizeDayAndWeek(
  records: readonly TurnRecord[],
  options: {
    defaultIncludeBackground?: boolean;
    nowMs?: number;
    timeZone?: string;
    inFlightCount?: number;
    projectGroups?: readonly ProjectGroup[];
  } = {},
): {
  today: {
    wallClockMs: number;
    activeTurnMs: number;
    activeTurnCount: number;
    byWorkspace: Record<string, number>;
    byProjectRoot: Record<string, number>;
  };
  personalUsage: PersonalUsageSummary;
} {
  const nowMs = options.nowMs ?? Date.now();
  const defaultIncludeBackground = options.defaultIncludeBackground ?? false;
  const projectGroups = options.projectGroups ?? [];
  const { matched: todayMatched } = filterTurnRecords(
    records,
    { preset: "today" },
    nowMs,
    options.timeZone,
    defaultIncludeBackground,
    projectGroups,
  );
  const todayReport = aggregateTimeReport(todayMatched, { preset: "today" }, {
    nowMs,
    timeZone: options.timeZone,
    inFlightCount: options.inFlightCount ?? 0,
    defaultIncludeBackground,
    projectGroups,
  });
  const weekReport = aggregateTimeReport(records, { preset: "week" }, {
    nowMs,
    timeZone: options.timeZone,
    inFlightCount: options.inFlightCount ?? 0,
    defaultIncludeBackground,
    projectGroups,
  });
  const { byWorkspace, byProjectRoot } = summarizeTodayWorkspaces(todayMatched);
  return {
    today: {
      wallClockMs: todayReport.totals.wallClockMs,
      activeTurnMs: todayReport.totals.activeTurnMs,
      activeTurnCount: options.inFlightCount ?? 0,
      byWorkspace,
      byProjectRoot,
    },
    personalUsage: {
      today: periodSummaryFromReport(todayReport),
      week: periodSummaryFromReport(weekReport),
      weekFromDate: weekReport.range.from,
      weekToDate: weekReport.range.to,
    },
  };
}

// --------------------------------------------------------------------------- Daemon TimeTracker

interface LedgerCacheEntry {
  mtimeMs: number;
  size: number;
  records: TurnRecord[];
}

export class TimeTracker {
  private readonly inFlight = new Map<string, InFlightTurn>();
  private readonly ledgerMutex = new Mutex();
  private readonly ledgerFileCache = new Map<string, LedgerCacheEntry>();
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private readonly resolver: ProjectResolver;
  private readonly ledgerDir: () => string;
  private readonly inflightPath: () => string;

  constructor(options: { resolver?: ProjectResolver; ledgerDir?: () => string; inflightPath?: () => string } = {}) {
    this.resolver = options.resolver ?? new ProjectResolver();
    this.ledgerDir = options.ledgerDir ?? timeLedgerDir;
    this.inflightPath = options.inflightPath ?? inflightTurnsPath;
  }

  async start(nowMs: number = Date.now()): Promise<void> {
    await this.recoverCrashedTurns(nowMs);
    this.heartbeat = setInterval(() => {
      if (this.inFlight.size === 0) return;
      const now = Date.now();
      for (const turn of this.inFlight.values()) turn.lastSeenAtMs = now;
      void this.persistInFlight().catch(() => undefined);
    }, HEARTBEAT_MS);
    this.heartbeat.unref?.();
  }

  async stop(): Promise<void> {
    if (this.heartbeat) {
      clearInterval(this.heartbeat);
      this.heartbeat = null;
    }
    await this.persistInFlight().catch(() => undefined);
  }

  activeCount(): number {
    return this.inFlight.size;
  }

  async onTurnStarted(input: {
    agent: Pick<PluginHookAgent, "id" | "workspaceId" | "provider" | "cwd" | "background">;
    turnId: string | null;
    family: Family;
    model?: string | null;
    accountId: string | null;
    accountLabel: string | null;
    paseo?: PaseoApi;
    workspaceSettings?: readonly WorkspaceCollectionRule[];
    nowMs?: number;
  }): Promise<void> {
    const now = input.nowMs ?? Date.now();
    if (this.inFlight.has(input.agent.id)) {
      await this.finishTurn(input.agent.id, "interrupted", now);
    }
    const project = await this.resolver.resolve({ workspaceId: input.agent.workspaceId, cwd: input.agent.cwd }, input.paseo);
    if (
      input.workspaceSettings &&
      !isWorkspaceUsageEnabled(
        { workspaceId: input.agent.workspaceId, cwd: input.agent.cwd, projectRoot: project.projectRoot },
        input.workspaceSettings,
      )
    ) {
      return;
    }
    let model = input.model ?? null;
    if (!model && input.paseo) {
      const refreshed = await input.paseo.agents.ref(input.agent.id).refresh().catch(() => null);
      model = refreshed?.agent?.model ?? refreshed?.agent?.runtimeInfo?.model ?? null;
    }
    const turn: InFlightTurn = {
      id: input.turnId ?? randomUUID(),
      agentId: input.agent.id,
      turnId: input.turnId,
      projectId: project.projectId,
      projectName: project.projectName,
      projectRoot: project.projectRoot,
      ...(project.repoKey ? { repoKey: project.repoKey } : {}),
      workspaceId: input.agent.workspaceId,
      provider: input.agent.provider,
      family: input.family,
      model,
      accountId: input.accountId,
      accountLabel: input.accountLabel,
      startedAtMs: now,
      lastSeenAtMs: now,
      background: input.agent.background,
    };
    this.inFlight.set(input.agent.id, turn);
    await this.persistInFlight().catch(() => undefined);
  }

  async onTurnEnded(input: {
    agentId: string;
    outcome: TurnOutcome;
    errorMessage?: string | null;
    nowMs?: number;
  }): Promise<TurnRecord | null> {
    return this.finishTurn(input.agentId, input.outcome, input.nowMs ?? Date.now(), input.errorMessage);
  }

  async onAgentEnded(agentId: string, nowMs: number = Date.now()): Promise<TurnRecord | null> {
    return this.finishTurn(agentId, "interrupted", nowMs);
  }

  async discardInFlightMatching(
    target: { path: string; workspaceId?: string | null },
    workspaceSettings?: readonly WorkspaceCollectionRule[],
  ): Promise<number> {
    let removed = 0;
    for (const [agentId, live] of this.inFlight.entries()) {
      if (
        workspaceSettings &&
        isWorkspaceUsageEnabled({ workspaceId: live.workspaceId, projectRoot: live.projectRoot }, workspaceSettings)
      ) {
        continue;
      }
      const idMatch = Boolean(target.workspaceId && live.workspaceId === target.workspaceId);
      const pathMatch = sameWorkspacePath(live.projectRoot, target.path);
      if (idMatch || pathMatch) {
        this.inFlight.delete(agentId);
        removed += 1;
      }
    }
    if (removed > 0) {
      await this.persistInFlight().catch(() => undefined);
    }
    return removed;
  }

  async listPaseoWorkspaces(paseo: PaseoApi): Promise<PaseoWorkspaceItem[]> {
    return this.resolver.listPaseoWorkspaces(paseo);
  }

  async knownWorkspaceRoots(nowMs: number = Date.now()): Promise<Array<{ path: string; name: string; workspaceId: string | null }>> {
    const records = await this.loadRecords({ preset: "30d" }, nowMs);
    const byKey = new Map<string, { path: string; name: string; workspaceId: string | null }>();
    for (let i = records.length - 1; i >= 0; i -= 1) {
      const rec = records[i]!;
      const root = rec.projectRoot.trim();
      if (!root || /^(repo|project|local|priv):/.test(root)) continue;
      const norm = normalizeFolder(root);
      const key = canonicalPathKey(norm);
      if (byKey.has(key)) continue;
      byKey.set(key, {
        path: norm,
        name: rec.projectName?.trim() || folderName(norm),
        workspaceId: rec.workspaceId ?? null,
      });
    }
    return [...byKey.values()];
  }

  async loadRecords(filter: TimeFilter, nowMs: number = Date.now(), timeZone?: string): Promise<TurnRecord[]> {
    const range = resolveTimeRange(filter, nowMs, timeZone);
    const dir = this.ledgerDir();
    const files = await readdir(dir).catch(() => [] as string[]);
    const jsonlFiles = files.filter((f) => /^\d{4}-\d{2}\.jsonl$/.test(f)).sort();

    const minMonth = range.fromMs !== null ? ledgerMonthKey(range.fromMs - 86_400_000) : null;
    const maxMonth = range.toMs !== null ? ledgerMonthKey(range.toMs + 86_400_000) : null;

    const records: TurnRecord[] = [];
    for (const file of jsonlFiles) {
      const month = file.slice(0, 7);
      if (minMonth && month < minMonth) continue;
      if (maxMonth && month > maxMonth) continue;
      const fullPath = join(dir, file);
      const parsedFile = await this.readCachedLedgerFile(fullPath);
      for (const rec of parsedFile) records.push(rec);
    }

    for (const live of this.inFlight.values()) {
      const end = Math.max(live.startedAtMs, Math.min(nowMs, live.startedAtMs + MAX_RECOVERED_TURN_MS));
      if (end > live.startedAtMs) {
        records.push({
          id: live.id,
          projectId: live.projectId,
          projectName: live.projectName,
          projectRoot: live.projectRoot,
          ...(live.repoKey ? { repoKey: live.repoKey } : {}),
          workspaceId: live.workspaceId,
          agentId: live.agentId,
          provider: live.provider,
          family: live.family,
          model: live.model,
          accountId: live.accountId,
          accountLabel: live.accountLabel,
          startedAtMs: live.startedAtMs,
          endedAtMs: end,
          durationMs: end - live.startedAtMs,
          outcome: "completed",
          background: live.background,
        });
      }
    }
    return records;
  }

  async report(filter: TimeFilter, options: AggregateOptions = {}): Promise<TimeReport> {
    const nowMs = options.nowMs ?? Date.now();
    const localRecords = await this.loadRecords(filter, nowMs, options.timeZone);
    const records = options.extraRecords?.length
      ? mergeRemoteTurnRecords(localRecords, options.extraRecords)
      : localRecords;
    return aggregateTimeReport(records, filter, {
      ...options,
      nowMs,
      inFlightCount: this.inFlight.size,
    });
  }

  async todaySummary(
    defaultIncludeBackground = false,
    nowMs: number = Date.now(),
    timeZone?: string,
    extraRecords?: readonly TurnRecord[],
  ): Promise<{
    wallClockMs: number;
    activeTurnMs: number;
    activeTurnCount: number;
    byWorkspace: Record<string, number>;
    byProjectRoot: Record<string, number>;
  }> {
    const localRecords = await this.loadRecords({ preset: "today" }, nowMs, timeZone);
    const records = extraRecords?.length ? mergeRemoteTurnRecords(localRecords, extraRecords) : localRecords;
    const { matched } = filterTurnRecords(records, { preset: "today" }, nowMs, timeZone, defaultIncludeBackground);
    const rep = aggregateTimeReport(matched, { preset: "today" }, { nowMs, timeZone, inFlightCount: this.inFlight.size, defaultIncludeBackground });

    const { byWorkspace, byProjectRoot } = summarizeTodayWorkspaces(matched);

    return {
      wallClockMs: rep.totals.wallClockMs,
      activeTurnMs: rep.totals.activeTurnMs,
      activeTurnCount: this.inFlight.size,
      byWorkspace,
      byProjectRoot,
    };
  }

  private async readCachedLedgerFile(fullPath: string): Promise<TurnRecord[]> {
    const info = await stat(fullPath).catch(() => null);
    if (!info) return [];
    const cached = this.ledgerFileCache.get(fullPath);
    if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size) return cached.records;

    const raw = await readFile(fullPath, "utf8").catch(() => "");
    const records: TurnRecord[] = [];
    for (const line of raw.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed = TurnRecordSchema.safeParse(JSON.parse(trimmed));
        if (parsed.success) records.push(parsed.data);
      } catch {
        // Skip malformed lines without breaking reports.
      }
    }
    this.ledgerFileCache.set(fullPath, { mtimeMs: info.mtimeMs, size: info.size, records });
    return records;
  }

  private async finishTurn(
    agentId: string,
    outcome: TurnOutcome,
    nowMs: number,
    errorMessage?: string | null,
  ): Promise<TurnRecord | null> {
    const live = this.inFlight.get(agentId);
    if (!live) return null;
    this.inFlight.delete(agentId);
    const endedAtMs = Math.max(live.startedAtMs, nowMs);
    const durationMs = endedAtMs - live.startedAtMs;
    const cleanError = errorMessage?.trim().slice(0, 400) || null;
    const record: TurnRecord = {
      id: live.id,
      projectId: live.projectId,
      projectName: live.projectName,
      projectRoot: live.projectRoot,
      ...(live.repoKey ? { repoKey: live.repoKey } : {}),
      workspaceId: live.workspaceId,
      agentId: live.agentId,
      provider: live.provider,
      family: live.family,
      model: live.model,
      accountId: live.accountId,
      accountLabel: live.accountLabel,
      startedAtMs: live.startedAtMs,
      endedAtMs,
      durationMs,
      outcome,
      background: live.background,
      ...(cleanError ? { errorMessage: cleanError } : {}),
    };
    await this.appendRecord(record);
    await this.persistInFlight().catch(() => undefined);
    return record;
  }

  private async appendRecord(record: TurnRecord): Promise<void> {
    const file = join(this.ledgerDir(), `${ledgerMonthKey(record.startedAtMs)}.jsonl`);
    await this.ledgerMutex.run(() => appendJsonLine(file, record, 0o600));
    this.ledgerFileCache.delete(file);
  }

  private async persistInFlight(): Promise<void> {
    await writeJsonAtomic(this.inflightPath(), [...this.inFlight.values()], 0o600);
  }

  private async recoverCrashedTurns(nowMs: number): Promise<void> {
    const saved = await readJson(this.inflightPath()).catch(() => undefined);
    if (!Array.isArray(saved) || saved.length === 0) return;
    for (const entry of saved) {
      const parsed = InFlightTurnSchema.safeParse(entry);
      if (!parsed.success) continue;
      const stale = parsed.data;
      const cappedEnd = Math.min(Math.max(stale.lastSeenAtMs, stale.startedAtMs), stale.startedAtMs + MAX_RECOVERED_TURN_MS, nowMs);
      if (cappedEnd <= stale.startedAtMs) continue;
      await this.appendRecord({
        id: stale.id,
        projectId: stale.projectId,
        projectName: stale.projectName,
        projectRoot: stale.projectRoot,
        ...(stale.repoKey ? { repoKey: stale.repoKey } : {}),
        workspaceId: stale.workspaceId,
        agentId: stale.agentId,
        provider: stale.provider,
        family: stale.family,
        model: stale.model,
        accountId: stale.accountId,
        accountLabel: stale.accountLabel,
        startedAtMs: stale.startedAtMs,
        endedAtMs: cappedEnd,
        durationMs: cappedEnd - stale.startedAtMs,
        outcome: "interrupted",
        background: stale.background,
      }).catch(() => undefined);
    }
    await writeJsonAtomic(this.inflightPath(), [], 0o600).catch(() => undefined);
  }
}
