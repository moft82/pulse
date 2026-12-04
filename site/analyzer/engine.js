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

/** Inspects the leading lines (or full JSON object) to identify Claude Code, Codex CLI, Pulse Ledger, or OpenCodex logs/reports. */
export function detectJsonlFormat(raw) {
  if (typeof raw !== "string" || !raw.trim()) return "unknown";
  const trimmed = raw.trim();
  if (trimmed.startsWith("{")) {
    try {
      const full = JSON.parse(trimmed);
      if (full && typeof full === "object") {
        if (full.summary && typeof full.summary.requests === "number") return "opencodex-report";
        if (Array.isArray(full.data) || Array.isArray(full.models)) return "opencodex-models";
      }
    } catch {
      // Fall through to JSONL line scan
    }
  }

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
      typeof obj.language === "string" &&
      typeof obj.editor === "string"
    ) {
      return "editor-activity";
    }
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
      typeof obj.requestId === "string" &&
      typeof obj.timestamp === "number" &&
      typeof obj.durationMs === "number"
    ) {
      return "opencodex-jsonl";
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
  let stepUsage = new Map();
  let assistantSeq = 0;

  const flush = () => {
    if (turnStartMs === null || lastAssistantMs === null) {
      turnStartMs = null;
      lastAssistantMs = null;
      turnModel = null;
      turnFailed = false;
      stepUsage = new Map();
      return;
    }
    const durationMs = lastAssistantMs - turnStartMs;
    if (durationMs >= MIN_TURN_MS && durationMs <= MAX_TURN_MS) {
      const proj = normalizeBrowserProject(sessionCwd, fallbackPath);
      const tokenAcc = emptyTurnTokenAcc();
      for (const s of stepUsage.values()) {
        tokenAcc.inputTokens += s.inputTokens;
        tokenAcc.outputTokens += s.outputTokens;
        tokenAcc.cacheReadTokens += s.cacheReadTokens;
        tokenAcc.cacheWrite5mTokens += s.cacheWrite5mTokens;
        tokenAcc.cacheWrite1hTokens += s.cacheWrite1hTokens;
        tokenAcc.reasoningTokens += s.reasoningTokens;
      }
      const tokenFields = finalizeTurnTokenFields(tokenAcc, turnModel, "claude");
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
        ...(tokenFields ?? {}),
      });
    }
    turnStartMs = null;
    lastAssistantMs = null;
    turnModel = null;
    turnFailed = false;
    stepUsage = new Map();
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
        assistantSeq += 1;
        const step = extractClaudeStep(entry, msg, assistantSeq);
        if (step) stepUsage.set(step.key, step.usage);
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
  let turnTokens = emptyTurnTokenAcc();
  let prevTotal = null;

  const flush = (endMs) => {
    const ended = endMs ?? lastActivityMs;
    if (turnStartMs === null || ended === null) {
      turnStartMs = null;
      lastActivityMs = null;
      turnFailed = false;
      turnTokens = emptyTurnTokenAcc();
      return;
    }
    const durationMs = ended - turnStartMs;
    if (durationMs >= MIN_TURN_MS && durationMs <= MAX_TURN_MS) {
      const proj = normalizeBrowserProject(sessionCwd, fallbackPath);
      const tokenFields = finalizeTurnTokenFields(turnTokens, currentModel, "codex");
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
        ...(tokenFields ?? {}),
      });
    }
    turnStartMs = null;
    lastActivityMs = null;
    turnFailed = false;
    turnTokens = emptyTurnTokenAcc();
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
      } else if (pType === "token_count" && payload.info && typeof payload.info === "object") {
        const res = extractCodexDelta(payload.info, prevTotal);
        prevTotal = res.nextTotal;
        if (res.delta && turnStartMs !== null) {
          turnTokens.inputTokens += res.delta.inputTokens;
          turnTokens.outputTokens += res.delta.outputTokens;
          turnTokens.cacheReadTokens += res.delta.cacheReadTokens;
          turnTokens.cacheWrite5mTokens += res.delta.cacheWrite5mTokens;
          turnTokens.reasoningTokens += res.delta.reasoningTokens;
        }
        if (turnStartMs !== null) lastActivityMs = ts;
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
      ...(typeof rec.inputTokens === "number" ? { inputTokens: tokInt(rec.inputTokens) } : {}),
      ...(typeof rec.outputTokens === "number" ? { outputTokens: tokInt(rec.outputTokens) } : {}),
      ...(typeof rec.cacheReadTokens === "number" ? { cacheReadTokens: tokInt(rec.cacheReadTokens) } : {}),
      ...(typeof rec.cacheWriteTokens === "number" ? { cacheWriteTokens: tokInt(rec.cacheWriteTokens) } : {}),
      ...(typeof rec.totalTokens === "number" ? { totalTokens: tokInt(rec.totalTokens) } : {}),
      ...(typeof rec.estimatedCostUsd === "number" && Number.isFinite(rec.estimatedCostUsd) ? { estimatedCostUsd: rec.estimatedCostUsd } : {}),
      ...(typeof rec.cacheSavingsUsd === "number" && Number.isFinite(rec.cacheSavingsUsd) ? { cacheSavingsUsd: rec.cacheSavingsUsd } : {}),
    });
  }
  return out;
}

/** Parses Pulse privacy-safe keyboard/editor coding heartbeat records (~/.pulse-vscode/editor-activity). */
export function parseEditorActivityJsonl(raw) {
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
      typeof rec.language !== "string"
    ) {
      continue;
    }
    const proj = normalizeBrowserProject(rec.projectRoot || rec.projectName || "workspace");
    const editor = typeof rec.editor === "string" && rec.editor.trim() ? rec.editor.trim() : "vscode";
    const language = rec.language.trim() || "plaintext";
    out.push({
      id: typeof rec.id === "string" && rec.id ? rec.id : `ed-${stableId(`${editor}:${language}:${rec.startedAtMs}:${rec.projectName}`)}`,
      projectId: typeof rec.projectId === "string" && rec.projectId ? rec.projectId : proj.projectId,
      projectName: typeof rec.projectName === "string" && rec.projectName ? rec.projectName : proj.projectName,
      projectRoot: typeof rec.projectRoot === "string" && rec.projectRoot ? rec.projectRoot : proj.projectRoot,
      editor,
      language,
      startedAtMs: rec.startedAtMs,
      endedAtMs: Math.max(rec.startedAtMs, rec.endedAtMs),
      durationMs: Math.max(0, rec.durationMs),
      eventCount: Math.max(1, Math.round(Number(rec.eventCount) || 1)),
    });
  }
  return out;
}

export function formatTokensCompact(n) {
  if (!Number.isFinite(n) || n <= 0) return "0";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(Math.round(n));
}

export function roundUsd(usd) {
  if (!Number.isFinite(usd) || usd <= 0) return 0;
  return Math.round(usd * 10_000) / 10_000;
}

export function formatUsd(usd) {
  if (!Number.isFinite(usd) || usd <= 0) return "$0.00";
  if (usd < 0.01) return "<$0.01";
  if (usd < 1000) return `$${usd.toFixed(2)}`;
  return `$${usd.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export const MODEL_PRICING_RULES = [
  { id: "claude-opus-4-legacy", family: "claude", exact: ["claude-opus-4-0", "claude-opus-4-1", "claude-3-opus"], inputPer1M: 15, outputPer1M: 75, cacheReadPer1M: 1.5, cacheWrite5mPer1M: 18.75, cacheWrite1hPer1M: 30 },
  { id: "claude-opus-latest", family: "claude", exact: ["claude-opus-4-5", "claude-opus-4-6", "claude-4-5-opus", "claude-4-6-opus"], fallback: ["claude-opus"], inputPer1M: 5, outputPer1M: 25, cacheReadPer1M: 0.5, cacheWrite5mPer1M: 6.25, cacheWrite1hPer1M: 10 },
  { id: "claude-sonnet", family: "claude", exact: ["claude-sonnet-4-5", "claude-sonnet-4-6", "claude-sonnet-4", "claude-3-7-sonnet", "claude-3-5-sonnet"], fallback: ["claude-sonnet"], inputPer1M: 3, outputPer1M: 15, cacheReadPer1M: 0.3, cacheWrite5mPer1M: 3.75, cacheWrite1hPer1M: 6 },
  { id: "claude-haiku-3", family: "claude", exact: ["claude-3-5-haiku", "claude-3-haiku"], inputPer1M: 0.8, outputPer1M: 4, cacheReadPer1M: 0.08, cacheWrite5mPer1M: 1, cacheWrite1hPer1M: 1.6 },
  { id: "claude-haiku-4", family: "claude", exact: ["claude-haiku-4-5", "claude-4-5-haiku", "claude-haiku-4"], fallback: ["claude-haiku"], inputPer1M: 1, outputPer1M: 5, cacheReadPer1M: 0.1, cacheWrite5mPer1M: 1.25, cacheWrite1hPer1M: 2 },
  { id: "openai-gpt-5-nano", family: "codex", exact: ["gpt-5-nano", "gpt-5.1-nano"], inputPer1M: 0.05, outputPer1M: 0.4, cacheReadPer1M: 0.005, cacheWrite5mPer1M: 0.05, cacheWrite1hPer1M: 0.05 },
  { id: "openai-gpt-5-mini", family: "codex", exact: ["gpt-5-mini", "gpt-5.1-mini", "codex-mini"], inputPer1M: 0.25, outputPer1M: 2, cacheReadPer1M: 0.025, cacheWrite5mPer1M: 0.25, cacheWrite1hPer1M: 0.25 },
  { id: "openai-gpt-5-pro", family: "codex", exact: ["gpt-5-pro", "gpt-5.4-pro"], fallback: ["gpt-6"], inputPer1M: 2.5, outputPer1M: 15, cacheReadPer1M: 0.25, cacheWrite5mPer1M: 2.5, cacheWrite1hPer1M: 2.5 },
  { id: "openai-gpt-5-codex", family: "codex", exact: ["gpt-5.4", "gpt-5.3-codex", "gpt-5.2-codex", "gpt-5.1-codex", "gpt-5-codex", "gpt-5"], fallback: ["codex"], inputPer1M: 1.25, outputPer1M: 10, cacheReadPer1M: 0.125, cacheWrite5mPer1M: 1.25, cacheWrite1hPer1M: 1.25 },
  { id: "openai-gpt-4.1-mini", family: "codex", exact: ["gpt-4.1-mini"], inputPer1M: 0.4, outputPer1M: 1.6, cacheReadPer1M: 0.1, cacheWrite5mPer1M: 0.4, cacheWrite1hPer1M: 0.4 },
  { id: "openai-gpt-4.1", family: "codex", exact: ["gpt-4.1"], inputPer1M: 2, outputPer1M: 8, cacheReadPer1M: 0.5, cacheWrite5mPer1M: 2, cacheWrite1hPer1M: 2 },
  { id: "openai-o4-o3-mini", family: "codex", exact: ["o4-mini", "o3-mini"], inputPer1M: 1.1, outputPer1M: 4.4, cacheReadPer1M: 0.275, cacheWrite5mPer1M: 1.1, cacheWrite1hPer1M: 1.1 },
  { id: "openai-o3", family: "codex", exact: ["o3"], inputPer1M: 2, outputPer1M: 8, cacheReadPer1M: 0.5, cacheWrite5mPer1M: 2, cacheWrite1hPer1M: 2 },
  { id: "gemini-flash", family: "agy", exact: ["gemini-2.5-flash", "gemini-3-flash"], fallback: ["gemini-flash"], inputPer1M: 0.3, outputPer1M: 2.5, cacheReadPer1M: 0.075, cacheWrite5mPer1M: 0.3, cacheWrite1hPer1M: 0.3 },
  { id: "gemini-pro", family: "agy", exact: ["gemini-3-pro", "gemini-2.5-pro"], fallback: ["gemini"], inputPer1M: 1.25, outputPer1M: 10, cacheReadPer1M: 0.3125, cacheWrite5mPer1M: 1.25, cacheWrite1hPer1M: 1.25 },
  { id: "grok-code-fast", family: "grok", exact: ["grok-code-fast-1", "grok-code-fast"], inputPer1M: 0.2, outputPer1M: 1.5, cacheReadPer1M: 0.02, cacheWrite5mPer1M: 0.2, cacheWrite1hPer1M: 0.2 },
  { id: "grok-3-mini", family: "grok", exact: ["grok-3-mini"], inputPer1M: 0.3, outputPer1M: 0.5, cacheReadPer1M: 0.075, cacheWrite5mPer1M: 0.3, cacheWrite1hPer1M: 0.3 },
  { id: "grok-flagship", family: "grok", exact: ["grok-4", "grok-3"], fallback: ["grok"], inputPer1M: 3, outputPer1M: 15, cacheReadPer1M: 0.75, cacheWrite5mPer1M: 3, cacheWrite1hPer1M: 3 },
];

const FAMILY_DEFAULT_RATES = {
  claude: { inputPer1M: 3, outputPer1M: 15, cacheReadPer1M: 0.3, cacheWrite5mPer1M: 3.75, cacheWrite1hPer1M: 6 },
  codex: { inputPer1M: 1.25, outputPer1M: 10, cacheReadPer1M: 0.125, cacheWrite5mPer1M: 1.25, cacheWrite1hPer1M: 1.25 },
  agy: { inputPer1M: 1.25, outputPer1M: 10, cacheReadPer1M: 0.3125, cacheWrite5mPer1M: 1.25, cacheWrite1hPer1M: 1.25 },
  grok: { inputPer1M: 3, outputPer1M: 15, cacheReadPer1M: 0.75, cacheWrite5mPer1M: 3, cacheWrite1hPer1M: 3 },
};

function tokInt(v) {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.round(v) : 0;
}

export function resolveModelPricing(model, family) {
  const norm = String(model ?? "").trim().toLowerCase();
  if (norm) {
    for (const r of MODEL_PRICING_RULES) {
      if (r.exact.some((p) => norm === p || norm.startsWith(p))) return { ruleId: r.id, family: r.family, exact: true, rate: r };
    }
    if (norm.includes("gemini") && norm.includes("flash")) {
      const f = MODEL_PRICING_RULES.find((r) => r.id === "gemini-flash");
      return { ruleId: f.id, family: f.family, exact: false, rate: f };
    }
    for (const r of MODEL_PRICING_RULES) {
      if (r.fallback && r.fallback.some((p) => norm.startsWith(p) || norm.includes(p))) return { ruleId: r.id, family: r.family, exact: false, rate: r };
    }
  }
  return { ruleId: `family:${family}`, family, exact: false, rate: FAMILY_DEFAULT_RATES[family] ?? FAMILY_DEFAULT_RATES.codex };
}

export function estimateTokenCostUsd(model, family, usage = {}) {
  const inputTokens = tokInt(usage.inputTokens);
  const outputTokens = tokInt(usage.outputTokens);
  const cacheReadTokens = tokInt(usage.cacheReadTokens);
  const hasTiers = usage.cacheWrite5mTokens !== undefined || usage.cacheWrite1hTokens !== undefined;
  const cw5m = hasTiers ? tokInt(usage.cacheWrite5mTokens) : tokInt(usage.cacheWriteTokens);
  const cw1h = hasTiers ? tokInt(usage.cacheWrite1hTokens) : 0;
  const cacheWriteTokens = Math.max(tokInt(usage.cacheWriteTokens), cw5m + cw1h);
  const effCw5m = hasTiers ? cw5m + Math.max(0, cacheWriteTokens - cw5m - cw1h) : cacheWriteTokens;
  const totalTokens = inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens;

  const matched = resolveModelPricing(model, family);
  const r = matched.rate;
  const billableRaw =
    (inputTokens * r.inputPer1M +
      outputTokens * r.outputPer1M +
      cacheReadTokens * r.cacheReadPer1M +
      effCw5m * r.cacheWrite5mPer1M +
      cw1h * r.cacheWrite1hPer1M) /
    1_000_000;
  const uncachedRaw = ((inputTokens + cacheReadTokens + cacheWriteTokens) * r.inputPer1M + outputTokens * r.outputPer1M) / 1_000_000;

  return {
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    cacheWrite5mTokens: effCw5m,
    cacheWrite1hTokens: cw1h,
    totalTokens,
    billableCostUsd: roundUsd(billableRaw),
    uncachedCostUsd: roundUsd(uncachedRaw),
    cacheSavingsUsd: roundUsd(Math.max(0, uncachedRaw - billableRaw)),
    priceMatchedExact: matched.exact,
  };
}

function emptyTurnTokenAcc() {
  return { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWrite5mTokens: 0, cacheWrite1hTokens: 0, reasoningTokens: 0 };
}

function extractClaudeStep(entry, msg, fallbackIdx) {
  const u = msg?.usage && typeof msg.usage === "object" ? msg.usage : null;
  if (!u) return null;
  const msgId = typeof msg.id === "string" && msg.id.trim() ? msg.id.trim() : null;
  const reqId = typeof entry.requestId === "string" && entry.requestId.trim() ? entry.requestId.trim() : null;
  const key = msgId ?? reqId ?? `idx-${fallbackIdx}`;
  const cwObj = u.cache_creation && typeof u.cache_creation === "object" ? u.cache_creation : null;
  const cwTot = tokInt(u.cache_creation_input_tokens);
  let cw5m = cwObj ? tokInt(cwObj.ephemeral_5m_input_tokens) : 0;
  const cw1h = cwObj ? tokInt(cwObj.ephemeral_1h_input_tokens) : 0;
  if (cw5m + cw1h === 0) cw5m = cwTot;
  else if (cwTot > cw5m + cw1h) cw5m += cwTot - cw5m - cw1h;
  return {
    key,
    usage: {
      inputTokens: tokInt(u.input_tokens),
      outputTokens: tokInt(u.output_tokens),
      cacheReadTokens: tokInt(u.cache_read_input_tokens),
      cacheWrite5mTokens: cw5m,
      cacheWrite1hTokens: cw1h,
      reasoningTokens: tokInt(u.output_tokens_details?.thinking_tokens),
    },
  };
}

function extractCodexDelta(info, prevTotal) {
  const tu = info.total_token_usage && typeof info.total_token_usage === "object" ? info.total_token_usage : null;
  const incReason = info.last_usage_includes_reasoning !== false;
  if (tu) {
    const cur = {
      input: tokInt(tu.input_tokens),
      cached: tokInt(tu.cached_input_tokens),
      cacheWrite: tokInt(tu.cache_write_input_tokens),
      output: tokInt(tu.output_tokens),
      reasoning: tokInt(tu.reasoning_output_tokens),
    };
    const reset = !prevTotal || cur.input < prevTotal.input || cur.output < prevTotal.output || cur.cached < prevTotal.cached;
    const rawIn = reset ? cur.input : Math.max(0, cur.input - prevTotal.input);
    const cached = reset ? cur.cached : Math.max(0, cur.cached - prevTotal.cached);
    const cacheWrite = reset ? cur.cacheWrite : Math.max(0, cur.cacheWrite - prevTotal.cacheWrite);
    const outBase = reset ? cur.output : Math.max(0, cur.output - prevTotal.output);
    const reason = reset ? cur.reasoning : Math.max(0, cur.reasoning - prevTotal.reasoning);
    return {
      nextTotal: cur,
      delta: {
        inputTokens: Math.max(0, rawIn - cached),
        outputTokens: incReason ? outBase : outBase + reason,
        cacheReadTokens: cached,
        cacheWrite5mTokens: cacheWrite,
        cacheWrite1hTokens: 0,
        reasoningTokens: reason,
      },
    };
  }
  const lu = info.last_token_usage && typeof info.last_token_usage === "object" ? info.last_token_usage : null;
  if (!lu) return { nextTotal: prevTotal, delta: null };
  const rawIn = tokInt(lu.input_tokens);
  const cached = tokInt(lu.cached_input_tokens);
  const outBase = tokInt(lu.output_tokens);
  const reason = tokInt(lu.reasoning_output_tokens);
  return {
    nextTotal: prevTotal,
    delta: {
      inputTokens: Math.max(0, rawIn - cached),
      outputTokens: incReason ? outBase : outBase + reason,
      cacheReadTokens: cached,
      cacheWrite5mTokens: tokInt(lu.cache_write_input_tokens),
      cacheWrite1hTokens: 0,
      reasoningTokens: reason,
    },
  };
}

function finalizeTurnTokenFields(acc, model, family) {
  const priced = estimateTokenCostUsd(model, family, acc);
  if (priced.totalTokens <= 0) return null;
  return {
    inputTokens: priced.inputTokens,
    outputTokens: priced.outputTokens,
    cacheReadTokens: priced.cacheReadTokens,
    cacheWriteTokens: priced.cacheWriteTokens,
    cacheWrite5mTokens: priced.cacheWrite5mTokens,
    cacheWrite1hTokens: priced.cacheWrite1hTokens,
    reasoningTokens: acc.reasoningTokens ?? 0,
    totalTokens: priced.totalTokens,
    estimatedCostUsd: priced.billableCostUsd,
    cacheSavingsUsd: priced.cacheSavingsUsd,
  };
}

export function normalizeOpenCodexUrl(raw) {
  const clean = String(raw ?? "").trim().replace(/\/+$/, "");
  if (!/^https?:\/\//i.test(clean)) {
    throw new Error("Gateway URL must start with http:// or https://");
  }
  const root = clean.endsWith("/v1") ? clean.slice(0, -3) : clean;
  return { root, v1: `${root}/v1` };
}

export function mapOpenCodexFamily(provider, client, model) {
  const p = String(provider ?? "").toLowerCase();
  const c = String(client ?? "").toLowerCase();
  const m = String(model ?? "").toLowerCase();
  if (p.includes("anthropic") || p.includes("claude") || c.includes("claude") || m.includes("claude")) return "claude";
  if (p.includes("xai") || p.includes("grok") || c.includes("grok") || m.includes("grok")) return "grok";
  if (p.includes("google") || p.includes("gemini") || p.includes("antigravity") || p === "agy" || m.includes("gemini")) return "agy";
  return "codex";
}

export function parseOpenCodexModelsResponse(raw) {
  if (!raw || typeof raw !== "object") return [];
  const list = Array.isArray(raw.data) ? raw.data : Array.isArray(raw.models) ? raw.models : [];
  const seen = new Map();
  for (const item of list) {
    if (typeof item === "string") {
      const id = item.trim();
      if (id && !seen.has(id)) seen.set(id, { id, provider: null });
      continue;
    }
    if (!item || typeof item !== "object") continue;
    const id = typeof item.id === "string" ? item.id.trim() : typeof item.model === "string" ? item.model.trim() : "";
    if (!id) continue;
    const prov =
      typeof item.owned_by === "string"
        ? item.owned_by.trim() || null
        : typeof item.provider === "string"
          ? item.provider.trim() || null
          : null;
    if (!seen.has(id)) seen.set(id, { id, provider: prov });
  }
  return [...seen.values()].sort((a, b) => a.id.localeCompare(b.id));
}

function ocxNum(v) {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

function ocxStr(...vals) {
  for (const v of vals) {
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return null;
}

export function summarizeOpenCodexEntries(entries, options = {}) {
  const range = options.range ?? "7d";
  const nowMs = options.nowMs ?? Date.now();
  const timeZone = options.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? "UTC";
  const today = localDateKey(nowMs, timeZone);
  const fromDate =
    range === "today"
      ? today
      : range === "7d"
        ? localDateKey(nowMs - 6 * DAY_MS, timeZone)
        : range === "30d"
          ? localDateKey(nowMs - 29 * DAY_MS, timeZone)
          : range === "month"
            ? `${today.slice(0, 7)}-01`
            : null;

  let requests = 0;
  let failedRequests = 0;
  let totalTokens = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let cachedInputTokens = 0;
  let reasoningOutputTokens = 0;
  let ttftSum = 0;
  let ttftCount = 0;
  let durSum = 0;
  let durCount = 0;
  let costSum = 0;
  const modelsMap = new Map();

  for (const e of entries) {
    if (options.family && options.family !== "all" && e.family !== options.family) continue;
    if (fromDate) {
      const d = localDateKey(e.timestamp, timeZone);
      if (d < fromDate || d > today) continue;
    }
    requests += 1;
    if (e.failed) failedRequests += 1;
    totalTokens += e.totalTokens;
    inputTokens += e.inputTokens;
    outputTokens += e.outputTokens;
    cachedInputTokens += e.cachedInputTokens;
    reasoningOutputTokens += e.reasoningOutputTokens;
    costSum += e.estimatedCostUsd ?? 0;
    if (e.firstOutputMs !== null) {
      ttftSum += e.firstOutputMs;
      ttftCount += 1;
    }
    if (e.durationMs > 0) {
      durSum += e.durationMs;
      durCount += 1;
    }
    const key = `${e.provider}:${e.model}`;
    let m = modelsMap.get(key);
    if (!m) {
      m = {
        provider: e.provider,
        model: e.model,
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
    if (e.failed) m.failedRequests += 1;
    m.totalTokens += e.totalTokens;
    m.inputTokens += e.inputTokens;
    m.outputTokens += e.outputTokens;
    m.cachedInputTokens += e.cachedInputTokens;
    m.costUsd += e.estimatedCostUsd ?? 0;
    if (e.firstOutputMs !== null) {
      m.ttftSum += e.firstOutputMs;
      m.ttftCount += 1;
    }
    if (e.durationMs > 0) {
      m.durSum += e.durationMs;
      m.durCount += 1;
    }
  }

  const models = [...modelsMap.values()]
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

  return {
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
    estimatedCostUsd: costSum > 0 ? roundUsd(costSum) : null,
    models,
    updatedAt: new Date(nowMs).toISOString(),
  };
}

export function parseOpenCodexUsageJsonl(raw, options = {}) {
  const lines = String(raw ?? "").split("\n");
  const turns = [];
  const entries = [];
  let rawEntries = 0;

  for (const line of lines) {
    if (!line.trim()) continue;
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      continue;
    }
    if (!obj || typeof obj !== "object") continue;
    const ts = ocxNum(obj.timestamp);
    const dur = ocxNum(obj.durationMs);
    if (ts <= 0 || dur < 0) continue;
    rawEntries += 1;

    const providerStr = ocxStr(obj.provider) ?? "openai";
    const clientStr = ocxStr(obj.client);
    const modelStr = ocxStr(obj.servedModel, obj.resolvedModel, obj.model, obj.requestedModel) ?? "default";
    const status = typeof obj.status === "number" ? obj.status : 200;
    const isInterrupted = status === 499;
    const isFailed = !isInterrupted && (status >= 400 || status === 0);
    const outcome = isInterrupted ? "interrupted" : isFailed ? "failed" : "completed";
    const family = mapOpenCodexFamily(providerStr, clientStr, modelStr);
    const reqId = ocxStr(obj.requestId) ?? stableId(`${ts}:${dur}:${modelStr}`);
    const convId = ocxStr(obj.conversationId) ?? reqId;
    const startedAtMs = Math.max(0, Math.round(ts));
    const clampedDur = Math.min(Math.round(dur), MAX_TURN_MS);
    const endedAtMs = startedAtMs + clampedDur;

    const u = obj.usage && typeof obj.usage === "object" ? obj.usage : {};
    const inTok = ocxNum(u.inputTokens);
    const outTok = ocxNum(u.outputTokens);
    const cachedTok = Math.max(ocxNum(u.cachedInputTokens), ocxNum(u.cacheReadInputTokens));
    const cacheWriteTok = Math.max(ocxNum(u.cacheWriteInputTokens), ocxNum(u.cacheCreationInputTokens));
    const reasonTok = ocxNum(u.reasoningOutputTokens);
    const totTok = Math.max(ocxNum(obj.totalTokens), ocxNum(u.totalTokens), inTok + outTok);
    const inputIsUncached =
      cachedTok === 0 ||
      (ocxNum(obj.totalTokens) > 0 && ocxNum(obj.totalTokens) >= inTok + cachedTok + outTok - 2) ||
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

    if (clampedDur >= MIN_TURN_MS) {
      turns.push({
        id: `ocx-${stableId(reqId)}`,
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

    entries.push({
      id: reqId,
      timestamp: startedAtMs,
      durationMs: clampedDur,
      firstOutputMs: firstOut,
      failed: isFailed || isInterrupted,
      provider: providerStr,
      family,
      model: modelStr,
      totalTokens: totTok,
      inputTokens: inTok,
      outputTokens: outTok,
      cachedInputTokens: cachedTok,
      reasoningOutputTokens: reasonTok,
      estimatedCostUsd: cost.billableCostUsd,
    });
  }

  return {
    turns,
    entries,
    rawEntries,
    summary: summarizeOpenCodexEntries(entries, options),
  };
}

export function parseOpenCodexUsageReportJson(raw, source = "local-jsonl") {
  if (!raw || typeof raw !== "object") return null;
  const s = raw.summary && typeof raw.summary === "object" ? raw.summary : null;
  if (!s || typeof s.requests !== "number") return null;

  const rangeRaw = typeof raw.range === "string" ? raw.range : "30d";
  const range =
    rangeRaw === "today" || rangeRaw === "1d"
      ? "today"
      : rangeRaw === "7d"
        ? "7d"
        : rangeRaw === "all"
          ? "all"
          : "30d";

  const inTok = ocxNum(s.inputTokens);
  const cachedTok = Math.max(ocxNum(s.cachedInputTokens), ocxNum(s.cacheReadInputTokens));
  const outTok = ocxNum(s.outputTokens);
  const totTok = Math.max(ocxNum(s.totalTokens), inTok + outTok);
  const estCost = typeof s.estimatedCostUsd === "number" && Number.isFinite(s.estimatedCostUsd) ? s.estimatedCostUsd : null;

  const rawModels = Array.isArray(raw.models) ? raw.models : [];
  const models = [];
  for (const m of rawModels) {
    if (!m || typeof m !== "object") continue;
    const modelName = typeof m.model === "string" ? m.model.trim() : "";
    if (!modelName) continue;
    const mIn = ocxNum(m.inputTokens);
    const mCached = Math.max(ocxNum(m.cachedInputTokens), ocxNum(m.cacheReadInputTokens));
    const mHit =
      typeof m.cacheHitRate === "number" && Number.isFinite(m.cacheHitRate)
        ? Math.min(100, Math.round(m.cacheHitRate * 1000) / 10)
        : mIn > 0
          ? Math.min(100, Math.round((mCached / mIn) * 1000) / 10)
          : null;
    models.push({
      provider: typeof m.provider === "string" ? m.provider : "openai",
      model: modelName,
      requests: Math.max(0, Math.round(ocxNum(m.requests))),
      failedRequests: 0,
      totalTokens: Math.max(ocxNum(m.totalTokens), mIn + ocxNum(m.outputTokens)),
      inputTokens: mIn,
      outputTokens: ocxNum(m.outputTokens),
      cachedInputTokens: mCached,
      cacheHitRatePct: mHit,
      avgTtftMs: null,
      avgDurationMs: null,
      throughputTps:
        typeof m.throughputTokensPerSec === "number" && Number.isFinite(m.throughputTokensPerSec)
          ? Math.round(m.throughputTokensPerSec * 10) / 10
          : null,
      estimatedCostUsd: typeof m.estimatedCostUsd === "number" && Number.isFinite(m.estimatedCostUsd) ? m.estimatedCostUsd : null,
    });
  }

  models.sort((a, b) => b.totalTokens - a.totalTokens || b.requests - a.requests);

  const generatedMs = typeof raw.generatedAt === "number" && Number.isFinite(raw.generatedAt) ? raw.generatedAt : Date.now();
  return {
    source,
    range,
    requests: Math.max(0, Math.round(ocxNum(s.requests))),
    failedRequests: 0,
    totalTokens: totTok,
    inputTokens: inTok,
    outputTokens: outTok,
    cachedInputTokens: cachedTok,
    reasoningOutputTokens: ocxNum(s.reasoningOutputTokens),
    cacheHitRatePct: inTok > 0 ? Math.min(100, Math.round((cachedTok / inTok) * 1000) / 10) : null,
    avgTtftMs: null,
    avgDurationMs: null,
    estimatedCostUsd: estCost,
    models,
    updatedAt: new Date(generatedMs).toISOString(),
  };
}

/** Auto-detects JSONL/JSON log format and parses into TurnRecords + optional OpenCodex telemetry. */
export function parseAnyJsonl(raw, meta = {}) {
  const format = detectJsonlFormat(raw);
  let skippedLines = 0;
  if (format !== "opencodex-report" && format !== "opencodex-models") {
    for (const line of String(raw ?? "").split("\n")) {
      if (!line.trim()) continue;
      try {
        JSON.parse(line);
      } catch {
        skippedLines += 1;
      }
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
  if (format === "editor-activity") {
    return { format, records: [], editorRecords: parseEditorActivityJsonl(raw), skippedLines };
  }
  if (format === "opencodex-jsonl") {
    const parsed = parseOpenCodexUsageJsonl(raw, { range: "all" });
    return { format, records: parsed.turns, opencodexEntries: parsed.entries, skippedLines };
  }
  if (format === "opencodex-report") {
    const obj = JSON.parse(String(raw));
    const summary = parseOpenCodexUsageReportJson(obj, "local-jsonl");
    return { format, records: [], opencodexSummary: summary, skippedLines: 0 };
  }
  if (format === "opencodex-models") {
    const obj = JSON.parse(String(raw));
    return { format, records: [], opencodexModels: parseOpenCodexModelsResponse(obj), skippedLines: 0 };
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

function filterEditorRecords(editorRecords, filter, nowMs, timeZone) {
  if (!Array.isArray(editorRecords) || editorRecords.length === 0) return [];
  if (filter.family || filter.accountId) return [];
  const range = resolveDateRange(filter, nowMs, timeZone);
  const matched = [];
  for (const rec of editorRecords) {
    if (!rec || typeof rec.startedAtMs !== "number" || typeof rec.endedAtMs !== "number") continue;
    if (filter.projectId && rec.projectId !== filter.projectId) continue;
    if (rec.endedAtMs <= rec.startedAtMs) continue;
    if (!range.fromDate && !range.toDate) {
      matched.push(rec);
      continue;
    }
    const slices = splitIntervalByLocalDay(rec.startedAtMs, rec.endedAtMs, timeZone).filter((s) => {
      if (range.fromDate && s.date < range.fromDate) return false;
      if (range.toDate && s.date > range.toDate) return false;
      return true;
    });
    if (slices.length === 0) continue;
    const start = slices[0].startMs;
    const end = slices[slices.length - 1].endMs;
    const rawSpan = Math.max(1, rec.endedAtMs - rec.startedAtMs);
    const weight = (end - start) / rawSpan;
    matched.push({
      ...rec,
      startedAtMs: start,
      endedAtMs: end,
      durationMs: end - start,
      eventCount: Math.max(1, Math.round((rec.eventCount ?? 1) * weight)),
    });
  }
  return matched;
}

export function aggregateTimeReport(records, filter = { preset: "7d" }, options = {}) {
  const nowMs = options.nowMs ?? Date.now();
  const timeZone = options.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? "UTC";
  const { range, matched } = filterTurnRecords(records, filter, nowMs, timeZone);
  const matchedEditor = filterEditorRecords(options.editorRecords ?? [], filter, nowMs, timeZone);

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
      periodDays = Math.max(1, Math.ceil((maxEnd - minStart) / DAY_MS));
    }
  }

  const allIntervals = [];
  const allCodingIntervals = [];
  let totalCodingEventCount = 0;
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

  const projectsMap = new Map();
  const globalDays = new Map();
  const familiesMap = new Map();
  const globalModels = new Map();
  const languageMap = new Map();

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
        codingIntervals: [],
        codingEventCount: 0,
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
    const totalSpan = Math.max(1, rec.endedAtMs - rec.startedAtMs);
    for (const slice of slices) {
      const sliceDuration = slice.endMs - slice.startMs;
      const weight = sliceDuration / totalSpan;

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

  for (const rec of matchedEditor) {
    allCodingIntervals.push([rec.startedAtMs, rec.endedAtMs]);
    totalCodingEventCount += rec.eventCount ?? 1;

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
        codingIntervals: [],
        codingEventCount: 0,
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
    proj.codingIntervals.push([rec.startedAtMs, rec.endedAtMs]);
    proj.codingEventCount += rec.eventCount ?? 1;
    if (rec.endedAtMs > proj.lastActiveMs) proj.lastActiveMs = rec.endedAtMs;

    const langKey = rec.language || "unknown";
    let langEntry = languageMap.get(langKey);
    if (!langEntry) {
      langEntry = { intervals: [], eventCount: 0 };
      languageMap.set(langKey, langEntry);
    }
    langEntry.intervals.push([rec.startedAtMs, rec.endedAtMs]);
    langEntry.eventCount += rec.eventCount ?? 1;

    for (const slice of splitIntervalByLocalDay(rec.startedAtMs, rec.endedAtMs, timeZone)) {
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
        inputTokens: m.inputTokens,
        outputTokens: m.outputTokens,
        cacheReadTokens: m.cacheReadTokens,
        cacheWriteTokens: m.cacheWriteTokens,
        totalTokens: m.totalTokens,
        estimatedCostUsd: roundUsd(m.estimatedCostUsd),
        cacheSavingsUsd: roundUsd(m.cacheSavingsUsd),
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
      totalTokens: proj.totalTokens,
      estimatedCostUsd: roundUsd(proj.estimatedCostUsd),
      cacheSavingsUsd: roundUsd(proj.cacheSavingsUsd),
      byAccount: [...proj.accounts.values()]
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
        .sort((a, b) => b.activeTurnMs - a.activeTurnMs),
      byModel: toModelSlices(proj.models),
      byDay: [...proj.days.entries()]
        .map(([date, d]) => ({
          date,
          activeTurnMs: d.activeTurnMs,
          wallClockMs: mergeIntervalsMs(d.intervals),
          codingMs: mergeIntervalsMs(d.codingIntervals),
          totalWorkMs: mergeIntervalsMs([...d.intervals, ...d.codingIntervals]),
          turnCount: d.turnIds.size,
          totalTokens: d.totalTokens,
          estimatedCostUsd: roundUsd(d.estimatedCostUsd),
        }))
        .sort((a, b) => a.date.localeCompare(b.date)),
    }))
    .sort((a, b) => b.totalWorkMs - a.totalWorkMs || b.activeTurnMs - a.activeTurnMs || b.codingMs - a.codingMs);

  const byDay = [...globalDays.entries()]
    .map(([date, d]) => ({
      date,
      activeTurnMs: d.activeTurnMs,
      wallClockMs: mergeIntervalsMs(d.intervals),
      codingMs: mergeIntervalsMs(d.codingIntervals),
      totalWorkMs: mergeIntervalsMs([...d.intervals, ...d.codingIntervals]),
      turnCount: d.turnIds.size,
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

  const byLanguage = [...languageMap.entries()]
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
      preset: filter.preset ?? "7d",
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
      totalTokens: totalTokensSum,
      estimatedCostUsd: roundUsd(totalEstimatedCostUsd),
      cacheSavingsUsd: roundUsd(totalCacheSavingsUsd),
    },
    groups: [],
    projects,
    byDay,
    byFamily,
    byModel: toModelSlices(globalModels),
    byLanguage,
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
    ...(effective.totals.codingMs > 0
      ? [
          `- **Editor Coding (Keyboard)**: ${formatDurationMs(effective.totals.codingMs)} · **Combined Total (dedup)**: ${formatDurationMs(effective.totals.totalWorkMs)}${
            effective.byLanguage?.length
              ? ` (${effective.byLanguage
                  .slice(0, 3)
                  .map((l) => `${l.language} ${formatDurationMs(l.codingMs)}`)
                  .join(", ")})`
              : ""
          }`,
        ]
      : []),
    `- **Reliability**: ${successRate}% success${effective.totals.failedTurnCount > 0 ? ` (${effective.totals.failedTurnCount} failed · ${formatDurationMs(effective.totals.wastedTurnMs)} wasted)` : ""}`,
  ];

  if (effective.totals.totalTokens > 0) {
    lines.push(
      `- **Tokens & Est. API Cost**: ${formatTokensCompact(effective.totals.totalTokens)} (~${formatUsd(effective.totals.estimatedCostUsd)} API-equiv${effective.totals.cacheSavingsUsd > 0 ? ` · ${formatUsd(effective.totals.cacheSavingsUsd)} saved by cache` : ""})`,
    );
  }

  if (effective.projects.length > 0) {
    lines.push("", "**By Project**");
    for (const p of effective.projects.slice(0, 8)) {
      const codingTag = p.codingMs > 0 ? ` · ${formatDurationMs(p.codingMs)} coding` : "";
      const costTag = p.totalTokens > 0 ? ` · ${formatTokensCompact(p.totalTokens)} (~${formatUsd(p.estimatedCostUsd)})` : "";
      lines.push(`- **${p.projectName}**: ${formatDurationMs(p.wallClockMs)} wall / ${formatDurationMs(p.activeTurnMs)} AI (${p.turnCount} turns)${codingTag}${costTag}`);
    }
  }

  if (effective.byModel.length > 0) {
    lines.push("", "**By Model**");
    for (const m of effective.byModel.slice(0, 6)) {
      const costTag = m.totalTokens > 0 ? ` · ${formatTokensCompact(m.totalTokens)} · ~${formatUsd(m.estimatedCostUsd)}` : "";
      lines.push(
        `- ${FAMILY_LABEL[m.family] ?? m.family} · \`${m.model}\`: ${formatDurationMs(m.activeTurnMs)} (${m.turnCount} turns · avg ${formatDurationMs(m.avgTurnMs)} · ${m.successRatePct}% ok)${costTag}`,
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
    ...(effective.totals.codingMs > 0
      ? [
          `- **Editor Coding (Keyboard)**: ${formatDurationMs(effective.totals.codingMs)} · **Combined Total (dedup)**: ${formatDurationMs(effective.totals.totalWorkMs)}`,
        ]
      : []),
    `- **Failed Turns / Wasted Time**: ${effective.totals.failedTurnCount} (${failPct}%, ${formatDurationMs(effective.totals.wastedTurnMs)})`,
    ...(effective.totals.totalTokens > 0
      ? [
          `- **Tokens & Est. API Cost**: ${formatTokensCompact(effective.totals.totalTokens)} (~${formatUsd(effective.totals.estimatedCostUsd)}${effective.totals.cacheSavingsUsd > 0 ? ` · ${formatUsd(effective.totals.cacheSavingsUsd)} saved by cache` : ""})`,
        ]
      : []),
    "",
    "## By Project",
    "",
  ];

  if (effective.projects.length === 0) {
    lines.push("_No recorded turns in this period._", "");
  } else {
    lines.push("| Project | Wall-Clock | Active AI | Turns | Fail % | Tokens | Est. Cost | Providers |");
    lines.push("|---|---:|---:|---:|---:|---:|---:|---|");
    for (const p of effective.projects) {
      const pFail = p.turnCount > 0 ? `${Math.round((p.failedTurnCount / p.turnCount) * 100)}%` : "0%";
      const accSummary = p.byAccount.map((a) => `${FAMILY_LABEL[a.family] ?? a.family}:${a.accountLabel}`).join(", ");
      lines.push(
        `| ${mdCell(p.projectName)} | ${formatDurationMs(p.wallClockMs)} | ${formatDurationMs(p.activeTurnMs)} | ${p.turnCount} | ${pFail} | ${p.totalTokens > 0 ? formatTokensCompact(p.totalTokens) : "-"} | ${p.totalTokens > 0 ? formatUsd(p.estimatedCostUsd) : "-"} | ${mdCell(accSummary)} |`,
      );
    }
    lines.push("");
  }

  if (effective.byModel.length > 0) {
    lines.push("## By Model (Efficiency)", "");
    lines.push("| Provider | Model | Active AI | Turns | Avg Turn | Success % | Tokens | Est. Cost |");
    lines.push("|---|---|---:|---:|---:|---:|---:|---:|");
    for (const m of effective.byModel) {
      lines.push(
        `| ${FAMILY_LABEL[m.family] ?? m.family} | ${mdCell(m.model)} | ${formatDurationMs(m.activeTurnMs)} | ${m.turnCount} | ${formatDurationMs(m.avgTurnMs)} | ${m.successRatePct}% | ${m.totalTokens > 0 ? formatTokensCompact(m.totalTokens) : "-"} | ${m.totalTokens > 0 ? formatUsd(m.estimatedCostUsd) : "-"} |`,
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
        "input_tokens",
        "output_tokens",
        "cache_read_tokens",
        "cache_write_tokens",
        "total_tokens",
        "estimated_cost_usd",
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
          r.inputTokens ?? 0,
          r.outputTokens ?? 0,
          r.cacheReadTokens ?? 0,
          r.cacheWriteTokens ?? 0,
          r.totalTokens ?? 0,
          r.estimatedCostUsd ?? 0,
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
      "total_tokens",
      "estimated_cost_usd",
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
          account.totalTokens,
          account.estimatedCostUsd,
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

  const makeSampleTurn = (id, project, m, agentSuffix, start, dur, outcome) => {
    const inTok = Math.round(450 + rand() * 900);
    const outTok = Math.round(350 + rand() * 850);
    const cacheRead = Math.round(8_000 + rand() * 24_000);
    const cacheWrite = rand() < 0.35 ? Math.round(1_500 + rand() * 4_500) : 0;
    const priced = estimateTokenCostUsd(m.model, m.family, {
      inputTokens: inTok,
      outputTokens: outTok,
      cacheReadTokens: cacheRead,
      cacheWriteTokens: cacheWrite,
    });
    return {
      id,
      projectId: project.id,
      projectName: project.name,
      projectRoot: project.root,
      workspaceId: null,
      agentId: `agent-${project.id}-${agentSuffix}`,
      provider: m.provider,
      family: m.family,
      model: m.model,
      accountId: m.account[0],
      accountLabel: m.account[1],
      startedAtMs: start,
      endedAtMs: start + dur,
      durationMs: dur,
      outcome,
      background: false,
      inputTokens: priced.inputTokens,
      outputTokens: priced.outputTokens,
      cacheReadTokens: priced.cacheReadTokens,
      cacheWriteTokens: priced.cacheWriteTokens,
      totalTokens: priced.totalTokens,
      estimatedCostUsd: priced.billableCostUsd,
      cacheSavingsUsd: priced.cacheSavingsUsd,
    };
  };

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
        records.push(makeSampleTurn(`sample-${++seq}`, project, m, "0", start, dur, rand() < m.fail ? "failed" : "completed"));
        if (rand() < 0.22) {
          const m2 = weighted(models);
          const d2 = Math.round(m2.avgMin * (0.5 + rand() * 0.6) * MIN);
          const s2 = start + Math.round(dur * 0.3);
          if (s2 + d2 < todayEnd) {
            records.push(makeSampleTurn(`sample-${++seq}`, project, m2, "parallel", s2, d2, "completed"));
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
        records.push(
          makeSampleTurn(
            `sample-${++seq}`,
            project,
            m,
            String(s % 2),
            start,
            dur,
            failed ? pick(["failed", "interrupted"]) : "completed",
          ),
        );
        if (rand() < 0.16) {
          const m2 = weighted(models);
          const d2 = Math.round(m2.avgMin * (0.5 + rand()) * MIN);
          const s2 = start + Math.round(rand() * dur * 0.6);
          records.push(makeSampleTurn(`sample-${++seq}`, project, m2, "par", s2, d2, rand() < m2.fail ? "failed" : "completed"));
        }
        cursor = end + Math.round((2 + rand() * 5) * MIN);
      }
    }
  }

  return records;
}

/** Deterministic 30-day realistic sample editor coding heartbeats across languages & projects. */
export function generateSampleEditorRecords(nowMs = Date.now(), timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC") {
  let seed = 20261205;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
  const projects = [
    { id: "proj-storefront", name: "storefront-web", root: "/demo/acme/storefront-web", langs: ["typescriptreact", "typescript", "css"] },
    { id: "proj-orders", name: "orders-api", root: "/demo/acme/orders-api", langs: ["typescript", "sql", "json"] },
    { id: "proj-field", name: "field-app", root: "/demo/globex/field-app", langs: ["typescriptreact", "typescript"] },
    { id: "proj-infra", name: "infra-terraform", root: "/demo/internal/infra-terraform", langs: ["terraform", "yaml"] },
    { id: "proj-design", name: "design-system", root: "/demo/internal/design-system", langs: ["typescriptreact", "css", "markdown"] },
  ];

  const MIN = 60_000;
  const HOUR = 60 * MIN;
  const out = [];
  let seq = 0;

  for (let d = 29; d >= 0; d -= 1) {
    const dayKey = localDateKey(nowMs - d * DAY_MS, timeZone);
    const dayStart = approxLocalMidnightMs(dayKey, nowMs, timeZone);
    const dow = new Date(dayStart + 12 * HOUR).getUTCDay();
    const weekend = dow === 0 || dow === 6;

    if (d === 0) {
      const todayEnd = nowMs - 2 * MIN;
      const span = Math.min(2.4 * HOUR, Math.max(35 * MIN, todayEnd - dayStart));
      let cursor = Math.max(dayStart + 2 * MIN, todayEnd - span);
      for (let i = 0; i < 6 && cursor < todayEnd - 3 * MIN; i += 1) {
        const proj = projects[i % 3];
        const lang = proj.langs[i % proj.langs.length];
        const dur = Math.min(Math.round((2.5 + rand() * 4.5) * MIN), todayEnd - cursor);
        if (dur < 20_000) break;
        out.push({
          id: `sample-ed-${++seq}`,
          projectId: proj.id,
          projectName: proj.name,
          projectRoot: proj.root,
          editor: i % 2 === 0 ? "vscode" : "cursor",
          language: lang,
          startedAtMs: cursor,
          endedAtMs: cursor + dur,
          durationMs: dur,
          eventCount: Math.max(12, Math.round(dur / 2_400)),
        });
        cursor += dur + Math.round((3 + rand() * 7) * MIN);
      }
      continue;
    }

    const sessions = weekend ? (rand() < 0.4 ? 1 : 0) : 3 + Math.floor(rand() * 3);
    for (let s = 0; s < sessions; s += 1) {
      const proj = projects[Math.floor(rand() * projects.length)];
      const lang = proj.langs[Math.floor(rand() * proj.langs.length)];
      const start = dayStart + (9.2 + s * 2.1 + rand() * 0.8) * HOUR;
      const dur = Math.round((2.2 + rand() * 4.8) * MIN);
      out.push({
        id: `sample-ed-${++seq}`,
        projectId: proj.id,
        projectName: proj.name,
        projectRoot: proj.root,
        editor: s % 3 === 0 ? "cursor" : "vscode",
        language: lang,
        startedAtMs: start,
        endedAtMs: start + dur,
        durationMs: dur,
        eventCount: Math.max(10, Math.round(dur / 2_500)),
      });
    }
  }
  return out;
}
