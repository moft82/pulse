// Pure browser-local telemetry engine for Pulse AI Web Analyzer.
// Mirrors shared/format.ts, shared/digest.ts, vscode/src/core/session-scanner.ts,
// vscode/src/core/time-engine.ts, and vscode/src/core/time-export.ts with zero Node/DOM deps.

export const FAMILIES = ["claude", "codex", "agy", "grok"];

export const FAMILY_LABEL = {
  claude: "Claude",
  codex: "ChatGPT",
  agy: "Antigravity",
  grok: "Grok",
};

const MIN_TURN_MS = 500;
const MAX_TURN_MS = 2 * 60 * 60_000;
const DAY_MS = 86_400_000;
const UTF8_BOM = "\uFEFF";

/** Deterministic 16-hex digest (FNV-1a double-seed) with zero async/crypto deps. */
export function stableId(seed) {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  const str = String(seed ?? "");
  for (let i = 0; i < str.length; i += 1) {
    const c = str.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return (h1 >>> 0).toString(16).padStart(8, "0") + (h2 >>> 0).toString(16).padStart(8, "0");
}

/** Human-friendly duration: "0m", "45s", "12m", "2h 15m", "14h". */
export function formatDurationMs(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return "0m";
  const totalSeconds = Math.round(ms / 1_000);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const totalMinutes = Math.floor(totalSeconds / 60);
  if (totalMinutes < 60) return `${totalMinutes}m`;
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes === 0 ? `${hours}h` : `${hours}h ${String(minutes).padStart(2, "0")}m`;
}

/** Exact HH:MM:SS representation for CSV exports and detailed inspection. */
export function formatHms(ms) {
  const totalSeconds = Math.max(0, Math.round((Number.isFinite(ms) ? ms : 0) / 1_000));
  const hours = Math.floor(totalSeconds / 3_600);
  const minutes = Math.floor((totalSeconds % 3_600) / 60);
  const seconds = totalSeconds % 60;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

export function escapeCsvCell(value) {
  const text = value === null || value === undefined ? "" : String(value);
  if (/[",\n\r]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

function csvRow(cells) {
  return cells.map(escapeCsvCell).join(",");
}

function mdCell(value) {
  return String(value ?? "").replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

function pathBasename(pathStr) {
  const parts = String(pathStr ?? "").split("/").filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : pathStr;
}

/**
 * Normalizes a workspace path into a unified project root (merging common Git worktree
 * directories) or decodes Claude Code encoded project slugs when cwd is missing.
 */
export function normalizeBrowserProject(rawCwd, fallbackPath = "") {
  let root = typeof rawCwd === "string" ? rawCwd.trim() : "";
  if (root) {
    root = root.replace(/\\/g, "/").replace(/\/+$/, "");
    // Merge common Git worktree layouts (.worktrees/x, worktrees/x, .claude/worktrees/x)
    const stripped = root.replace(/\/(?:\.claude\/worktrees|\.worktrees|worktrees)\/[^/]+$/, "");
    if (stripped) root = stripped;
    if (!root) root = "/";
    const name = root === "/" ? "root" : pathBasename(root);
    return {
      projectId: `proj-${stableId(root.toLowerCase())}`,
      projectName: name,
      projectRoot: root,
    };
  }

  const fb = String(fallbackPath ?? "").replace(/\\/g, "/");
  const slugMatch = fb.match(/(?:^|\/)(-[^/]+)\/[^/]+\.jsonl$/i);
  if (slugMatch) {
    const slug = slugMatch[1];
    // Trim common user home prefixes like -Users-name-Desktop-project-
    const trimmed = slug.replace(/^-(?:Users|home)-[^-]+-(?:Desktop|Documents|Projects|projects|workspace|work|code|src|dev|repos)-/i, "");
    const name = trimmed && trimmed !== slug ? trimmed : slug.replace(/^-+/, "");
    const syntheticRoot = `/claude-slug/${slug}`;
    return {
      projectId: `proj-${stableId(syntheticRoot.toLowerCase())}`,
      projectName: name || "unknown-project",
      projectRoot: syntheticRoot,
    };
  }

  const fallbackName = pathBasename(fb.replace(/\/[^/]+$/, "")) || "workspace";
  const syntheticRoot = `/workspace/${fallbackName}`;
  return {
    projectId: `proj-${stableId(syntheticRoot.toLowerCase())}`,
    projectName: fallbackName,
    projectRoot: syntheticRoot,
  };
}

function parseIsoMs(value) {
  if (typeof value !== "string" || !value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/** Inspects the leading lines of a JSONL file to identify Claude Code, Codex CLI, or Pulse Ledger. */
export function detectJsonlFormat(raw) {
  if (typeof raw !== "string" || !raw.trim()) return "unknown";
  const lines = raw.split("\n");
  let checked = 0;
  for (const line of lines) {
    if (!line.trim()) continue;
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      continue;
    }
    if (!obj || typeof obj !== "object") continue;
    checked += 1;

    if (
      typeof obj.startedAtMs === "number" &&
      typeof obj.endedAtMs === "number" &&
      typeof obj.durationMs === "number" &&
      typeof obj.family === "string" &&
      typeof obj.projectName === "string"
    ) {
      return "pulse-ledger";
    }
    if (
      obj.type === "session_meta" ||
      obj.type === "turn_context" ||
      obj.type === "event_msg" ||
      obj.type === "response_item"
    ) {
      return "codex";
    }
    if (
      (obj.type === "user" || obj.type === "assistant" || obj.type === "system" || obj.type === "mode") &&
      ("message" in obj || "sessionId" in obj || "cwd" in obj)
    ) {
      return "claude";
    }
    if (checked >= 25) break;
  }
  return "unknown";
}

/** Parses a Claude Code JSONL session transcript into TurnRecords. */
export function parseClaudeSessionJsonl(raw, meta = {}) {
  const fileKey = meta.fileKey ?? "claude-session.jsonl";
  const fallbackPath = meta.fallbackPath ?? "";
  const accountId = meta.accountId ?? null;
  const accountLabel = meta.accountLabel ?? null;

  const lines = String(raw ?? "").split("\n");
  const out = [];
  let skippedLines = 0;

  let sessionCwd = null;
  let sessionId = fileKey;
  let turnStartMs = null;
  let lastAssistantMs = null;
  let turnModel = null;
  let turnFailed = false;

  const flush = () => {
    if (turnStartMs === null || lastAssistantMs === null) {
      turnStartMs = null;
      lastAssistantMs = null;
      turnModel = null;
      turnFailed = false;
      return;
    }
    const durationMs = lastAssistantMs - turnStartMs;
    if (durationMs >= MIN_TURN_MS && durationMs <= MAX_TURN_MS) {
      const proj = normalizeBrowserProject(sessionCwd, fallbackPath);
      out.push({
        id: `claude-${stableId(`${fileKey}:${turnStartMs}`)}`,
        projectId: proj.projectId,
        projectName: proj.projectName,
        projectRoot: proj.projectRoot,
        workspaceId: null,
        agentId: `claude:${sessionId}`,
        provider: "claude",
        family: "claude",
        model: turnModel,
        accountId,
        accountLabel,
        startedAtMs: turnStartMs,
        endedAtMs: lastAssistantMs,
        durationMs,
        outcome: turnFailed ? "failed" : "completed",
        background: false,
      });
    }
    turnStartMs = null;
    lastAssistantMs = null;
    turnModel = null;
    turnFailed = false;
  };

  for (const line of lines) {
    if (!line.trim()) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      skippedLines += 1;
      continue;
    }
    if (!entry || typeof entry !== "object") continue;

    if (typeof entry.cwd === "string" && entry.cwd.trim()) sessionCwd = entry.cwd.trim();
    if (typeof entry.sessionId === "string" && entry.sessionId.trim()) sessionId = entry.sessionId.trim();

    const ts = parseIsoMs(entry.timestamp);
    if (ts === null) continue;

    const type = entry.type;
    const msg = entry.message && typeof entry.message === "object" ? entry.message : null;

    if (type === "user") {
      const content = msg?.content;
      const isToolResult =
        Array.isArray(content) &&
        content.some((block) => block && typeof block === "object" && block.type === "tool_result");
      if (!isToolResult) {
        flush();
        turnStartMs = ts;
      }
    } else if (type === "assistant") {
      if (turnStartMs !== null && ts >= turnStartMs) {
        lastAssistantMs = ts;
        if (typeof msg?.model === "string" && msg.model.trim()) turnModel = msg.model.trim();
        if (entry.isApiErrorMessage === true) turnFailed = true;
      }
    }
  }
  flush();
  return out;
}

/** Parses a Codex CLI / Codex VS Code rollout JSONL transcript into TurnRecords. */
export function parseCodexSessionJsonl(raw, meta = {}) {
  const fileKey = meta.fileKey ?? "codex-rollout.jsonl";
  const fallbackPath = meta.fallbackPath ?? "";
  const accountId = meta.accountId ?? null;
  const accountLabel = meta.accountLabel ?? null;

  const lines = String(raw ?? "").split("\n");
  const out = [];

  let sessionCwd = null;
  let sessionId = fileKey;
  let currentModel = null;
  let turnStartMs = null;
  let lastActivityMs = null;
  let turnFailed = false;

  const flush = (endMs) => {
    const ended = endMs ?? lastActivityMs;
    if (turnStartMs === null || ended === null) {
      turnStartMs = null;
      lastActivityMs = null;
      turnFailed = false;
      return;
    }
    const durationMs = ended - turnStartMs;
    if (durationMs >= MIN_TURN_MS && durationMs <= MAX_TURN_MS) {
      const proj = normalizeBrowserProject(sessionCwd, fallbackPath);
      out.push({
        id: `codex-${stableId(`${fileKey}:${turnStartMs}`)}`,
        projectId: proj.projectId,
        projectName: proj.projectName,
        projectRoot: proj.projectRoot,
        workspaceId: null,
        agentId: `codex:${sessionId}`,
        provider: "codex",
        family: "codex",
        model: currentModel,
        accountId,
        accountLabel,
        startedAtMs: turnStartMs,
        endedAtMs: ended,
        durationMs,
        outcome: turnFailed ? "failed" : "completed",
        background: false,
      });
    }
    turnStartMs = null;
    lastActivityMs = null;
    turnFailed = false;
  };

  for (const line of lines) {
    if (!line.trim()) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (!entry || typeof entry !== "object") continue;

    const payload = entry.payload && typeof entry.payload === "object" ? entry.payload : null;
    const ts = parseIsoMs(entry.timestamp);

    if (entry.type === "session_meta" && payload) {
      if (typeof payload.cwd === "string" && payload.cwd.trim()) sessionCwd = payload.cwd.trim();
      if (typeof payload.id === "string" && payload.id.trim()) sessionId = payload.id.trim();
      continue;
    }
    if (entry.type === "turn_context" && payload) {
      if (typeof payload.cwd === "string" && payload.cwd.trim()) sessionCwd = payload.cwd.trim();
      if (typeof payload.model === "string" && payload.model.trim()) currentModel = payload.model.trim();
      continue;
    }
    if (ts === null) continue;

    if (entry.type === "event_msg" && payload) {
      const pType = payload.type;
      if (pType === "task_started") {
        flush();
        turnStartMs = ts;
        lastActivityMs = ts;
      } else if (pType === "task_complete") {
        flush(ts);
      } else if (pType === "turn_aborted" || pType === "error") {
        turnFailed = true;
        flush(ts);
      } else if (turnStartMs !== null) {
        lastActivityMs = ts;
      }
    } else if (entry.type === "response_item" && turnStartMs !== null) {
      lastActivityMs = ts;
    }
  }
  flush();
  return out;
}

/** Parses Pulse AI monthly time-ledger JSONL records exported or stored in ~/.pulse-vscode/time-ledger. */
export function parsePulseLedgerJsonl(raw) {
  const lines = String(raw ?? "").split("\n");
  const out = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    if (!rec || typeof rec !== "object") continue;
    if (
      typeof rec.startedAtMs !== "number" ||
      typeof rec.endedAtMs !== "number" ||
      typeof rec.durationMs !== "number" ||
      !FAMILIES.includes(rec.family)
    ) {
      continue;
    }
    const proj = normalizeBrowserProject(rec.projectRoot || rec.projectName || "workspace");
    const outcome =
      rec.outcome === "failed" || rec.outcome === "canceled" || rec.outcome === "interrupted"
        ? rec.outcome
        : "completed";
    out.push({
      id: typeof rec.id === "string" && rec.id ? rec.id : `pulse-${stableId(`${rec.family}:${rec.startedAtMs}:${rec.projectName}`)}`,
      projectId: typeof rec.projectId === "string" && rec.projectId ? rec.projectId : proj.projectId,
      projectName: typeof rec.projectName === "string" && rec.projectName ? rec.projectName : proj.projectName,
      projectRoot: typeof rec.projectRoot === "string" && rec.projectRoot ? rec.projectRoot : proj.projectRoot,
      workspaceId: typeof rec.workspaceId === "string" ? rec.workspaceId : null,
      agentId: typeof rec.agentId === "string" && rec.agentId ? rec.agentId : `pulse:${rec.family}`,
      provider: typeof rec.provider === "string" && rec.provider ? rec.provider : rec.family,
      family: rec.family,
      model: typeof rec.model === "string" && rec.model.trim() ? rec.model.trim() : null,
      accountId: typeof rec.accountId === "string" ? rec.accountId : null,
      accountLabel: typeof rec.accountLabel === "string" ? rec.accountLabel : null,
      startedAtMs: rec.startedAtMs,
      endedAtMs: rec.endedAtMs,
      durationMs: Math.max(0, rec.durationMs),
      outcome,
      background: Boolean(rec.background),
    });
  }
  return out;
}

/** Auto-detects JSONL log format and parses into TurnRecords. */
export function parseAnyJsonl(raw, meta = {}) {
  const format = detectJsonlFormat(raw);
  let skippedLines = 0;
  for (const line of String(raw ?? "").split("\n")) {
    if (!line.trim()) continue;
    try {
      JSON.parse(line);
    } catch {
      skippedLines += 1;
    }
  }
  if (format === "claude") {
    return { format, records: parseClaudeSessionJsonl(raw, meta), skippedLines };
  }
  if (format === "codex") {
    return { format, records: parseCodexSessionJsonl(raw, meta), skippedLines };
  }
  if (format === "pulse-ledger") {
    return { format, records: parsePulseLedgerJsonl(raw), skippedLines };
  }
  return { format: "unknown", records: [], skippedLines };
}

/** Merges overlapping [startMs, endMs] intervals and returns total deduplicated milliseconds. */
export function mergeIntervalsMs(intervals) {
  const valid = intervals.filter(([s, e]) => Number.isFinite(s) && Number.isFinite(e) && e > s);
  if (valid.length === 0) return 0;
  const sorted = [...valid].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let total = 0;
  let [curStart, curEnd] = sorted[0];
  for (let i = 1; i < sorted.length; i += 1) {
    const [s, e] = sorted[i];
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

export function localDateKey(ms, timeZone) {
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

/** Splits an interval across local calendar days for accurate daily rollups. */
export function splitIntervalByLocalDay(startMs, endMs, timeZone) {
  if (endMs <= startMs) return [];
  const slices = [];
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

function resolveDateRange(filter, nowMs, timeZone) {
  const today = localDateKey(nowMs, timeZone);
  switch (filter.preset) {
    case "today":
      return { fromDate: today, toDate: today, periodDays: 1 };
    case "7d":
      return { fromDate: localDateKey(nowMs - 6 * DAY_MS, timeZone), toDate: today, periodDays: 7 };
    case "30d":
      return { fromDate: localDateKey(nowMs - 29 * DAY_MS, timeZone), toDate: today, periodDays: 30 };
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
        const diff = Math.round((Date.parse(`${toDate}T00:00:00Z`) - Date.parse(`${fromDate}T00:00:00Z`)) / DAY_MS) + 1;
        if (Number.isFinite(diff) && diff > 0) periodDays = diff;
      }
      return { fromDate, toDate, periodDays };
    }
    case "all":
    default:
      return { fromDate: null, toDate: null, periodDays: 30 };
  }
}

export function filterTurnRecords(records, filter, nowMs, timeZone) {
  const range = resolveDateRange(filter, nowMs, timeZone);
  const matched = records.filter((rec) => {
    if (filter.family && rec.family !== filter.family) return false;
    if (filter.projectId && rec.projectId !== filter.projectId) return false;
    if (filter.accountId && rec.accountId !== filter.accountId) return false;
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

export function aggregateTimeReport(records, filter = { preset: "7d" }, options = {}) {
  const nowMs = options.nowMs ?? Date.now();
  const timeZone = options.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? "UTC";
  const { range, matched } = filterTurnRecords(records, filter, nowMs, timeZone);

  let periodDays = range.periodDays;
  if (filter.preset === "all" && matched.length > 0) {
    const minStart = Math.min(...matched.map((r) => r.startedAtMs));
    const maxEnd = Math.max(...matched.map((r) => r.endedAtMs));
    periodDays = Math.max(1, Math.ceil((maxEnd - minStart) / DAY_MS));
  }

  const allIntervals = [];
  let totalActiveMs = 0;
  let totalWastedMs = 0;
  let totalFailed = 0;

  const projectsMap = new Map();
  const globalDays = new Map();
  const familiesMap = new Map();
  const globalModels = new Map();

  for (const rec of matched) {
    totalActiveMs += rec.durationMs;
    if (rec.outcome === "failed") {
      totalFailed += 1;
      totalWastedMs += rec.durationMs;
    }
    allIntervals.push([rec.startedAtMs, rec.endedAtMs]);

    let proj = projectsMap.get(rec.projectId);
    if (!proj) {
      proj = {
        projectId: rec.projectId,
        projectName: rec.projectName,
        projectRoot: rec.projectRoot,
        groupId: null,
        groupName: null,
        activeTurnMs: 0,
        wastedTurnMs: 0,
        intervals: [],
        turnCount: 0,
        failedTurnCount: 0,
        lastActiveMs: 0,
        accounts: new Map(),
        models: new Map(),
        days: new Map(),
      };
      projectsMap.set(rec.projectId, proj);
    }
    proj.activeTurnMs += rec.durationMs;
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
      };
      proj.accounts.set(accKey, acc);
    }
    acc.activeTurnMs += rec.durationMs;
    acc.intervals.push([rec.startedAtMs, rec.endedAtMs]);
    acc.turnCount += 1;

    const modelName = rec.model?.trim() || "default";
    const modelKey = `${rec.family}:${modelName}`;
    for (const targetMap of [proj.models, globalModels]) {
      let m = targetMap.get(modelKey);
      if (!m) {
        m = { model: modelName, family: rec.family, activeTurnMs: 0, intervals: [], turnCount: 0, failedTurnCount: 0, wastedTurnMs: 0 };
        targetMap.set(modelKey, m);
      }
      m.activeTurnMs += rec.durationMs;
      m.intervals.push([rec.startedAtMs, rec.endedAtMs]);
      m.turnCount += 1;
      if (rec.outcome === "failed") {
        m.failedTurnCount += 1;
        m.wastedTurnMs += rec.durationMs;
      }
    }

    let fam = familiesMap.get(rec.family);
    if (!fam) {
      fam = { activeTurnMs: 0, intervals: [], turnCount: 0 };
      familiesMap.set(rec.family, fam);
    }
    fam.activeTurnMs += rec.durationMs;
    fam.intervals.push([rec.startedAtMs, rec.endedAtMs]);
    fam.turnCount += 1;

    const slices = splitIntervalByLocalDay(rec.startedAtMs, rec.endedAtMs, timeZone);
    for (const slice of slices) {
      const sliceDuration = slice.endMs - slice.startMs;

      let pDay = proj.days.get(slice.date);
      if (!pDay) {
        pDay = { activeTurnMs: 0, intervals: [], turnIds: new Set() };
        proj.days.set(slice.date, pDay);
      }
      pDay.activeTurnMs += sliceDuration;
      pDay.intervals.push([slice.startMs, slice.endMs]);
      pDay.turnIds.add(rec.id);

      let gDay = globalDays.get(slice.date);
      if (!gDay) {
        gDay = { activeTurnMs: 0, intervals: [], turnIds: new Set() };
        globalDays.set(slice.date, gDay);
      }
      gDay.activeTurnMs += sliceDuration;
      gDay.intervals.push([slice.startMs, slice.endMs]);
      gDay.turnIds.add(rec.id);
    }
  }

  const toModelSlices = (map) =>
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
      }))
      .sort((a, b) => b.activeTurnMs - a.activeTurnMs);

  const projects = [...projectsMap.values()]
    .map((proj) => ({
      projectId: proj.projectId,
      projectName: proj.projectName,
      projectRoot: proj.projectRoot,
      groupId: proj.groupId,
      groupName: proj.groupName,
      activeTurnMs: proj.activeTurnMs,
      wallClockMs: mergeIntervalsMs(proj.intervals),
      wastedTurnMs: proj.wastedTurnMs,
      turnCount: proj.turnCount,
      failedTurnCount: proj.failedTurnCount,
      avgTurnMs: proj.turnCount > 0 ? Math.round(proj.activeTurnMs / proj.turnCount) : 0,
      lastActiveAt: proj.lastActiveMs > 0 ? new Date(proj.lastActiveMs).toISOString() : null,
      byAccount: [...proj.accounts.values()]
        .map((acc) => ({
          accountId: acc.accountId,
          accountLabel: acc.accountLabel,
          family: acc.family,
          activeTurnMs: acc.activeTurnMs,
          wallClockMs: mergeIntervalsMs(acc.intervals),
          turnCount: acc.turnCount,
        }))
        .sort((a, b) => b.activeTurnMs - a.activeTurnMs),
      byModel: toModelSlices(proj.models),
      byDay: [...proj.days.entries()]
        .map(([date, d]) => ({
          date,
          activeTurnMs: d.activeTurnMs,
          wallClockMs: mergeIntervalsMs(d.intervals),
          turnCount: d.turnIds.size,
        }))
        .sort((a, b) => a.date.localeCompare(b.date)),
    }))
    .sort((a, b) => b.wallClockMs - a.wallClockMs || b.activeTurnMs - a.activeTurnMs);

  const byDay = [...globalDays.entries()]
    .map(([date, d]) => ({
      date,
      activeTurnMs: d.activeTurnMs,
      wallClockMs: mergeIntervalsMs(d.intervals),
      turnCount: d.turnIds.size,
    }))
    .sort((a, b) => a.date.localeCompare(b.date));

  const byFamily = [...familiesMap.entries()]
    .map(([family, f]) => ({
      family,
      activeTurnMs: f.activeTurnMs,
      wallClockMs: mergeIntervalsMs(f.intervals),
      turnCount: f.turnCount,
    }))
    .sort((a, b) => b.activeTurnMs - a.activeTurnMs);

  return {
    generatedAt: new Date(nowMs).toISOString(),
    timeZone,
    range: {
      preset: filter.preset ?? "7d",
      from: range.fromDate,
      to: range.toDate,
      periodDays,
    },
    totals: {
      activeTurnMs: totalActiveMs,
      wallClockMs: mergeIntervalsMs(allIntervals),
      wastedTurnMs: totalWastedMs,
      turnCount: matched.length,
      failedTurnCount: totalFailed,
      avgTurnMs: matched.length > 0 ? Math.round(totalActiveMs / matched.length) : 0,
      projectCount: projects.length,
      inFlightCount: options.inFlightCount ?? 0,
    },
    groups: [],
    projects,
    byDay,
    byFamily,
    byModel: toModelSlices(globalModels),
  };
}

function projectAlias(index) {
  if (index < 26) return `Project ${String.fromCharCode(65 + index)}`;
  return `Project ${index + 1}`;
}

/** Replaces real project names & filesystem roots with anonymized aliases ("Project A", "Project B"...). */
export function anonymizeReport(report, records = []) {
  const map = new Map();
  report.projects.forEach((p, idx) => {
    const name = projectAlias(idx);
    const slug = name.toLowerCase().replace(/\s+/g, "-");
    map.set(p.projectId, { name, root: `/workspace/${slug}` });
  });

  const remapProject = (p, idxFallback = 0) => {
    const entry = map.get(p.projectId) ?? { name: projectAlias(idxFallback), root: `/workspace/project-${idxFallback + 1}` };
    return { ...p, projectName: entry.name, projectRoot: entry.root };
  };

  return {
    report: {
      ...report,
      projects: report.projects.map((p, idx) => remapProject(p, idx)),
    },
    records: records.map((r) => {
      const entry = map.get(r.projectId);
      if (!entry) return { ...r, projectName: "Project", projectRoot: "/workspace/project" };
      return { ...r, projectName: entry.name, projectRoot: entry.root };
    }),
  };
}

export function formatStandupDigest(report, opts = {}) {
  const effective = opts.anonymizeProjects ? anonymizeReport(report).report : report;
  const rangeLabel =
    effective.range.from && effective.range.to
      ? effective.range.from === effective.range.to
        ? effective.range.from
        : `${effective.range.from} ~ ${effective.range.to}`
      : effective.range.preset;
  const successRate =
    effective.totals.turnCount > 0
      ? Math.round(((effective.totals.turnCount - effective.totals.failedTurnCount) / effective.totals.turnCount) * 1000) / 10
      : 100;

  const lines = [
    `### Pulse AI — Work Digest (${rangeLabel})`,
    `- **Wall-Clock (dedup)**: ${formatDurationMs(effective.totals.wallClockMs)} · **Active AI**: ${formatDurationMs(effective.totals.activeTurnMs)} (${effective.totals.turnCount} turns, avg ${formatDurationMs(effective.totals.avgTurnMs)})`,
    `- **Reliability**: ${successRate}% success${effective.totals.failedTurnCount > 0 ? ` (${effective.totals.failedTurnCount} failed · ${formatDurationMs(effective.totals.wastedTurnMs)} wasted)` : ""}`,
  ];

  if (effective.projects.length > 0) {
    lines.push("", "**By Project**");
    for (const p of effective.projects.slice(0, 8)) {
      lines.push(`- **${p.projectName}**: ${formatDurationMs(p.wallClockMs)} wall / ${formatDurationMs(p.activeTurnMs)} AI (${p.turnCount} turns)`);
    }
  }

  if (effective.byModel.length > 0) {
    lines.push("", "**By Model**");
    for (const m of effective.byModel.slice(0, 6)) {
      lines.push(
        `- ${FAMILY_LABEL[m.family] ?? m.family} · \`${m.model}\`: ${formatDurationMs(m.activeTurnMs)} (${m.turnCount} turns · avg ${formatDurationMs(m.avgTurnMs)} · ${m.successRatePct}% ok)`,
      );
    }
  }

  return `${lines.join("\n")}\n`;
}

export function formatTimeMarkdown(report, opts = {}) {
  const effective = opts.anonymizeProjects ? anonymizeReport(report).report : report;
  const rangeLabel = effective.range.from && effective.range.to ? `${effective.range.from} ~ ${effective.range.to}` : effective.range.preset;
  const failPct = effective.totals.turnCount > 0 ? Math.round((effective.totals.failedTurnCount / effective.totals.turnCount) * 1000) / 10 : 0;

  const lines = [
    `# Pulse AI Project Usage Report (${rangeLabel})`,
    "",
    `- **Generated**: ${effective.generatedAt} (${effective.timeZone})`,
    `- **Total Wall-Clock Time (dedup)**: ${formatDurationMs(effective.totals.wallClockMs)} (${formatHms(effective.totals.wallClockMs)})`,
    `- **Total Active AI Turn Time**: ${formatDurationMs(effective.totals.activeTurnMs)} (${effective.totals.turnCount} turns, avg ${formatDurationMs(effective.totals.avgTurnMs)}/turn)`,
    `- **Failed Turns / Wasted Time**: ${effective.totals.failedTurnCount} (${failPct}%, ${formatDurationMs(effective.totals.wastedTurnMs)})`,
    "",
    "## By Project",
    "",
  ];

  if (effective.projects.length === 0) {
    lines.push("_No recorded turns in this period._", "");
  } else {
    lines.push("| Project | Wall-Clock | Active AI | Turns | Fail % | Providers |");
    lines.push("|---|---:|---:|---:|---:|---|");
    for (const p of effective.projects) {
      const pFail = p.turnCount > 0 ? `${Math.round((p.failedTurnCount / p.turnCount) * 100)}%` : "0%";
      const accSummary = p.byAccount.map((a) => `${FAMILY_LABEL[a.family] ?? a.family}:${a.accountLabel}`).join(", ");
      lines.push(
        `| ${mdCell(p.projectName)} | ${formatDurationMs(p.wallClockMs)} | ${formatDurationMs(p.activeTurnMs)} | ${p.turnCount} | ${pFail} | ${mdCell(accSummary)} |`,
      );
    }
    lines.push("");
  }

  if (effective.byModel.length > 0) {
    lines.push("## By Model (Efficiency)", "");
    lines.push("| Provider | Model | Active AI | Turns | Avg Turn | Success % |");
    lines.push("|---|---|---:|---:|---:|---:|");
    for (const m of effective.byModel) {
      lines.push(
        `| ${FAMILY_LABEL[m.family] ?? m.family} | ${mdCell(m.model)} | ${formatDurationMs(m.activeTurnMs)} | ${m.turnCount} | ${formatDurationMs(m.avgTurnMs)} | ${m.successRatePct}% |`,
      );
    }
    lines.push("");
  }

  if (effective.byDay.length > 0) {
    lines.push("## Daily Summary", "");
    lines.push("| Date | Wall-Clock | Active AI | Turns |");
    lines.push("|---|---:|---:|---:|");
    for (const d of effective.byDay) {
      lines.push(`| ${d.date} | ${formatDurationMs(d.wallClockMs)} | ${formatDurationMs(d.activeTurnMs)} | ${d.turnCount} |`);
    }
    lines.push("");
  }

  return { content: `${lines.join("\n")}\n`, rowCount: effective.projects.length };
}

export function formatTimeCsv(report, records = [], granularity = "summary", opts = {}) {
  const anon = opts.anonymizeProjects ? anonymizeReport(report, records) : { report, records };
  const effectiveReport = anon.report;
  const effectiveRecords = anon.records;
  const lines = [];

  if (granularity === "raw") {
    lines.push(
      csvRow([
        "turn_id",
        "project_name",
        "project_root",
        "provider",
        "model",
        "account_label",
        "started_at",
        "ended_at",
        "duration_sec",
        "duration_hms",
        "outcome",
      ]),
    );
    for (const r of effectiveRecords) {
      lines.push(
        csvRow([
          r.id,
          r.projectName,
          r.projectRoot,
          r.family,
          r.model ?? "",
          r.accountLabel ?? "Default",
          new Date(r.startedAtMs).toISOString(),
          new Date(r.endedAtMs).toISOString(),
          Math.round(r.durationMs / 1_000),
          formatHms(r.durationMs),
          r.outcome,
        ]),
      );
    }
    return { content: `${UTF8_BOM}${lines.join("\r\n")}\r\n`, rowCount: effectiveRecords.length };
  }

  lines.push(
    csvRow([
      "period_from",
      "period_to",
      "project_name",
      "project_root",
      "provider",
      "account_label",
      "turn_count",
      "active_turn_sec",
      "active_turn_hms",
      "wall_clock_sec",
      "wall_clock_hms",
    ]),
  );
  let rows = 0;
  for (const project of effectiveReport.projects) {
    for (const account of project.byAccount) {
      lines.push(
        csvRow([
          effectiveReport.range.from ?? "all",
          effectiveReport.range.to ?? "now",
          project.projectName,
          project.projectRoot,
          account.family,
          account.accountLabel,
          account.turnCount,
          Math.round(account.activeTurnMs / 1_000),
          formatHms(account.activeTurnMs),
          Math.round(account.wallClockMs / 1_000),
          formatHms(account.wallClockMs),
        ]),
      );
      rows += 1;
    }
  }
  return { content: `${UTF8_BOM}${lines.join("\r\n")}\r\n`, rowCount: rows };
}

export function formatTimeJson(report, records = [], granularity = "summary", opts = {}) {
  const anon = opts.anonymizeProjects ? anonymizeReport(report, records) : { report, records };
  const payload = granularity === "raw" ? { ...anon.report, records: anon.records } : anon.report;
  const rowCount = granularity === "raw" ? anon.records.length : anon.report.projects.length;
  return { content: `${JSON.stringify(payload, null, 2)}\n`, rowCount };
}

function approxLocalMidnightMs(dateKey, referenceMs, timeZone) {
  // Find midnight for dateKey in `timeZone` by stepping around UTC midnight.
  const utcMid = Date.parse(`${dateKey}T00:00:00Z`);
  for (let offsetHours = -14; offsetHours <= 14; offsetHours += 1) {
    const probe = utcMid - offsetHours * 3_600_000;
    if (localDateKey(probe, timeZone) === dateKey && localDateKey(probe - 60_000, timeZone) !== dateKey) {
      return probe;
    }
  }
  return Number.isFinite(utcMid) ? utcMid : referenceMs;
}

/** Deterministic 30-day realistic sample dataset across 5 projects and 4 providers. */
export function generateSampleRecords(nowMs = Date.now(), timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC") {
  let seed = 20261204;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
  const pick = (xs) => xs[Math.floor(rand() * xs.length)];
  const weighted = (xs) => {
    const total = xs.reduce((s, x) => s + x.weight, 0);
    let r = rand() * total;
    for (const x of xs) if ((r -= x.weight) <= 0) return x;
    return xs[xs.length - 1];
  };

  const projects = [
    { id: "proj-storefront", name: "storefront-web", root: "/demo/acme/storefront-web", weight: 5 },
    { id: "proj-orders", name: "orders-api", root: "/demo/acme/orders-api", weight: 4 },
    { id: "proj-field", name: "field-app", root: "/demo/globex/field-app", weight: 3 },
    { id: "proj-infra", name: "infra-terraform", root: "/demo/internal/infra-terraform", weight: 2 },
    { id: "proj-design", name: "design-system", root: "/demo/internal/design-system", weight: 2 },
  ];

  const models = [
    { family: "claude", provider: "claude", model: "claude-sonnet-4-5", account: ["claude-work", "Work"], weight: 6, fail: 0.02, avgMin: 4.1 },
    { family: "claude", provider: "claude", model: "claude-opus-4-5", account: ["claude-personal", "Personal"], weight: 2, fail: 0.04, avgMin: 6.4 },
    { family: "codex", provider: "codex", model: "gpt-5.4", account: ["codex-work", "Work"], weight: 4, fail: 0.06, avgMin: 4.9 },
    { family: "agy", provider: "agy", model: "gemini-3-pro", account: ["agy-main", "Main"], weight: 2, fail: 0.09, avgMin: 3.3 },
    { family: "grok", provider: "grok", model: "grok-code-fast-1", account: ["grok-main", "Main"], weight: 1, fail: 0.07, avgMin: 1.8 },
  ];

  const MIN = 60_000;
  const HOUR = 60 * MIN;
  const records = [];
  let seq = 0;

  for (let d = 29; d >= 0; d -= 1) {
    const dayKey = localDateKey(nowMs - d * DAY_MS, timeZone);
    const dayStart = approxLocalMidnightMs(dayKey, nowMs, timeZone);
    const dow = new Date(dayStart + 12 * HOUR).getUTCDay();
    const weekend = dow === 0 || dow === 6;

    if (d === 0) {
      // Always populate "Today" cleanly backward from nowMs so Today has realistic metrics at any hour.
      const todayEnd = nowMs - 4 * MIN;
      const todaySpan = Math.min(2.2 * HOUR, Math.max(40 * MIN, todayEnd - dayStart));
      let cursor = Math.max(dayStart + 2 * MIN, todayEnd - todaySpan);
      const todayProjs = [projects[0], projects[1], projects[3]];
      let pIdx = 0;
      while (cursor < todayEnd - 4 * MIN) {
        const project = todayProjs[pIdx % todayProjs.length];
        const m = weighted(models);
        const dur = Math.min(Math.round(m.avgMin * (0.65 + rand() * 0.7) * MIN), todayEnd - cursor);
        if (dur < 20_000) break;
        const start = cursor;
        const end = start + dur;
        records.push({
          id: `sample-${++seq}`,
          projectId: project.id,
          projectName: project.name,
          projectRoot: project.root,
          workspaceId: null,
          agentId: `agent-${project.id}-0`,
          provider: m.provider,
          family: m.family,
          model: m.model,
          accountId: m.account[0],
          accountLabel: m.account[1],
          startedAtMs: start,
          endedAtMs: end,
          durationMs: dur,
          outcome: rand() < m.fail ? "failed" : "completed",
          background: false,
        });
        if (rand() < 0.22) {
          const m2 = weighted(models);
          const d2 = Math.round(m2.avgMin * (0.5 + rand() * 0.6) * MIN);
          const s2 = start + Math.round(dur * 0.3);
          if (s2 + d2 < todayEnd) {
            records.push({
              id: `sample-${++seq}`,
              projectId: project.id,
              projectName: project.name,
              projectRoot: project.root,
              workspaceId: null,
              agentId: `agent-${project.id}-parallel`,
              provider: m2.provider,
              family: m2.family,
              model: m2.model,
              accountId: m2.account[0],
              accountLabel: m2.account[1],
              startedAtMs: s2,
              endedAtMs: s2 + d2,
              durationMs: d2,
              outcome: "completed",
              background: false,
            });
          }
        }
        cursor = end + Math.round((1.5 + rand() * 3.5) * MIN);
        if (seq % 5 === 0) pIdx += 1;
      }
      continue;
    }

    const sessions = weekend ? (rand() < 0.45 ? 1 : 0) : 2 + Math.floor(rand() * 2);
    for (let s = 0; s < sessions; s += 1) {
      const project = weighted(projects);
      let cursor = dayStart + (9.5 + s * 2.8 + rand() * 0.8) * HOUR;
      const sessionEnd = cursor + (0.8 + rand() * 1.1) * HOUR;
      while (cursor < sessionEnd) {
        const m = weighted(models);
        const dur = Math.round(m.avgMin * (0.5 + rand()) * MIN);
        const start = cursor;
        const end = start + dur;
        const failed = rand() < m.fail;
        records.push({
          id: `sample-${++seq}`,
          projectId: project.id,
          projectName: project.name,
          projectRoot: project.root,
          workspaceId: null,
          agentId: `agent-${project.id}-${s % 2}`,
          provider: m.provider,
          family: m.family,
          model: m.model,
          accountId: m.account[0],
          accountLabel: m.account[1],
          startedAtMs: start,
          endedAtMs: end,
          durationMs: dur,
          outcome: failed ? pick(["failed", "interrupted"]) : "completed",
          background: false,
        });
        if (rand() < 0.16) {
          const m2 = weighted(models);
          const d2 = Math.round(m2.avgMin * (0.5 + rand()) * MIN);
          const s2 = start + Math.round(rand() * dur * 0.6);
          records.push({
            id: `sample-${++seq}`,
            projectId: project.id,
            projectName: project.name,
            projectRoot: project.root,
            workspaceId: null,
            agentId: `agent-${project.id}-par`,
            provider: m2.provider,
            family: m2.family,
            model: m2.model,
            accountId: m2.account[0],
            accountLabel: m2.account[1],
            startedAtMs: s2,
            endedAtMs: s2 + d2,
            durationMs: d2,
            outcome: rand() < m2.fail ? "failed" : "completed",
            background: false,
          });
        }
        cursor = end + Math.round((2 + rand() * 5) * MIN);
      }
    }
  }

  return records;
}
