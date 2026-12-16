import { appendFile, mkdir, readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { Family, ProjectGroup } from "../../../shared/model";
import { estimateTokenCostUsd, roundUsd } from "../../../shared/pricing";
import {
  TurnRecordSchema,
  type AccountTimeSlice,
  type DayTimeSlice,
  type EditorActivityRecord,
  type GroupTimeBreakdown,
  type LanguageCodingSlice,
  type ModelTimeSlice,
  type ProjectTimeBreakdown,
  type TimeFilter,
  type TimeReport,
  type TurnRecord,
} from "../../../shared/time-model";
import { ledgerDir, normalizePath } from "./paths";

/** Merges overlapping [startMs, endMs] intervals and returns total deduplicated milliseconds. */
export function mergeIntervalsMs(intervals: ReadonlyArray<readonly [number, number]>): number {
  const valid = intervals.filter(([s, e]) => Number.isFinite(s) && Number.isFinite(e) && e > s);
  if (valid.length === 0) return 0;
  const sorted = [...valid].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let total = 0;
  let [curStart, curEnd] = sorted[0]!;
  for (let i = 1; i < sorted.length; i += 1) {
    const [s, e] = sorted[i]!;
    if (s <= curEnd) {
      if (e > curEnd) curEnd = e;
    } else {
      total += curEnd - curStart;
      curStart = s;
      curEnd = e;
    }
  }
  total += curEnd - curStart;
  return total;
}

export function localDateKey(ms: number, timeZone: string): string {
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

export function localMonthKey(ms: number, timeZone: string): string {
  return localDateKey(ms, timeZone).slice(0, 7);
}

/** Splits an interval across local calendar days for accurate daily rollups. */
export function splitIntervalByLocalDay(
  startMs: number,
  endMs: number,
  timeZone: string,
): Array<{ date: string; startMs: number; endMs: number }> {
  if (endMs <= startMs) return [];
  const slices: Array<{ date: string; startMs: number; endMs: number }> = [];
  let cursor = startMs;
  let guard = 0;
  while (cursor < endMs && guard < 64) {
    guard += 1;
    const day = localDateKey(cursor, timeZone);
    if (localDateKey(endMs - 1, timeZone) === day) {
      slices.push({ date: day, startMs: cursor, endMs });
      break;
    }
    let lo = cursor;
    let hi = Math.min(endMs, cursor + 36 * 3_600_000);
    while (localDateKey(hi - 1, timeZone) === day && hi < endMs) {
      lo = hi;
      hi = Math.min(endMs, hi + 12 * 3_600_000);
    }
    while (lo + 1 < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (localDateKey(mid, timeZone) === day) lo = mid;
      else hi = mid;
    }
    const boundary = Math.min(endMs, lo + 1);
    slices.push({ date: day, startMs: cursor, endMs: boundary });
    cursor = boundary;
  }
  return slices;
}

export function matchProjectGroup(projectRoot: string, groups: readonly ProjectGroup[]): ProjectGroup | null {
  if (/^(repo|project|local|priv):/.test(projectRoot)) return null;
  const key = (value: string) => {
    const clean = normalizePath(value);
    return process.platform === "darwin" || process.platform === "win32" ? clean.toLowerCase() : clean;
  };
  const rootKey = key(projectRoot);
  for (const g of groups) {
    for (const raw of g.projectPaths) {
      if (key(raw) === rootKey) {
        return g;
      }
    }
  }
  return null;
}

function resolveDateRange(
  filter: TimeFilter,
  nowMs: number,
  timeZone: string,
): { fromDate: string | null; toDate: string | null; periodDays: number } {
  const today = localDateKey(nowMs, timeZone);
  switch (filter.preset) {
    case "today":
      return { fromDate: today, toDate: today, periodDays: 1 };
    case "7d":
      return { fromDate: localDateKey(nowMs - 6 * 86_400_000, timeZone), toDate: today, periodDays: 7 };
    case "30d":
      return { fromDate: localDateKey(nowMs - 29 * 86_400_000, timeZone), toDate: today, periodDays: 30 };
    case "month": {
      const fromDate = `${today.slice(0, 7)}-01`;
      const dayOfMonth = Math.max(1, Number(today.slice(8, 10)) || 1);
      return { fromDate, toDate: today, periodDays: dayOfMonth };
    }
    case "custom": {
      const fromDate = filter.from ?? null;
      const toDate = filter.to ?? null;
      let periodDays = 1;
      if (fromDate && toDate) {
        const diff = Math.round((Date.parse(`${toDate}T00:00:00Z`) - Date.parse(`${fromDate}T00:00:00Z`)) / 86_400_000) + 1;
        if (Number.isFinite(diff) && diff > 0) periodDays = diff;
      }
      return { fromDate, toDate, periodDays };
    }
    case "all":
    default:
      return { fromDate: null, toDate: null, periodDays: 30 };
  }
}

export function filterTurnRecords(
  records: readonly TurnRecord[],
  filter: TimeFilter,
  nowMs: number,
  timeZone: string,
  groupsConfig: readonly ProjectGroup[] = [],
): { range: { fromDate: string | null; toDate: string | null; periodDays: number }; matched: TurnRecord[] } {
  const range = resolveDateRange(filter, nowMs, timeZone);
  const matched = records.filter((rec) => {
    if (filter.family && rec.family !== filter.family) return false;
    if (filter.projectId && rec.projectId !== filter.projectId) return false;
    if (filter.accountId && rec.accountId !== filter.accountId) return false;
    if (filter.groupId) {
      const g = matchProjectGroup(rec.projectRoot, groupsConfig);
      if (g?.id !== filter.groupId) return false;
    }
    if (range.fromDate || range.toDate) {
      const startDay = localDateKey(rec.startedAtMs, timeZone);
      const endDay = localDateKey(Math.max(rec.startedAtMs, rec.endedAtMs - 1), timeZone);
      if (range.fromDate && endDay < range.fromDate) return false;
      if (range.toDate && startDay > range.toDate) return false;
    }
    return true;
  });
  return { range, matched };
}

export function aggregateTimeReport(
  records: readonly TurnRecord[],
  filter: TimeFilter,
  options: {
    nowMs?: number;
    timeZone?: string;
    inFlightCount?: number;
    projectGroups?: readonly ProjectGroup[];
    editorRecords?: readonly EditorActivityRecord[];
  } = {},
): TimeReport {
  const nowMs = options.nowMs ?? Date.now();
  const timeZone = options.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? "UTC";
  const groupsConfig = options.projectGroups ?? [];
  const { range, matched } = filterTurnRecords(records, filter, nowMs, timeZone, groupsConfig);

  const matchedEditor: EditorActivityRecord[] =
    !filter.family && !filter.accountId
      ? (options.editorRecords ?? []).filter((ed) => {
          if (filter.projectId && ed.projectId !== filter.projectId) return false;
          if (filter.groupId) {
            const g = matchProjectGroup(ed.projectRoot, groupsConfig);
            if (g?.id !== filter.groupId) return false;
          }
          if (range.fromDate || range.toDate) {
            const startDay = localDateKey(ed.startedAtMs, timeZone);
            const endDay = localDateKey(Math.max(ed.startedAtMs, ed.endedAtMs - 1), timeZone);
            if (range.fromDate && endDay < range.fromDate) return false;
            if (range.toDate && startDay > range.toDate) return false;
          }
          return true;
        })
      : [];

  let periodDays = range.periodDays;
  if (filter.preset === "all" && (matched.length > 0 || matchedEditor.length > 0)) {
    const starts = [...matched.map((r) => r.startedAtMs), ...matchedEditor.map((e) => e.startedAtMs)];
    const ends = [...matched.map((r) => r.endedAtMs), ...matchedEditor.map((e) => e.endedAtMs)];
    periodDays = Math.max(1, Math.ceil((Math.max(...ends) - Math.min(...starts)) / 86_400_000));
  }

  const allIntervals: Array<[number, number]> = [];
  let totalActiveMs = 0;
  let totalWastedMs = 0;
  let totalFailed = 0;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalCacheReadTokens = 0;
  let totalCacheWriteTokens = 0;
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
    turnCount: number;
    failedTurnCount: number;
    lastActiveMs: number;
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
    totalTokens: number;
    estimatedCostUsd: number;
    cacheSavingsUsd: number;
    accounts: Map<string, { accountId: string | null; accountLabel: string; family: Family; activeTurnMs: number; intervals: Array<[number, number]>; turnCount: number; totalTokens: number; estimatedCostUsd: number }>;
    models: Map<string, ModelAcc>;
    days: Map<string, { activeTurnMs: number; intervals: Array<[number, number]>; codingIntervals: Array<[number, number]>; turnIds: Set<string>; totalTokens: number; estimatedCostUsd: number }>;
  }

  interface GroupAcc {
    groupId: string;
    groupName: string;
    projectNames: Set<string>;
    activeTurnMs: number;
    wastedTurnMs: number;
    intervals: Array<[number, number]>;
    turnCount: number;
    failedTurnCount: number;
    totalTokens: number;
    estimatedCostUsd: number;
  }

  const projectsMap = new Map<string, ProjectAcc>();
  const groupsMap = new Map<string, GroupAcc>();
  const globalDays = new Map<string, { activeTurnMs: number; intervals: Array<[number, number]>; codingIntervals: Array<[number, number]>; turnIds: Set<string>; totalTokens: number; estimatedCostUsd: number }>();
  const familiesMap = new Map<Family, { activeTurnMs: number; intervals: Array<[number, number]>; turnCount: number; totalTokens: number; estimatedCostUsd: number }>();
  const globalModels = new Map<string, ModelAcc>();
  const allCodingIntervals: Array<[number, number]> = [];
  const languageMap = new Map<string, { intervals: Array<[number, number]>; eventCount: number }>();
  let totalCodingEventCount = 0;

  for (const rec of matched) {
    const recIn = rec.inputTokens ?? 0;
    const recOut = rec.outputTokens ?? 0;
    const recCacheRead = rec.cacheReadTokens ?? 0;
    const recCacheWrite = rec.cacheWriteTokens ?? ((rec.cacheWrite5mTokens ?? 0) + (rec.cacheWrite1hTokens ?? 0));
    const recTot = rec.totalTokens ?? (recIn + recOut + recCacheRead + recCacheWrite);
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
        turnCount: 0,
        failedTurnCount: 0,
        lastActiveMs: 0,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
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
        totalTokens: 0,
        estimatedCostUsd: 0,
      };
      proj.accounts.set(accKey, acc);
    }
    acc.activeTurnMs += rec.durationMs;
    acc.intervals.push([rec.startedAtMs, rec.endedAtMs]);
    acc.turnCount += 1;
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
          turnCount: 0,
          failedTurnCount: 0,
          totalTokens: 0,
          estimatedCostUsd: 0,
        };
        groupsMap.set(gId, gAcc);
      }
      gAcc.projectNames.add(rec.projectName);
      gAcc.activeTurnMs += rec.durationMs;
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
      fam = { activeTurnMs: 0, intervals: [], turnCount: 0, totalTokens: 0, estimatedCostUsd: 0 };
      familiesMap.set(rec.family, fam);
    }
    fam.activeTurnMs += rec.durationMs;
    fam.intervals.push([rec.startedAtMs, rec.endedAtMs]);
    fam.turnCount += 1;
    fam.totalTokens += recTot;
    fam.estimatedCostUsd += recCost;

    const slices = splitIntervalByLocalDay(rec.startedAtMs, rec.endedAtMs, timeZone);
    const totalSliceSpan = Math.max(1, rec.endedAtMs - rec.startedAtMs);
    for (const slice of slices) {
      const sliceDuration = slice.endMs - slice.startMs;
      const weight = sliceDuration / totalSliceSpan;

      let pDay = proj.days.get(slice.date);
      if (!pDay) {
        pDay = { activeTurnMs: 0, intervals: [], codingIntervals: [], turnIds: new Set(), totalTokens: 0, estimatedCostUsd: 0 };
        proj.days.set(slice.date, pDay);
      }
      pDay.activeTurnMs += sliceDuration;
      pDay.intervals.push([slice.startMs, slice.endMs]);
      pDay.turnIds.add(rec.id);
      pDay.totalTokens += Math.round(recTot * weight);
      pDay.estimatedCostUsd += recCost * weight;

      let gDay = globalDays.get(slice.date);
      if (!gDay) {
        gDay = { activeTurnMs: 0, intervals: [], codingIntervals: [], turnIds: new Set(), totalTokens: 0, estimatedCostUsd: 0 };
        globalDays.set(slice.date, gDay);
      }
      gDay.activeTurnMs += sliceDuration;
      gDay.intervals.push([slice.startMs, slice.endMs]);
      gDay.turnIds.add(rec.id);
      gDay.totalTokens += Math.round(recTot * weight);
      gDay.estimatedCostUsd += recCost * weight;
    }
  }

  for (const ed of matchedEditor) {
    if (ed.endedAtMs <= ed.startedAtMs) continue;
    allCodingIntervals.push([ed.startedAtMs, ed.endedAtMs]);
    totalCodingEventCount += ed.eventCount;

    const langKey = ed.language?.trim().toLowerCase() || "plaintext";
    let lang = languageMap.get(langKey);
    if (!lang) {
      lang = { intervals: [], eventCount: 0 };
      languageMap.set(langKey, lang);
    }
    lang.intervals.push([ed.startedAtMs, ed.endedAtMs]);
    lang.eventCount += ed.eventCount;

    const matchedGroup = matchProjectGroup(ed.projectRoot, groupsConfig);
    let proj = projectsMap.get(ed.projectId);
    if (!proj) {
      proj = {
        projectId: ed.projectId,
        projectName: ed.projectName,
        projectRoot: ed.projectRoot,
        groupId: matchedGroup?.id ?? null,
        groupName: matchedGroup?.name ?? null,
        activeTurnMs: 0,
        wastedTurnMs: 0,
        intervals: [],
        codingIntervals: [],
        turnCount: 0,
        failedTurnCount: 0,
        lastActiveMs: 0,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        totalTokens: 0,
        estimatedCostUsd: 0,
        cacheSavingsUsd: 0,
        accounts: new Map(),
        models: new Map(),
        days: new Map(),
      };
      projectsMap.set(ed.projectId, proj);
    }
    proj.codingIntervals.push([ed.startedAtMs, ed.endedAtMs]);
    if (ed.endedAtMs > proj.lastActiveMs) proj.lastActiveMs = ed.endedAtMs;

    for (const slice of splitIntervalByLocalDay(ed.startedAtMs, ed.endedAtMs, timeZone)) {
      if (range.fromDate && slice.date < range.fromDate) continue;
      if (range.toDate && slice.date > range.toDate) continue;

      let pDay = proj.days.get(slice.date);
      if (!pDay) {
        pDay = { activeTurnMs: 0, intervals: [], codingIntervals: [], turnIds: new Set(), totalTokens: 0, estimatedCostUsd: 0 };
        proj.days.set(slice.date, pDay);
      }
      pDay.codingIntervals.push([slice.startMs, slice.endMs]);

      let gDay = globalDays.get(slice.date);
      if (!gDay) {
        gDay = { activeTurnMs: 0, intervals: [], codingIntervals: [], turnIds: new Set(), totalTokens: 0, estimatedCostUsd: 0 };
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
          totalTokens: acc.totalTokens,
          estimatedCostUsd: roundUsd(acc.estimatedCostUsd),
        }))
        .sort((a, b) => b.activeTurnMs - a.activeTurnMs);

      const byDay: DayTimeSlice[] = [...proj.days.entries()]
        .map(([date, d]) => ({
          date,
          activeTurnMs: d.activeTurnMs,
          wallClockMs: mergeIntervalsMs(d.intervals),
          turnCount: d.turnIds.size,
          codingMs: mergeIntervalsMs(d.codingIntervals),
          totalWorkMs: mergeIntervalsMs([...d.intervals, ...d.codingIntervals]),
          totalTokens: d.totalTokens,
          estimatedCostUsd: roundUsd(d.estimatedCostUsd),
        }))
        .sort((a, b) => a.date.localeCompare(b.date));

      const projWallMs = mergeIntervalsMs(proj.intervals);
      const projCodingMs = mergeIntervalsMs(proj.codingIntervals);
      const projTotalWorkMs = mergeIntervalsMs([...proj.intervals, ...proj.codingIntervals]);

      return {
        projectId: proj.projectId,
        projectName: proj.projectName,
        projectRoot: proj.projectRoot,
        groupId: proj.groupId,
        groupName: proj.groupName,
        activeTurnMs: proj.activeTurnMs,
        wallClockMs: projWallMs,
        codingMs: projCodingMs,
        totalWorkMs: projTotalWorkMs,
        wastedTurnMs: proj.wastedTurnMs,
        turnCount: proj.turnCount,
        failedTurnCount: proj.failedTurnCount,
        avgTurnMs: proj.turnCount > 0 ? Math.round(proj.activeTurnMs / proj.turnCount) : 0,
        lastActiveAt: proj.lastActiveMs > 0 ? new Date(proj.lastActiveMs).toISOString() : null,
        inputTokens: proj.inputTokens,
        outputTokens: proj.outputTokens,
        cacheReadTokens: proj.cacheReadTokens,
        cacheWriteTokens: proj.cacheWriteTokens,
        totalTokens: proj.totalTokens,
        estimatedCostUsd: roundUsd(proj.estimatedCostUsd),
        cacheSavingsUsd: roundUsd(proj.cacheSavingsUsd),
        byAccount,
        byModel: toModelSlices(proj.models),
        byDay,
      };
    })
    .sort((a, b) => b.totalWorkMs - a.totalWorkMs || b.wallClockMs - a.wallClockMs || b.activeTurnMs - a.activeTurnMs);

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
      totalTokens: g.totalTokens,
      estimatedCostUsd: roundUsd(g.estimatedCostUsd),
    }))
    .sort((a, b) => b.wallClockMs - a.wallClockMs || b.activeTurnMs - a.activeTurnMs);

  const byDay: DayTimeSlice[] = [...globalDays.entries()]
    .map(([date, d]) => ({
      date,
      activeTurnMs: d.activeTurnMs,
      wallClockMs: mergeIntervalsMs(d.intervals),
      turnCount: d.turnIds.size,
      codingMs: mergeIntervalsMs(d.codingIntervals),
      totalWorkMs: mergeIntervalsMs([...d.intervals, ...d.codingIntervals]),
      totalTokens: d.totalTokens,
      estimatedCostUsd: roundUsd(d.estimatedCostUsd),
    }))
    .sort((a, b) => a.date.localeCompare(b.date));

  const byFamily = [...familiesMap.entries()]
    .map(([family, f]) => ({
      family,
      activeTurnMs: f.activeTurnMs,
      wallClockMs: mergeIntervalsMs(f.intervals),
      turnCount: f.turnCount,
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
    .sort((a, b) => b.codingMs - a.codingMs);

  const globalWallMs = mergeIntervalsMs(allIntervals);
  const globalCodingMs = mergeIntervalsMs(allCodingIntervals);
  const globalTotalWorkMs = mergeIntervalsMs([...allIntervals, ...allCodingIntervals]);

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
      wallClockMs: globalWallMs,
      codingMs: globalCodingMs,
      totalWorkMs: globalTotalWorkMs,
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
      totalTokens: totalTokensSum,
      estimatedCostUsd: roundUsd(totalEstimatedCostUsd),
      cacheSavingsUsd: roundUsd(totalCacheSavingsUsd),
    },
    groups,
    projects,
    byDay,
    byFamily,
    byModel: toModelSlices(globalModels),
    byLanguage,
  };
}

/** Local monthly JSONL ledger for terminal-captured turns (agy, grok, etc.). */
export class LocalTurnLedger {
  private readonly dirFn: () => string;
  private readonly cache = new Map<string, { mtimeMs: number; size: number; records: TurnRecord[] }>();
  public lastFileCount = 0;

  constructor(dirFn: () => string = ledgerDir) {
    this.dirFn = dirFn;
  }

  async append(record: TurnRecord): Promise<void> {
    const dir = this.dirFn();
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone ?? "UTC";
    const file = join(dir, `${localMonthKey(record.endedAtMs, tz)}.jsonl`);
    await appendFile(file, `${JSON.stringify(record)}\n`, { encoding: "utf8", mode: 0o600 });
    this.cache.delete(file);
  }

  async loadAll(): Promise<TurnRecord[]> {
    const dir = this.dirFn();
    let names: string[];
    try {
      names = (await readdir(dir)).filter((n) => n.endsWith(".jsonl")).sort();
    } catch {
      this.lastFileCount = 0;
      return [];
    }
    this.lastFileCount = names.length;
    const out: TurnRecord[] = [];
    for (const name of names) {
      const file = join(dir, name);
      let info;
      try {
        info = await stat(file);
      } catch {
        continue;
      }
      const cached = this.cache.get(file);
      if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size) {
        out.push(...cached.records);
        continue;
      }
      const raw = await readFile(file, "utf8").catch(() => "");
      const parsed: TurnRecord[] = [];
      for (const line of raw.split("\n")) {
        if (!line.trim()) continue;
        try {
          const res = TurnRecordSchema.safeParse(JSON.parse(line));
          if (res.success) parsed.push(res.data);
        } catch {
          // Ignore malformed lines
        }
      }
      this.cache.set(file, { mtimeMs: info.mtimeMs, size: info.size, records: parsed });
      out.push(...parsed);
    }
    return out;
  }
}
