import { createHash } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import type { TurnRecord } from "../../../shared/time-model";
import {
  addTurnTokenUsage,
  createTurnTokenAccumulator,
  extractClaudeStepUsage,
  extractCodexTokenDelta,
  finalizeTurnTokens,
  type CodexCumulativeTotals,
  type TurnTokenAccumulator,
} from "../../../shared/token-extract";
import { effectiveHomeForAccount } from "./quota-client";
import { resolveProject } from "./project-normalizer";
import type { PulseAccount } from "./state";

const MAX_TURN_MS = 2 * 60 * 60_000;
const MIN_TURN_MS = 500;

interface FileCacheEntry {
  mtimeMs: number;
  size: number;
  records: TurnRecord[];
}

function stableId(seed: string): string {
  return createHash("sha256").update(seed).digest("hex").slice(0, 16);
}

function parseIsoMs(value: unknown): number | null {
  if (typeof value !== "string" || !value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/** Parses a Claude Code JSONL transcript into TurnRecords (pure function, easy to test). */
export async function parseClaudeSessionJsonl(
  raw: string,
  meta: { fileKey: string; accountId: string | null; accountLabel: string | null },
): Promise<TurnRecord[]> {
  const lines = raw.split("\n");
  const out: TurnRecord[] = [];

  let sessionCwd: string | null = null;
  let sessionId = meta.fileKey;
  let turnStartMs: number | null = null;
  let lastAssistantMs: number | null = null;
  let turnModel: string | null = null;
  let turnFailed = false;
  let stepUsage = new Map<string, TurnTokenAccumulator>();
  let assistantSeq = 0;

  const flush = async () => {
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
      const proj = await resolveProject(sessionCwd);
      const tokenAcc = createTurnTokenAccumulator();
      for (const u of stepUsage.values()) addTurnTokenUsage(tokenAcc, u);
      const tokenFields = finalizeTurnTokens(tokenAcc, turnModel, "claude");
      out.push({
        id: `claude-${stableId(`${meta.fileKey}:${turnStartMs}`)}`,
        projectId: proj.projectId,
        projectName: proj.projectName,
        projectRoot: proj.projectRoot,
        workspaceId: null,
        agentId: `claude:${sessionId}`,
        provider: "claude",
        family: "claude",
        model: turnModel,
        accountId: meta.accountId,
        accountLabel: meta.accountLabel,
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
    let entry: Record<string, unknown>;
    try {
      entry = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (typeof entry.cwd === "string" && entry.cwd.trim()) sessionCwd = entry.cwd.trim();
    if (typeof entry.sessionId === "string" && entry.sessionId.trim()) sessionId = entry.sessionId.trim();

    const ts = parseIsoMs(entry.timestamp);
    if (ts === null) continue;

    const type = entry.type;
    const msg = entry.message && typeof entry.message === "object" ? (entry.message as Record<string, unknown>) : null;

    if (type === "user") {
      // Tool results inside a turn also arrive as `type: "user"` with array content containing tool_result.
      const content = msg?.content;
      const isToolResult =
        Array.isArray(content) &&
        content.some((block) => block && typeof block === "object" && (block as Record<string, unknown>).type === "tool_result");
      if (!isToolResult) {
        await flush();
        turnStartMs = ts;
      }
    } else if (type === "assistant") {
      if (turnStartMs !== null && ts >= turnStartMs) {
        lastAssistantMs = ts;
        if (typeof msg?.model === "string" && msg.model.trim()) turnModel = msg.model.trim();
        if (entry.isApiErrorMessage === true) turnFailed = true;
        assistantSeq += 1;
        const step = extractClaudeStepUsage(entry, msg, assistantSeq);
        if (step) stepUsage.set(step.key, step.usage);
      }
    }
  }
  await flush();
  return out;
}

/** Parses a Codex CLI rollout JSONL transcript into TurnRecords (pure function, easy to test). */
export async function parseCodexSessionJsonl(
  raw: string,
  meta: { fileKey: string; accountId: string | null; accountLabel: string | null },
): Promise<TurnRecord[]> {
  const lines = raw.split("\n");
  const out: TurnRecord[] = [];

  let sessionCwd: string | null = null;
  let sessionId = meta.fileKey;
  let currentModel: string | null = null;
  let turnStartMs: number | null = null;
  let lastActivityMs: number | null = null;
  let turnFailed = false;
  let turnTokens = createTurnTokenAccumulator();
  let prevTotal: CodexCumulativeTotals | null = null;

  const flush = async (endMs?: number) => {
    const ended = endMs ?? lastActivityMs;
    if (turnStartMs === null || ended === null) {
      turnStartMs = null;
      lastActivityMs = null;
      turnFailed = false;
      turnTokens = createTurnTokenAccumulator();
      return;
    }
    const durationMs = ended - turnStartMs;
    if (durationMs >= MIN_TURN_MS && durationMs <= MAX_TURN_MS) {
      const proj = await resolveProject(sessionCwd);
      const tokenFields = finalizeTurnTokens(turnTokens, currentModel, "codex");
      out.push({
        id: `codex-${stableId(`${meta.fileKey}:${turnStartMs}`)}`,
        projectId: proj.projectId,
        projectName: proj.projectName,
        projectRoot: proj.projectRoot,
        workspaceId: null,
        agentId: `codex:${sessionId}`,
        provider: "codex",
        family: "codex",
        model: currentModel,
        accountId: meta.accountId,
        accountLabel: meta.accountLabel,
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
    turnTokens = createTurnTokenAccumulator();
  };

  for (const line of lines) {
    if (!line.trim()) continue;
    let entry: Record<string, unknown>;
    try {
      entry = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    const payload = entry.payload && typeof entry.payload === "object" ? (entry.payload as Record<string, unknown>) : null;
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
        await flush();
        turnStartMs = ts;
        lastActivityMs = ts;
      } else if (pType === "task_complete") {
        await flush(ts);
      } else if (pType === "turn_aborted" || pType === "error") {
        turnFailed = true;
        await flush(ts);
      } else if (pType === "token_count" && payload.info && typeof payload.info === "object") {
        const res = extractCodexTokenDelta(payload.info as Record<string, unknown>, prevTotal);
        prevTotal = res.nextTotal;
        if (res.delta && turnStartMs !== null) {
          addTurnTokenUsage(turnTokens, res.delta);
        }
        if (turnStartMs !== null) lastActivityMs = ts;
      } else if (turnStartMs !== null) {
        lastActivityMs = ts;
      }
    } else if (entry.type === "response_item" && turnStartMs !== null) {
      lastActivityMs = ts;
    }
  }
  await flush();
  return out;
}

async function listJsonlRecursive(rootDir: string, minMtimeMs: number, maxDepth = 4): Promise<string[]> {
  const results: string[] = [];
  const walk = async (dir: string, depth: number) => {
    if (depth > maxDepth) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      const full = join(dir, ent.name);
      if (ent.isDirectory()) {
        await walk(full, depth + 1);
      } else if (ent.isFile() && ent.name.endsWith(".jsonl")) {
        try {
          const info = await stat(full);
          if (info.mtimeMs >= minMtimeMs) results.push(full);
        } catch {
          // Ignore disappeared files
        }
      }
    }
  };
  await walk(rootDir, 0);
  return results;
}

/**
 * Scans local Claude Code and Codex CLI JSONL session files across all configured homes
 * with mtime+size caching so time reports stay fast and up-to-date with zero Paseo dependency.
 */
export class CliSessionScanner {
  private readonly cache = new Map<string, FileCacheEntry>();
  public lastCounts = { claudeFiles: 0, codexFiles: 0 };

  async scanAll(accounts: readonly PulseAccount[], lookbackDays = 35): Promise<TurnRecord[]> {
    const minMtimeMs = Date.now() - lookbackDays * 86_400_000;
    const seenHomes = new Set<string>();
    const dedup = new Map<string, TurnRecord>();
    let claudeFiles = 0;
    let codexFiles = 0;

    for (const account of accounts) {
      if (account.family !== "claude" && account.family !== "codex") continue;
      const home = effectiveHomeForAccount(account);
      const homeKey = `${account.family}:${home}`;
      if (seenHomes.has(homeKey)) continue;
      seenHomes.add(homeKey);

      const scanRoot = account.family === "claude" ? join(home, "projects") : join(home, "sessions");
      const files = await listJsonlRecursive(scanRoot, minMtimeMs);
      if (account.family === "claude") claudeFiles += files.length;
      else codexFiles += files.length;

      for (const file of files) {
        let info;
        try {
          info = await stat(file);
        } catch {
          continue;
        }
        const cached = this.cache.get(file);
        let records: TurnRecord[];
        if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size) {
          records = cached.records;
        } else {
          const raw = await readFile(file, "utf8").catch(() => "");
          records =
            account.family === "claude"
              ? await parseClaudeSessionJsonl(raw, { fileKey: basename(file), accountId: account.id, accountLabel: account.label })
              : await parseCodexSessionJsonl(raw, { fileKey: basename(file), accountId: account.id, accountLabel: account.label });
          this.cache.set(file, { mtimeMs: info.mtimeMs, size: info.size, records });
        }
        for (const r of records) {
          if (!dedup.has(r.id)) dedup.set(r.id, r);
        }
      }
    }

    this.lastCounts = { claudeFiles, codexFiles };
    return [...dedup.values()];
  }
}
