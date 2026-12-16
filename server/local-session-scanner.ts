import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import type { WorkspaceCollectionRule } from "../shared/model";
import { parseOpenCodexUsageJsonl } from "../shared/opencodex";
import type { TurnRecord } from "../shared/time-model";
import {
  addTurnTokenUsage,
  createTurnTokenAccumulator,
  extractClaudeStepUsage,
  extractCodexTokenDelta,
  finalizeTurnTokens,
  type CodexCumulativeTotals,
  type TurnTokenAccumulator,
} from "../shared/token-extract";
import { mainClaudeDir, mainCodexHome, openCodexUsageLogPath } from "./paths";
import { ProjectResolver, stableProjectId, type ResolvedProject } from "./project-resolver";
import type { StoredAccount } from "./state";
import { isWorkspaceUsageEnabled, sameWorkspacePath } from "./workspace-policy";

const MIN_TURN_MS = 500;
const MAX_TURN_MS = 2 * 60 * 60_000;
const DEFAULT_SCAN_TTL_MS = 15_000;
const PASEO_MATCH_TOLERANCE_MS = 15_000;
const OCX_SUPPRESS_TOLERANCE_MS = 5_000;

export type ProjectResolveFn = (cwd: string | null | undefined, filePath?: string) => Promise<ResolvedProject>;

export interface ParsedSessionResult {
  turns: TurnRecord[];
  cwdsById: Map<string, string>;
}

interface FileCacheEntry {
  mtimeMs: number;
  size: number;
  turns: TurnRecord[];
  cwdsById: Map<string, string>;
}

interface OpenCodexCacheEntry {
  file: string;
  mtimeMs: number;
  size: number;
  turns: TurnRecord[];
}

export interface LocalSessionScanResult {
  cliTurns: TurnRecord[];
  ocxTurns: TurnRecord[];
  cliCwds: Map<string, string>;
}

function stableId(seed: string): string {
  return createHash("sha256").update(seed).digest("hex").slice(0, 16);
}

function parseIsoMs(value: unknown): number | null {
  if (typeof value !== "string" || !value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function isSyntheticRoot(root: string): boolean {
  const clean = root.trim();
  return !clean || clean === "." || /^(repo|project|local|priv):/.test(clean);
}

function fallbackProjectFromPath(filePath?: string): ResolvedProject {
  if (filePath) {
    const normalized = filePath.replace(/\\/g, "/");
    const slugMatch = normalized.match(/\/projects\/(-[^/]+)\//);
    const slug = slugMatch?.[1];
    if (slug) {
      const trimmed = slug.replace(
        /^-(?:Users|home)-[^-]+-(?:Desktop|Documents|Projects|projects|workspace|work|code|src|dev|repos)-/i,
        "",
      );
      const name = (trimmed && trimmed !== slug ? trimmed : slug.replace(/^-+/, "")) || "unknown-project";
      const syntheticRoot = `local:${slug}`;
      return {
        projectId: stableProjectId(syntheticRoot),
        projectName: name,
        projectRoot: syntheticRoot,
      };
    }
  }
  return {
    projectId: stableProjectId("local:unknown"),
    projectName: "Unknown workspace",
    projectRoot: "local:unknown",
  };
}

function defaultProjectResolver(resolver: ProjectResolver): ProjectResolveFn {
  const cache = new Map<string, Promise<ResolvedProject>>();
  return (cwd, filePath) => {
    const clean = cwd?.trim();
    if (!clean) return Promise.resolve(fallbackProjectFromPath(filePath));
    let pending = cache.get(clean);
    if (!pending) {
      pending = resolver.resolve({ workspaceId: null, cwd: clean });
      cache.set(clean, pending);
    }
    return pending;
  };
}

async function parseClaudeSessionLines(
  lines: Iterable<string> | AsyncIterable<string>,
  meta: { fileKey: string; filePath?: string; accountId: string | null; accountLabel: string | null },
  resolveProject: ProjectResolveFn,
): Promise<ParsedSessionResult> {
  const turns: TurnRecord[] = [];
  const cwdsById = new Map<string, string>();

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
      const proj = await resolveProject(sessionCwd, meta.filePath);
      const tokenAcc = createTurnTokenAccumulator();
      for (const u of stepUsage.values()) addTurnTokenUsage(tokenAcc, u);
      const tokenFields = finalizeTurnTokens(tokenAcc, turnModel, "claude");
      const id = `claude-${stableId(`${meta.fileKey}:${turnStartMs}`)}`;
      turns.push({
        id,
        projectId: proj.projectId,
        projectName: proj.projectName,
        projectRoot: proj.projectRoot,
        ...(proj.repoKey ? { repoKey: proj.repoKey } : {}),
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
      if (sessionCwd) cwdsById.set(id, sessionCwd);
    }
    turnStartMs = null;
    lastAssistantMs = null;
    turnModel = null;
    turnFailed = false;
    stepUsage = new Map();
  };

  for await (const line of lines) {
    if (!line.trim()) continue;
    if (!line.includes("\"user\"") && !line.includes("\"assistant\"")) continue;
    let entry: Record<string, unknown>;
    try {
      entry = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    const type = entry.type;
    const msg = entry.message && typeof entry.message === "object" ? (entry.message as Record<string, unknown>) : null;
    const ts = parseIsoMs(entry.timestamp);

    if (type === "user") {
      const content = msg?.content;
      const isToolResult =
        Array.isArray(content) &&
        content.some((block) => block && typeof block === "object" && (block as Record<string, unknown>).type === "tool_result");
      if (!isToolResult) {
        if (ts === null) continue;
        await flush();
        if (typeof entry.cwd === "string" && entry.cwd.trim()) sessionCwd = entry.cwd.trim();
        if (typeof entry.sessionId === "string" && entry.sessionId.trim()) sessionId = entry.sessionId.trim();
        turnStartMs = ts;
        continue;
      }
    }

    if (typeof entry.cwd === "string" && entry.cwd.trim()) sessionCwd = entry.cwd.trim();
    if (typeof entry.sessionId === "string" && entry.sessionId.trim()) sessionId = entry.sessionId.trim();
    if (ts === null) continue;

    if (type === "assistant") {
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
  return { turns, cwdsById };
}

/** Parses a Claude Code JSONL transcript into TurnRecords (pure helper). */
export async function parseClaudeSessionJsonl(
  raw: string,
  meta: { fileKey: string; filePath?: string; accountId: string | null; accountLabel: string | null },
  resolveProject?: ProjectResolveFn,
): Promise<TurnRecord[]> {
  const resolver = resolveProject ?? ((cwd, filePath) => Promise.resolve(cwd ? {
    projectId: stableProjectId(resolve(cwd)),
    projectName: basename(resolve(cwd)) || resolve(cwd),
    projectRoot: resolve(cwd),
  } : fallbackProjectFromPath(filePath)));
  const res = await parseClaudeSessionLines(raw.split("\n"), meta, resolver);
  return res.turns;
}

async function parseCodexSessionLines(
  lines: Iterable<string> | AsyncIterable<string>,
  meta: { fileKey: string; filePath?: string; accountId: string | null; accountLabel: string | null },
  resolveProject: ProjectResolveFn,
): Promise<ParsedSessionResult> {
  const turns: TurnRecord[] = [];
  const cwdsById = new Map<string, string>();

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
      const proj = await resolveProject(sessionCwd, meta.filePath);
      const tokenFields = finalizeTurnTokens(turnTokens, currentModel, "codex");
      const id = `codex-${stableId(`${meta.fileKey}:${turnStartMs}`)}`;
      turns.push({
        id,
        projectId: proj.projectId,
        projectName: proj.projectName,
        projectRoot: proj.projectRoot,
        ...(proj.repoKey ? { repoKey: proj.repoKey } : {}),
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
      if (sessionCwd) cwdsById.set(id, sessionCwd);
    }
    turnStartMs = null;
    lastActivityMs = null;
    turnFailed = false;
    turnTokens = createTurnTokenAccumulator();
  };

  for await (const line of lines) {
    if (!line.trim()) continue;
    if (
      !line.includes("\"session_meta\"") &&
      !line.includes("\"turn_context\"") &&
      !line.includes("\"event_msg\"") &&
      !line.includes("\"response_item\"")
    ) {
      continue;
    }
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
  return { turns, cwdsById };
}

/** Parses a Codex CLI rollout JSONL transcript into TurnRecords (pure helper). */
export async function parseCodexSessionJsonl(
  raw: string,
  meta: { fileKey: string; filePath?: string; accountId: string | null; accountLabel: string | null },
  resolveProject?: ProjectResolveFn,
): Promise<TurnRecord[]> {
  const resolver = resolveProject ?? ((cwd, filePath) => Promise.resolve(cwd ? {
    projectId: stableProjectId(resolve(cwd)),
    projectName: basename(resolve(cwd)) || resolve(cwd),
    projectRoot: resolve(cwd),
  } : fallbackProjectFromPath(filePath)));
  const res = await parseCodexSessionLines(raw.split("\n"), meta, resolver);
  return res.turns;
}

function accumulateTurnTokens(target: TurnRecord, src: TurnRecord): TurnRecord {
  const inTok = (target.inputTokens ?? 0) + (src.inputTokens ?? 0);
  const outTok = (target.outputTokens ?? 0) + (src.outputTokens ?? 0);
  const cacheReadTok = (target.cacheReadTokens ?? 0) + (src.cacheReadTokens ?? 0);
  const cacheWriteTok = (target.cacheWriteTokens ?? 0) + (src.cacheWriteTokens ?? 0);
  const cw5m = (target.cacheWrite5mTokens ?? 0) + (src.cacheWrite5mTokens ?? 0);
  const cw1h = (target.cacheWrite1hTokens ?? 0) + (src.cacheWrite1hTokens ?? 0);
  const reasonTok = (target.reasoningTokens ?? 0) + (src.reasoningTokens ?? 0);
  const totTok = (target.totalTokens ?? 0) + (src.totalTokens ?? 0);
  const estCost = (target.estimatedCostUsd ?? 0) + (src.estimatedCostUsd ?? 0);
  const cacheSave = (target.cacheSavingsUsd ?? 0) + (src.cacheSavingsUsd ?? 0);
  const next: TurnRecord = {
    ...target,
    model: target.model ?? src.model ?? null,
    inputTokens: inTok,
    outputTokens: outTok,
    cacheReadTokens: cacheReadTok,
    cacheWriteTokens: cacheWriteTok,
    totalTokens: totTok,
    estimatedCostUsd: estCost,
    cacheSavingsUsd: cacheSave,
  };
  if (cw5m > 0) next.cacheWrite5mTokens = cw5m;
  if (cw1h > 0) next.cacheWrite1hTokens = cw1h;
  if (reasonTok > 0) next.reasoningTokens = reasonTok;
  return next;
}

function projectCompatible(a: TurnRecord, b: TurnRecord): boolean {
  if (a.repoKey && b.repoKey && a.repoKey === b.repoKey) return true;
  if (!isSyntheticRoot(a.projectRoot) && !isSyntheticRoot(b.projectRoot)) {
    return sameWorkspacePath(a.projectRoot, b.projectRoot);
  }
  return true;
}

function findBestOverlapIndex(
  candidate: TurnRecord,
  pool: readonly TurnRecord[],
  maxIndex: number,
  toleranceMs: number,
  requireProjectMatch: boolean,
): number {
  const cMid = (candidate.startedAtMs + candidate.endedAtMs) / 2;
  let bestIdx = -1;
  let bestOverlap = -Infinity;
  let bestDist = Infinity;

  for (let i = 0; i < maxIndex; i += 1) {
    const item = pool[i]!;
    if (item.family !== candidate.family) continue;
    if (candidate.startedAtMs > item.endedAtMs + toleranceMs) continue;
    if (candidate.endedAtMs < item.startedAtMs - toleranceMs) continue;
    if (requireProjectMatch && !projectCompatible(item, candidate)) continue;

    const overlap = Math.min(candidate.endedAtMs, item.endedAtMs) - Math.max(candidate.startedAtMs, item.startedAtMs);
    const pMid = (item.startedAtMs + item.endedAtMs) / 2;
    const dist = Math.abs(cMid - pMid);
    if (overlap > bestOverlap || (overlap === bestOverlap && dist < bestDist)) {
      bestOverlap = overlap;
      bestDist = dist;
      bestIdx = i;
    }
  }
  return bestIdx;
}

/**
 * Merges local Paseo turn ledger records with Claude/Codex CLI JSONL turns and OpenCodex `usage.jsonl` turns:
 * - Enriches tokenless Paseo turns with overlapping CLI/OpenCodex token counts without duplicating time or turns.
 * - Appends standalone non-Paseo turns while honoring `workspaceSettings` opt-out rules.
 */
export function mergeLocalSessionTurns(input: {
  paseoTurns: readonly TurnRecord[];
  cliTurns: readonly TurnRecord[];
  ocxTurns?: readonly TurnRecord[];
  workspaceSettings?: readonly WorkspaceCollectionRule[];
  cliCwds?: ReadonlyMap<string, string>;
}): TurnRecord[] {
  const result: TurnRecord[] = input.paseoTurns.map((t) => ({ ...t }));
  const paseoCount = result.length;
  const nativeHasTokens = result.map((t) => (t.totalTokens ?? 0) > 0);
  const seenIds = new Set<string>(result.map((t) => t.id));
  const rules = input.workspaceSettings ?? [];

  // Pass 1: Claude / Codex CLI session turns
  for (const cli of input.cliTurns) {
    const matchIdx = findBestOverlapIndex(cli, result, paseoCount, PASEO_MATCH_TOLERANCE_MS, true);
    if (matchIdx >= 0) {
      if (!nativeHasTokens[matchIdx] && (cli.totalTokens ?? 0) > 0) {
        result[matchIdx] = accumulateTurnTokens(result[matchIdx]!, cli);
      }
      continue;
    }
    if (seenIds.has(cli.id)) continue;
    if (rules.length > 0 && !isSyntheticRoot(cli.projectRoot)) {
      const cliCwd = input.cliCwds?.get(cli.id);
      if (!isWorkspaceUsageEnabled({ cwd: cliCwd, projectRoot: cli.projectRoot }, rules)) {
        continue;
      }
    }
    seenIds.add(cli.id);
    result.push(cli);
  }

  // Pass 2: OpenCodex gateway turns
  const ocxTurns = input.ocxTurns ?? [];
  const hasTokensBeforeOcx = result.map((t) => (t.totalTokens ?? 0) > 0);
  for (const ocx of ocxTurns) {
    const paseoIdx = findBestOverlapIndex(ocx, result, paseoCount, PASEO_MATCH_TOLERANCE_MS, false);
    if (paseoIdx >= 0) {
      if (!hasTokensBeforeOcx[paseoIdx] && (ocx.totalTokens ?? 0) > 0) {
        result[paseoIdx] = accumulateTurnTokens(result[paseoIdx]!, ocx);
      }
      continue;
    }
    const anyIdx = findBestOverlapIndex(ocx, result, result.length, OCX_SUPPRESS_TOLERANCE_MS, false);
    if (anyIdx >= 0) {
      continue;
    }
    if (seenIds.has(ocx.id)) continue;
    seenIds.add(ocx.id);
    result.push(ocx);
  }

  return result.sort((a, b) => a.startedAtMs - b.startedAtMs);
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
 * Scans local Claude Code, Codex CLI, and OpenCodex session transcripts with per-file mtime+size caching
 * and short-TTL result caching so Paseo Pulse reports show accurate absolute token usage cleanly.
 */
export class LocalSessionScanner {
  private readonly resolver: ProjectResolveFn;
  private readonly claudeDirs?: readonly string[];
  private readonly codexDirs?: readonly string[];
  private readonly openCodexUsagePath?: string;
  private readonly scanTtlMs: number;

  private readonly fileCache = new Map<string, FileCacheEntry>();
  private ocxCache: OpenCodexCacheEntry | null = null;
  private snapshotCache: { at: number; lookbackDays: number; result: LocalSessionScanResult } | null = null;
  private inFlight: Promise<LocalSessionScanResult> | null = null;
  private inFlightLookbackDays = 0;

  constructor(
    projectResolver: ProjectResolver,
    options: {
      claudeDirs?: readonly string[];
      codexDirs?: readonly string[];
      openCodexUsagePath?: string;
      scanTtlMs?: number;
    } = {},
  ) {
    this.resolver = defaultProjectResolver(projectResolver);
    this.claudeDirs = options.claudeDirs;
    this.codexDirs = options.codexDirs;
    this.openCodexUsagePath = options.openCodexUsagePath;
    this.scanTtlMs = options.scanTtlMs ?? DEFAULT_SCAN_TTL_MS;
  }

  async scan(
    accounts: readonly Pick<StoredAccount, "id" | "family" | "home" | "label">[],
    options: { lookbackDays?: number; nowMs?: number; force?: boolean } = {},
  ): Promise<LocalSessionScanResult> {
    const nowMs = options.nowMs ?? Date.now();
    const lookbackDays = options.lookbackDays ?? 35;

    if (
      !options.force &&
      this.snapshotCache &&
      nowMs - this.snapshotCache.at < this.scanTtlMs &&
      this.snapshotCache.lookbackDays >= lookbackDays
    ) {
      return this.snapshotCache.result;
    }

    if (this.inFlight) {
      if (this.inFlightLookbackDays >= lookbackDays) {
        return this.inFlight;
      }
      await this.inFlight.catch(() => undefined);
      if (
        !options.force &&
        this.snapshotCache &&
        nowMs - this.snapshotCache.at < this.scanTtlMs &&
        this.snapshotCache.lookbackDays >= lookbackDays
      ) {
        return this.snapshotCache.result;
      }
    }

    const run = this.performScan(accounts, lookbackDays, nowMs).finally(() => {
      if (this.inFlight === run) {
        this.inFlight = null;
        this.inFlightLookbackDays = 0;
      }
    });
    this.inFlightLookbackDays = lookbackDays;
    this.inFlight = run;
    return run;
  }

  private async performScan(
    accounts: readonly Pick<StoredAccount, "id" | "family" | "home" | "label">[],
    lookbackDays: number,
    nowMs: number,
  ): Promise<LocalSessionScanResult> {
    const minMtimeMs = nowMs - lookbackDays * 86_400_000;
    const claudeRoots = await this.collectRoots("claude", accounts);
    const codexRoots = await this.collectRoots("codex", accounts);

    const dedup = new Map<string, TurnRecord>();
    const cliCwds = new Map<string, string>();
    const seenFiles = new Set<string>();

    const scanFamily = async (
      family: "claude" | "codex",
      roots: Array<{ dir: string; accountId: string | null; accountLabel: string | null }>,
    ) => {
      for (const root of roots) {
        const files = await listJsonlRecursive(root.dir, minMtimeMs);
        for (const file of files) {
          const canonFile = await realpath(file).catch(() => file);
          if (seenFiles.has(`${family}:${canonFile}`)) continue;
          seenFiles.add(`${family}:${canonFile}`);

          const parsed = await this.scanSessionFile(canonFile, family, root.accountId, root.accountLabel);
          for (const rec of parsed.turns) {
            if (!dedup.has(rec.id)) {
              dedup.set(rec.id, rec);
              const cwd = parsed.cwdsById.get(rec.id);
              if (cwd) cliCwds.set(rec.id, cwd);
            }
          }
        }
      }
    };

    const [, , ocxAll] = await Promise.all([
      scanFamily("claude", claudeRoots),
      scanFamily("codex", codexRoots),
      this.scanOpenCodexUsage(nowMs),
    ]);

    const ocxTurns = ocxAll.filter((t) => t.endedAtMs >= minMtimeMs);
    const result: LocalSessionScanResult = {
      cliTurns: [...dedup.values()],
      ocxTurns,
      cliCwds,
    };
    this.snapshotCache = { at: nowMs, lookbackDays, result };
    return result;
  }

  private async collectRoots(
    family: "claude" | "codex",
    accounts: readonly Pick<StoredAccount, "id" | "family" | "home" | "label">[],
  ): Promise<Array<{ dir: string; accountId: string | null; accountLabel: string | null }>> {
    const candidates: Array<{ dir: string; accountId: string | null; accountLabel: string | null }> = [];
    const customDirs = family === "claude" ? this.claudeDirs : this.codexDirs;
    if (customDirs) {
      for (const d of customDirs) {
        candidates.push({ dir: resolve(d), accountId: null, accountLabel: null });
      }
    } else {
      const subDir = family === "claude" ? "projects" : "sessions";
      const mainAcc = accounts.find((a) => a.family === family && !a.home);
      candidates.push({
        dir: join(family === "claude" ? mainClaudeDir() : mainCodexHome(), subDir),
        accountId: mainAcc?.id ?? null,
        accountLabel: mainAcc?.label ?? null,
      });
      for (const acc of accounts) {
        if (acc.family !== family || !acc.home) continue;
        candidates.push({
          dir: join(resolve(acc.home), subDir),
          accountId: acc.id,
          accountLabel: acc.label,
        });
      }
    }

    const out: Array<{ dir: string; accountId: string | null; accountLabel: string | null }> = [];
    const seenRealDirs = new Set<string>();
    for (const c of candidates) {
      const real = await realpath(c.dir).catch(() => null);
      if (!real || seenRealDirs.has(real)) continue;
      seenRealDirs.add(real);
      out.push({ ...c, dir: real });
    }
    return out;
  }

  private async scanSessionFile(
    filePath: string,
    family: "claude" | "codex",
    accountId: string | null,
    accountLabel: string | null,
  ): Promise<ParsedSessionResult> {
    let info;
    try {
      info = await stat(filePath);
    } catch {
      return { turns: [], cwdsById: new Map() };
    }
    const cacheKey = `${family}:${filePath}:${accountId ?? ""}`;
    const cached = this.fileCache.get(cacheKey);
    if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size) {
      return { turns: cached.turns, cwdsById: cached.cwdsById };
    }

    const stream = createReadStream(filePath, "utf8");
    const rl = createInterface({ input: stream, crlfDelay: Infinity });
    const meta = { fileKey: basename(filePath), filePath, accountId, accountLabel };
    const parsed =
      family === "claude"
        ? await parseClaudeSessionLines(rl, meta, this.resolver)
        : await parseCodexSessionLines(rl, meta, this.resolver);

    this.fileCache.set(cacheKey, {
      mtimeMs: info.mtimeMs,
      size: info.size,
      turns: parsed.turns,
      cwdsById: parsed.cwdsById,
    });
    return parsed;
  }

  private async scanOpenCodexUsage(nowMs: number): Promise<TurnRecord[]> {
    const file = this.openCodexUsagePath ? resolve(this.openCodexUsagePath) : openCodexUsageLogPath();
    let info;
    try {
      info = await stat(file);
    } catch {
      this.ocxCache = null;
      return [];
    }
    if (!info.isFile() || info.size === 0) {
      this.ocxCache = null;
      return [];
    }
    if (this.ocxCache && this.ocxCache.file === file && this.ocxCache.mtimeMs === info.mtimeMs && this.ocxCache.size === info.size) {
      return this.ocxCache.turns;
    }

    const raw = await readFile(file, "utf8").catch(() => "");
    if (!raw.trim()) return [];
    const parsed = parseOpenCodexUsageJsonl(raw, { range: "all", nowMs });
    this.ocxCache = {
      file,
      mtimeMs: info.mtimeMs,
      size: info.size,
      turns: parsed.turns,
    };
    return parsed.turns;
  }
}
