import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import type { Family } from "../../shared/model";
import {
  normalizeOpenCodexUrl,
  parseOpenCodexModelsResponse,
  parseOpenCodexUsageJsonl,
  parseOpenCodexUsageReportJson,
  type OpenCodexModelItem,
  type OpenCodexRange,
  type OpenCodexTelemetrySummary,
} from "../../shared/opencodex";
import {
  EditorActivityRecordSchema,
  TurnRecordSchema,
  type EditorActivityRecord,
  type TurnRecord,
} from "../../shared/time-model";
import {
  addTurnTokenUsage,
  createTurnTokenAccumulator,
  extractClaudeStepUsage,
  extractCodexTokenDelta,
  finalizeTurnTokens,
  type CodexCumulativeTotals,
  type TurnTokenAccumulator,
} from "../../shared/token-extract";
import {
  sanitizeProjectRoot,
  type LocalDashboardOrigin,
  type LocalDashboardSnapshot,
} from "./local-server";

const MIN_TURN_MS = 500;
const MAX_TURN_MS = 2 * 60 * 60_000;
const GIT_CACHE_TTL_MS = 5 * 60_000;
const GATEWAY_CACHE_TTL_MS = 30_000;
const DEFAULT_LOOKBACK_DAYS = 35;

export interface LocalScannerOptions {
  origin?: LocalDashboardOrigin;
  version?: string;
  claudeDirs?: readonly string[];
  codexDirs?: readonly string[];
  ledgerDirs?: readonly string[];
  editorActivityDirs?: readonly string[];
  opencodexUsagePath?: string;
  paseoRoot?: string;
  pulseVscodeHome?: string;
  lookbackDays?: number;
  opencodexUrl?: string;
  opencodexApiKey?: string;
  disableGateway?: boolean;
  gatewayExplicit?: boolean;
}

interface DiscoveredHome {
  family: "claude" | "codex";
  dir: string;
  accountId: string | null;
  accountLabel: string | null;
}

interface FileCacheEntry {
  mtimeMs: number;
  size: number;
  records: TurnRecord[];
}

interface EditorFileCacheEntry {
  mtimeMs: number;
  size: number;
  records: EditorActivityRecord[];
}

interface OpenCodexCacheEntry {
  file: string;
  mtimeMs: number;
  size: number;
  dayKey: string;
  rawEntries: number;
  turns: TurnRecord[];
  summariesByRange: Record<OpenCodexRange, OpenCodexTelemetrySummary>;
}

interface GatewayProbeState {
  checkedAtMs: number;
  url: string | null;
  connected: boolean;
  models: OpenCodexModelItem[];
  summary: OpenCodexTelemetrySummary | null;
  error: string | null;
}

interface ResolvedProject {
  projectId: string;
  projectName: string;
  projectRoot: string;
}

function stableId(seed: string): string {
  return createHash("sha256").update(seed).digest("hex").slice(0, 16);
}

function parseIsoMs(value: unknown): number | null {
  if (typeof value !== "string" || !value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function localDayKey(ms: number): string {
  return new Intl.DateTimeFormat("en-CA", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(ms));
}

function execFilePromise(
  command: string,
  args: readonly string[],
  options: { cwd: string; timeoutMs: number },
): Promise<{ code: number | null; stdout: string }> {
  return new Promise((resolvePromise) => {
    execFile(
      command,
      [...args],
      { cwd: options.cwd, timeout: options.timeoutMs, maxBuffer: 64 * 1024 },
      (err, stdout) => {
        if (err) {
          resolvePromise({ code: typeof (err as { code?: unknown }).code === "number" ? (err as { code: number }).code : 1, stdout: "" });
          return;
        }
        resolvePromise({ code: 0, stdout: String(stdout ?? "") });
      },
    );
  });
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
          // Ignore vanished files
        }
      }
    }
  };
  await walk(rootDir, 0);
  return results;
}

function resolveFromFallbackSlug(filePath: string): ResolvedProject {
  const normalized = filePath.replace(/\\/g, "/");
  const slugMatch = normalized.match(/(?:^|\/)(-[^/]+)\/[^/]+\.jsonl$/i);
  if (slugMatch?.[1]) {
    const slug = slugMatch[1];
    const trimmed = slug.replace(
      /^-(?:Users|home)-[^-]+-(?:Desktop|Documents|Projects|projects|workspace|work|code|src|dev|repos)-/i,
      "",
    );
    const name = (trimmed && trimmed !== slug ? trimmed : slug.replace(/^-+/, "")) || "unknown-project";
    const syntheticRoot = `/claude-slug/${slug}`;
    return {
      projectId: stableId(syntheticRoot).slice(0, 12),
      projectName: name,
      projectRoot: syntheticRoot,
    };
  }
  return { projectId: "unknown", projectName: "Unknown workspace", projectRoot: "unknown" };
}

class GitProjectResolver {
  private readonly cache = new Map<string, { at: number; value: ResolvedProject }>();

  async resolve(cwd: string | null | undefined, fallbackPath?: string): Promise<ResolvedProject> {
    if (!cwd?.trim()) {
      return fallbackPath ? resolveFromFallbackSlug(fallbackPath) : { projectId: "unknown", projectName: "Unknown workspace", projectRoot: "unknown" };
    }
    const normalized = resolve(cwd.trim());
    const cached = this.cache.get(normalized);
    if (cached && Date.now() - cached.at < GIT_CACHE_TTL_MS) return cached.value;

    let canonical = normalized;
    const res = await execFilePromise("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
      cwd: normalized,
      timeoutMs: 2_500,
    });
    if (res.code === 0) {
      const commonDir = res.stdout.trim();
      if (commonDir && basename(commonDir) === ".git") {
        canonical = dirname(commonDir);
      } else if (commonDir) {
        canonical = commonDir;
      }
    }

    const root = resolve(canonical);
    const value: ResolvedProject = {
      projectId: createHash("sha256").update(root).digest("hex").slice(0, 12),
      projectName: basename(root) || root,
      projectRoot: sanitizeProjectRoot(root),
    };
    this.cache.set(normalized, { at: Date.now(), value });
    return value;
  }
}

async function parseClaudeJsonl(
  raw: string,
  meta: { fileKey: string; filePath: string; accountId: string | null; accountLabel: string | null },
  resolver: GitProjectResolver,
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
      const proj = await resolver.resolve(sessionCwd, meta.filePath);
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

async function parseCodexJsonl(
  raw: string,
  meta: { fileKey: string; filePath: string; accountId: string | null; accountLabel: string | null },
  resolver: GitProjectResolver,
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
      const proj = await resolver.resolve(sessionCwd, meta.filePath);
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

async function readAccountsFromState(stateFile: string): Promise<DiscoveredHome[]> {
  const out: DiscoveredHome[] = [];
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(stateFile, "utf8"));
  } catch {
    return out;
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  const accounts = (raw as { accounts?: unknown }).accounts;
  if (!Array.isArray(accounts)) return out;
  for (const item of accounts) {
    if (!item || typeof item !== "object") continue;
    const acc = item as Record<string, unknown>;
    const family = acc.family;
    const home = typeof acc.home === "string" ? acc.home.trim() : "";
    if ((family === "claude" || family === "codex") && home) {
      out.push({
        family,
        dir: resolve(home),
        accountId: typeof acc.id === "string" ? acc.id : null,
        accountLabel: typeof acc.label === "string" ? acc.label : null,
      });
    }
  }
  return out;
}

function buildGatewayHeaders(apiKey?: string): Record<string, string> {
  const headers: Record<string, string> = { Accept: "application/json" };
  const key = (apiKey ?? "").trim();
  if (key) {
    headers.Authorization = `Bearer ${key}`;
    headers["x-opencodex-api-key"] = key;
  }
  return headers;
}

/**
 * Scans local AI session directories, Pulse ledgers, and OpenCodex logs on this machine
 * with mtime+size caching and Git worktree unification, without reading credentials or secrets.
 */
export class LocalTelemetryScanner {
  private readonly options: LocalScannerOptions;
  private readonly sessionCache = new Map<string, FileCacheEntry>();
  private readonly ledgerCache = new Map<string, FileCacheEntry>();
  private readonly editorCache = new Map<string, EditorFileCacheEntry>();
  private readonly gitResolver = new GitProjectResolver();
  private ocxCache: OpenCodexCacheEntry | null = null;
  private gatewayCache: GatewayProbeState | null = null;

  constructor(options: LocalScannerOptions = {}) {
    this.options = options;
  }

  private defaultPaseoRoot(): string {
    if (this.options.paseoRoot) return resolve(this.options.paseoRoot);
    return process.env.PASEO_HOME?.trim() ? resolve(process.env.PASEO_HOME.trim()) : join(homedir(), ".paseo");
  }

  private defaultPulseVscodeHome(): string {
    if (this.options.pulseVscodeHome) return resolve(this.options.pulseVscodeHome);
    return process.env.PULSE_HOME?.trim() ? resolve(process.env.PULSE_HOME.trim()) : join(homedir(), ".pulse-vscode");
  }

  private async discoverHomes(): Promise<{ claude: DiscoveredHome[]; codex: DiscoveredHome[]; paseoHomesDetected: number }> {
    const claudeMap = new Map<string, DiscoveredHome>();
    const codexMap = new Map<string, DiscoveredHome>();
    let paseoHomesDetected = 0;

    if (this.options.claudeDirs) {
      for (const dir of this.options.claudeDirs) {
        const resolved = resolve(dir);
        claudeMap.set(resolved, { family: "claude", dir: resolved, accountId: "claude-main", accountLabel: "Claude" });
      }
    } else {
      const mainClaude = process.env.CLAUDE_CONFIG_DIR?.trim()
        ? resolve(process.env.CLAUDE_CONFIG_DIR.trim())
        : join(homedir(), ".claude");
      claudeMap.set(mainClaude, { family: "claude", dir: mainClaude, accountId: "claude-main", accountLabel: "Claude CLI" });
    }

    if (this.options.codexDirs) {
      for (const dir of this.options.codexDirs) {
        const resolved = resolve(dir);
        codexMap.set(resolved, { family: "codex", dir: resolved, accountId: "codex-main", accountLabel: "Codex" });
      }
    } else {
      const mainCodex = process.env.CODEX_HOME?.trim()
        ? resolve(process.env.CODEX_HOME.trim())
        : join(homedir(), ".codex");
      codexMap.set(mainCodex, { family: "codex", dir: mainCodex, accountId: "codex-main", accountLabel: "Codex CLI" });
    }

    const paseoRoot = this.defaultPaseoRoot();
    const paseoSubDirs = ["paseo-pulse", "paseo-accounts-pro", "paseo-accounts"];
    const scanIsolatedStates = !this.options.claudeDirs || !this.options.codexDirs;

    for (const sub of paseoSubDirs) {
      const dir = join(paseoRoot, sub);
      try {
        if ((await stat(dir)).isDirectory()) paseoHomesDetected += 1;
      } catch {
        continue;
      }
      if (!scanIsolatedStates) continue;
      for (const acc of await readAccountsFromState(join(dir, "state.json"))) {
        if (acc.family === "claude" && !this.options.claudeDirs && !claudeMap.has(acc.dir)) claudeMap.set(acc.dir, acc);
        if (acc.family === "codex" && !this.options.codexDirs && !codexMap.has(acc.dir)) codexMap.set(acc.dir, acc);
      }
    }

    if (scanIsolatedStates) {
      const vscodeHome = this.defaultPulseVscodeHome();
      for (const acc of await readAccountsFromState(join(vscodeHome, "state.json"))) {
        if (acc.family === "claude" && !this.options.claudeDirs && !claudeMap.has(acc.dir)) claudeMap.set(acc.dir, acc);
        if (acc.family === "codex" && !this.options.codexDirs && !codexMap.has(acc.dir)) codexMap.set(acc.dir, acc);
      }
    }

    return {
      claude: [...claudeMap.values()],
      codex: [...codexMap.values()],
      paseoHomesDetected,
    };
  }

  private async scanSessionFile(file: string, home: DiscoveredHome): Promise<TurnRecord[]> {
    let info;
    try {
      info = await stat(file);
    } catch {
      return [];
    }
    const cacheKey = `${home.family}:${file}`;
    const cached = this.sessionCache.get(cacheKey);
    if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size) {
      return cached.records;
    }
    const raw = await readFile(file, "utf8").catch(() => "");
    const records =
      home.family === "claude"
        ? await parseClaudeJsonl(
            raw,
            { fileKey: basename(file), filePath: file, accountId: home.accountId, accountLabel: home.accountLabel },
            this.gitResolver,
          )
        : await parseCodexJsonl(
            raw,
            { fileKey: basename(file), filePath: file, accountId: home.accountId, accountLabel: home.accountLabel },
            this.gitResolver,
          );
    this.sessionCache.set(cacheKey, { mtimeMs: info.mtimeMs, size: info.size, records });
    return records;
  }

  private async scanLedgerDirs(): Promise<{ records: TurnRecord[]; ledgerFiles: number; vscodeLedgerDetected: boolean }> {
    const dirs: string[] = [];
    let vscodeLedgerDetected = false;

    if (this.options.ledgerDirs) {
      for (const d of this.options.ledgerDirs) dirs.push(resolve(d));
    } else {
      dirs.push(join(this.defaultPaseoRoot(), "paseo-pulse", "time-ledger"));
      dirs.push(join(this.defaultPulseVscodeHome(), "time-ledger"));
    }

    const out: TurnRecord[] = [];
    let ledgerFiles = 0;

    for (let idx = 0; idx < dirs.length; idx += 1) {
      const dir = dirs[idx]!;
      let names: string[];
      try {
        names = (await readdir(dir)).filter((n) => n.endsWith(".jsonl")).sort();
      } catch {
        continue;
      }
      if (!this.options.ledgerDirs && idx === 1 && names.length > 0) {
        vscodeLedgerDetected = true;
      }
      for (const name of names) {
        const file = join(dir, name);
        let info;
        try {
          info = await stat(file);
        } catch {
          continue;
        }
        ledgerFiles += 1;
        const cached = this.ledgerCache.get(file);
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
            if (res.success) {
              parsed.push({
                ...res.data,
                projectRoot: sanitizeProjectRoot(res.data.projectRoot),
              });
            }
          } catch {
            // Ignore malformed JSONL lines
          }
        }
        this.ledgerCache.set(file, { mtimeMs: info.mtimeMs, size: info.size, records: parsed });
        out.push(...parsed);
      }
    }

    return { records: out, ledgerFiles, vscodeLedgerDetected };
  }

  private async scanEditorActivityDirs(): Promise<{ records: EditorActivityRecord[]; editorFiles: number }> {
    const dirs: string[] = [];
    if (this.options.editorActivityDirs) {
      for (const d of this.options.editorActivityDirs) dirs.push(resolve(d));
    } else {
      dirs.push(join(this.defaultPulseVscodeHome(), "editor-activity"));
    }

    const out: EditorActivityRecord[] = [];
    let editorFiles = 0;

    for (const dir of dirs) {
      let names: string[];
      try {
        names = (await readdir(dir)).filter((n) => n.endsWith(".jsonl")).sort();
      } catch {
        continue;
      }
      for (const name of names) {
        const file = join(dir, name);
        let info;
        try {
          info = await stat(file);
        } catch {
          continue;
        }
        editorFiles += 1;
        const cached = this.editorCache.get(file);
        if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size) {
          out.push(...cached.records);
          continue;
        }
        const raw = await readFile(file, "utf8").catch(() => "");
        const parsed: EditorActivityRecord[] = [];
        for (const line of raw.split("\n")) {
          if (!line.trim()) continue;
          try {
            const res = EditorActivityRecordSchema.safeParse(JSON.parse(line));
            if (res.success) {
              parsed.push({
                ...res.data,
                projectRoot: sanitizeProjectRoot(res.data.projectRoot),
              });
            }
          } catch {
            // Ignore malformed JSONL lines
          }
        }
        this.editorCache.set(file, { mtimeMs: info.mtimeMs, size: info.size, records: parsed });
        out.push(...parsed);
      }
    }

    return { records: out, editorFiles };
  }

  private async scanOpenCodexLocal(): Promise<OpenCodexCacheEntry | null> {
    const ocxHome = process.env.OPENCODEX_HOME?.trim() ? resolve(process.env.OPENCODEX_HOME.trim()) : join(homedir(), ".opencodex");
    const file = this.options.opencodexUsagePath ? resolve(this.options.opencodexUsagePath) : join(ocxHome, "usage.jsonl");

    let info;
    try {
      info = await stat(file);
    } catch {
      this.ocxCache = null;
      return null;
    }
    if (!info.isFile() || info.size === 0) {
      this.ocxCache = null;
      return null;
    }

    const nowMs = Date.now();
    const dayKey = localDayKey(nowMs);
    if (
      this.ocxCache &&
      this.ocxCache.file === file &&
      this.ocxCache.mtimeMs === info.mtimeMs &&
      this.ocxCache.size === info.size &&
      this.ocxCache.dayKey === dayKey
    ) {
      return this.ocxCache;
    }

    const raw = await readFile(file, "utf8").catch(() => "");
    if (!raw.trim()) return null;

    const allParsed = parseOpenCodexUsageJsonl(raw, { range: "all", nowMs });
    if (allParsed.rawEntries === 0) return null;

    const entry: OpenCodexCacheEntry = {
      file,
      mtimeMs: info.mtimeMs,
      size: info.size,
      dayKey,
      rawEntries: allParsed.rawEntries,
      turns: allParsed.turns,
      summariesByRange: {
        today: parseOpenCodexUsageJsonl(raw, { range: "today", nowMs }).summary,
        "7d": parseOpenCodexUsageJsonl(raw, { range: "7d", nowMs }).summary,
        "30d": parseOpenCodexUsageJsonl(raw, { range: "30d", nowMs }).summary,
        all: allParsed.summary,
      },
    };
    this.ocxCache = entry;
    return entry;
  }

  private async probeGateway(): Promise<GatewayProbeState> {
    if (this.options.disableGateway) {
      return { checkedAtMs: Date.now(), url: null, connected: false, models: [], summary: null, error: null };
    }
    const rawUrl = (this.options.opencodexUrl ?? process.env.OPENCODEX_URL ?? "http://127.0.0.1:10100").trim();
    const apiKey = (this.options.opencodexApiKey ?? process.env.OPENCODEX_API_KEY ?? "").trim();
    const explicit = Boolean(this.options.gatewayExplicit || this.options.opencodexUrl || process.env.OPENCODEX_URL);

    if (this.gatewayCache && this.gatewayCache.url === rawUrl && Date.now() - this.gatewayCache.checkedAtMs < GATEWAY_CACHE_TTL_MS) {
      return this.gatewayCache;
    }

    let normalized: { root: string; v1: string };
    try {
      normalized = normalizeOpenCodexUrl(rawUrl);
    } catch (err) {
      const state: GatewayProbeState = {
        checkedAtMs: Date.now(),
        url: rawUrl || null,
        connected: false,
        models: [],
        summary: null,
        error: explicit ? (err instanceof Error ? err.message : String(err)) : null,
      };
      this.gatewayCache = state;
      return state;
    }

    const headers = buildGatewayHeaders(apiKey);
    try {
      const modelsRes = await fetch(`${normalized.v1}/models`, {
        method: "GET",
        headers,
        redirect: "error",
        signal: AbortSignal.timeout(2_500),
      });
      if (modelsRes.type === "opaqueredirect" || (modelsRes.status >= 300 && modelsRes.status < 400)) {
        throw new Error(`OpenCodex gateway redirect rejected to protect credentials (HTTP ${modelsRes.status})`);
      }
      if (!modelsRes.ok) {
        throw new Error(`OpenCodex gateway returned HTTP ${modelsRes.status}`);
      }
      const modelsJson = await modelsRes.json().catch(() => ({}));
      const models = parseOpenCodexModelsResponse(modelsJson);

      let summary: OpenCodexTelemetrySummary | null = null;
      for (const endpoint of [`${normalized.v1}/usage?range=7d`, `${normalized.root}/api/usage?range=7d`]) {
        try {
          const uRes = await fetch(endpoint, {
            method: "GET",
            headers,
            redirect: "error",
            signal: AbortSignal.timeout(2_500),
          });
          if (uRes.type === "opaqueredirect" || (uRes.status >= 300 && uRes.status < 400)) break;
          if (!uRes.ok) continue;
          const uJson = await uRes.json().catch(() => null);
          const parsed = parseOpenCodexUsageReportJson(uJson, "gateway-api");
          if (parsed) {
            summary = parsed;
            break;
          }
        } catch (uErr) {
          const uMsg = uErr instanceof Error ? `${uErr.message} ${uErr.cause instanceof Error ? uErr.cause.message : ""}` : String(uErr);
          if (/redirect/i.test(uMsg)) break;
          // Try next endpoint
        }
      }

      const state: GatewayProbeState = {
        checkedAtMs: Date.now(),
        url: normalized.root,
        connected: true,
        models,
        summary,
        error: null,
      };
      this.gatewayCache = state;
      return state;
    } catch (err) {
      const state: GatewayProbeState = {
        checkedAtMs: Date.now(),
        url: normalized.root,
        connected: false,
        models: [],
        summary: null,
        error: explicit ? (err instanceof Error ? err.message : String(err)) : null,
      };
      this.gatewayCache = state;
      return state;
    }
  }

  async scan(): Promise<LocalDashboardSnapshot> {
    const lookbackDays = this.options.lookbackDays ?? DEFAULT_LOOKBACK_DAYS;
    const minMtimeMs = Date.now() - lookbackDays * 86_400_000;

    const [homes, ledgerRes, editorRes, ocxLocal, gateway] = await Promise.all([
      this.discoverHomes(),
      this.scanLedgerDirs(),
      this.scanEditorActivityDirs(),
      this.scanOpenCodexLocal(),
      this.probeGateway(),
    ]);

    const dedup = new Map<string, TurnRecord>();
    const cliIntervals: Array<{ family: Family; startedAtMs: number; endedAtMs: number }> = [];
    let claudeFiles = 0;
    let codexFiles = 0;

    for (const home of homes.claude) {
      const scanRoot = this.options.claudeDirs ? home.dir : join(home.dir, "projects");
      const files = await listJsonlRecursive(scanRoot, minMtimeMs);
      claudeFiles += files.length;
      for (const file of files) {
        const recs = await this.scanSessionFile(file, home);
        for (const r of recs) {
          if (!dedup.has(r.id)) {
            dedup.set(r.id, r);
            cliIntervals.push({ family: r.family, startedAtMs: r.startedAtMs, endedAtMs: r.endedAtMs });
          }
        }
      }
    }

    for (const home of homes.codex) {
      const scanRoot = this.options.codexDirs ? home.dir : join(home.dir, "sessions");
      const files = await listJsonlRecursive(scanRoot, minMtimeMs);
      codexFiles += files.length;
      for (const file of files) {
        const recs = await this.scanSessionFile(file, home);
        for (const r of recs) {
          if (!dedup.has(r.id)) {
            dedup.set(r.id, r);
            cliIntervals.push({ family: r.family, startedAtMs: r.startedAtMs, endedAtMs: r.endedAtMs });
          }
        }
      }
    }

    for (const r of ledgerRes.records) {
      if (!dedup.has(r.id)) dedup.set(r.id, r);
    }

    if (ocxLocal) {
      for (const t of ocxLocal.turns) {
        if (t.endedAtMs < minMtimeMs) continue;
        const overlapsCli = cliIntervals.some(
          (c) => c.family === t.family && t.startedAtMs <= c.endedAtMs + 5_000 && t.endedAtMs >= c.startedAtMs - 5_000,
        );
        if (!overlapsCli && !dedup.has(t.id)) {
          dedup.set(t.id, t);
        }
      }
    }

    const emptyRanges: Record<OpenCodexRange, OpenCodexTelemetrySummary | null> = {
      today: ocxLocal?.summariesByRange.today ?? null,
      "7d": ocxLocal?.summariesByRange["7d"] ?? null,
      "30d": ocxLocal?.summariesByRange["30d"] ?? null,
      all: ocxLocal?.summariesByRange.all ?? null,
    };

    const records = [...dedup.values()].sort((a, b) => a.startedAtMs - b.startedAtMs);
    const editorDedup = new Map<string, EditorActivityRecord>();
    for (const er of editorRes.records) {
      if (!editorDedup.has(er.id)) editorDedup.set(er.id, er);
    }
    const editorRecords = [...editorDedup.values()].sort((a, b) => a.startedAtMs - b.startedAtMs);

    return {
      mode: "local-server",
      origin: this.options.origin ?? "cli",
      version: this.options.version ?? "0.3.0",
      generatedAt: new Date().toISOString(),
      sources: {
        claudeFiles,
        codexFiles,
        ledgerFiles: ledgerRes.ledgerFiles,
        editorFiles: editorRes.editorFiles,
        opencodexEntries: ocxLocal?.rawEntries ?? 0,
        opencodexGatewayUrl: gateway.url,
        opencodexGatewayConnected: gateway.connected,
        paseoHomesDetected: homes.paseoHomesDetected,
        vscodeLedgerDetected: ledgerRes.vscodeLedgerDetected,
      },
      records,
      editorRecords,
      openCodex: {
        summary: gateway.summary ?? emptyRanges["7d"],
        summariesByRange: emptyRanges,
        models: gateway.models,
        gatewayUrl: gateway.url,
        gatewayConnected: gateway.connected,
        gatewayError: gateway.error,
      },
    };
  }
}
