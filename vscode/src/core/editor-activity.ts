import { randomUUID } from "node:crypto";
import { appendFile, mkdir, readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { EditorActivityRecordSchema, type EditorActivityRecord } from "../../../shared/time-model";
import { editorActivityDir } from "./paths";

const DEFAULT_IDLE_TIMEOUT_MS = 120_000;
const DEFAULT_MIN_DURATION_MS = 1_000;
const DEFAULT_MAX_CHUNK_MS = 5 * 60_000;

export interface EditorEventInput {
  projectId: string;
  projectName: string;
  projectRoot: string;
  editor: string;
  language: string;
  nowMs?: number;
}

interface ActiveEditorSession {
  projectId: string;
  projectName: string;
  projectRoot: string;
  editor: string;
  language: string;
  startedAtMs: number;
  lastEventMs: number;
  eventCount: number;
}

export function normalizeEditorAppName(appName: string): string {
  const lower = appName.toLowerCase();
  if (lower.includes("cursor")) return "cursor";
  if (lower.includes("windsurf")) return "windsurf";
  if (lower.includes("antigravity")) return "antigravity";
  return "vscode";
}

function localMonthKey(ms: number, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
  }).formatToParts(new Date(ms));
  const y = parts.find((p) => p.type === "year")?.value ?? "1970";
  const m = parts.find((p) => p.type === "month")?.value ?? "01";
  return `${y}-${m}`;
}

/**
 * Privacy-safe WakaTime-style heartbeat sessionizer that merges nearby editor
 * events within `idleTimeoutMs` into deduplicated coding segments without ever
 * inspecting keystrokes, filenames, or buffer contents.
 */
export class EditorActivitySessionizer {
  private idleTimeoutMs: number;
  private readonly minDurationMs: number;
  private readonly maxChunkMs: number;
  private current: ActiveEditorSession | null = null;

  constructor(options: { idleTimeoutMs?: number; minDurationMs?: number; maxChunkMs?: number } = {}) {
    this.idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
    this.minDurationMs = options.minDurationMs ?? DEFAULT_MIN_DURATION_MS;
    this.maxChunkMs = options.maxChunkMs ?? DEFAULT_MAX_CHUNK_MS;
  }

  setIdleTimeoutMs(ms: number): void {
    if (Number.isFinite(ms) && ms >= 10_000) {
      this.idleTimeoutMs = Math.round(ms);
    }
  }

  private buildRecord(s: ActiveEditorSession, endMs: number): EditorActivityRecord | null {
    const durationMs = endMs - s.startedAtMs;
    if (durationMs < this.minDurationMs) return null;
    return {
      id: `edit-${randomUUID().slice(0, 12)}`,
      projectId: s.projectId,
      projectName: s.projectName,
      projectRoot: s.projectRoot,
      editor: s.editor,
      language: s.language || "plaintext",
      startedAtMs: s.startedAtMs,
      endedAtMs: endMs,
      durationMs,
      eventCount: s.eventCount,
    };
  }

  recordEvent(input: EditorEventInput): EditorActivityRecord[] {
    const nowMs = input.nowMs ?? Date.now();
    const language = (input.language || "plaintext").trim().toLowerCase() || "plaintext";
    const flushed: EditorActivityRecord[] = [];

    if (this.current) {
      const cur = this.current;
      const gapMs = nowMs - cur.lastEventMs;
      const spanMs = nowMs - cur.startedAtMs;
      const sameBucket =
        cur.projectId === input.projectId &&
        cur.language === language &&
        gapMs >= 0 &&
        gapMs <= this.idleTimeoutMs;

      if (sameBucket && spanMs < this.maxChunkMs) {
        cur.lastEventMs = nowMs;
        cur.eventCount += 1;
        return flushed;
      }

      const rec = this.buildRecord(cur, cur.lastEventMs);
      if (rec) flushed.push(rec);

      if (sameBucket && spanMs >= this.maxChunkMs) {
        // Carry continuity cleanly across the 5-minute checkpoint boundary.
        this.current = {
          projectId: input.projectId,
          projectName: input.projectName,
          projectRoot: input.projectRoot,
          editor: input.editor,
          language,
          startedAtMs: cur.lastEventMs,
          lastEventMs: nowMs,
          eventCount: 1,
        };
        return flushed;
      }
      this.current = null;
    }

    this.current = {
      projectId: input.projectId,
      projectName: input.projectName,
      projectRoot: input.projectRoot,
      editor: input.editor,
      language,
      startedAtMs: nowMs,
      lastEventMs: nowMs,
      eventCount: 1,
    };
    return flushed;
  }

  flushIfIdle(nowMs: number = Date.now()): EditorActivityRecord[] {
    if (!this.current) return [];
    const cur = this.current;
    if (nowMs - cur.lastEventMs <= this.idleTimeoutMs && nowMs - cur.startedAtMs < this.maxChunkMs) {
      return [];
    }
    this.current = null;
    const rec = this.buildRecord(cur, cur.lastEventMs);
    return rec ? [rec] : [];
  }

  flushAll(): EditorActivityRecord[] {
    if (!this.current) return [];
    const cur = this.current;
    this.current = null;
    const rec = this.buildRecord(cur, cur.lastEventMs);
    return rec ? [rec] : [];
  }

  peekInFlight(nowMs: number = Date.now()): EditorActivityRecord | null {
    if (!this.current) return null;
    if (nowMs - this.current.lastEventMs > this.idleTimeoutMs) return null;
    return this.buildRecord(this.current, this.current.lastEventMs);
  }
}

/** Local monthly JSONL ledger for keyboard/editor activity segments (`0700`/`0600`). */
export class EditorActivityLedger {
  private readonly dirFn: () => string;
  private readonly cache = new Map<string, { mtimeMs: number; size: number; records: EditorActivityRecord[] }>();
  public lastFileCount = 0;

  constructor(dirFn: () => string = editorActivityDir) {
    this.dirFn = dirFn;
  }

  async append(record: EditorActivityRecord): Promise<void> {
    const dir = this.dirFn();
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone ?? "UTC";
    const file = join(dir, `${localMonthKey(record.endedAtMs, tz)}.jsonl`);
    await appendFile(file, `${JSON.stringify(record)}\n`, { encoding: "utf8", mode: 0o600 });
    this.cache.delete(file);
  }

  async loadAll(): Promise<EditorActivityRecord[]> {
    const dir = this.dirFn();
    let names: string[];
    try {
      names = (await readdir(dir)).filter((n) => n.endsWith(".jsonl")).sort();
    } catch {
      this.lastFileCount = 0;
      return [];
    }
    this.lastFileCount = names.length;
    const out: EditorActivityRecord[] = [];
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
      const parsed: EditorActivityRecord[] = [];
      for (const line of raw.split("\n")) {
        if (!line.trim()) continue;
        try {
          const res = EditorActivityRecordSchema.safeParse(JSON.parse(line));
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
