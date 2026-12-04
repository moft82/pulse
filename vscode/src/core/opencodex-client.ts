import { readFile, stat } from "node:fs/promises";
import {
  normalizeOpenCodexUrl,
  parseOpenCodexModelsResponse,
  parseOpenCodexUsageJsonl,
  parseOpenCodexUsageReportJson,
  type OpenCodexModelItem,
  type OpenCodexRange,
  type OpenCodexTelemetrySummary,
} from "../../../shared/opencodex";
import type { TurnRecord } from "../../../shared/time-model";
import { openCodexUsageLogPath } from "./paths";

function buildHeaders(apiKey?: string): Record<string, string> {
  const headers: Record<string, string> = { Accept: "application/json" };
  const key = (apiKey ?? "").trim();
  if (key) {
    headers.Authorization = `Bearer ${key}`;
    headers["x-opencodex-api-key"] = key;
  }
  return headers;
}

export async function testAndListOpenCodexModels(
  url: string,
  apiKey?: string,
  timeoutMs = 8_000,
): Promise<OpenCodexModelItem[]> {
  const normalized = normalizeOpenCodexUrl(url);
  const res = await fetch(`${normalized.v1}/models`, {
    method: "GET",
    headers: buildHeaders(apiKey),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`OpenCodex gateway returned HTTP ${res.status}`);
  }
  const data = await res.json().catch(() => ({}));
  return parseOpenCodexModelsResponse(data);
}

export async function fetchOpenCodexUsage(
  url: string,
  apiKey: string | undefined,
  range: OpenCodexRange = "7d",
  timeoutMs = 6_000,
): Promise<OpenCodexTelemetrySummary | null> {
  let normalized: { root: string; v1: string };
  try {
    normalized = normalizeOpenCodexUrl(url);
  } catch {
    return null;
  }
  const candidates = [
    `${normalized.v1}/usage?range=${encodeURIComponent(range)}`,
    `${normalized.root}/api/usage?range=${encodeURIComponent(range)}`,
  ];
  for (const endpoint of candidates) {
    try {
      const res = await fetch(endpoint, {
        method: "GET",
        headers: buildHeaders(apiKey),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) continue;
      const body = await res.json().catch(() => null);
      const parsed = parseOpenCodexUsageReportJson(body, "gateway-api");
      if (parsed) return parsed;
    } catch {
      // Ignore unreachable endpoint
    }
  }
  return null;
}

interface CachedOpenCodexScan {
  file: string;
  range: OpenCodexRange;
  mtimeMs: number;
  size: number;
  dayKey: string;
  rawEntries: number;
  turns: TurnRecord[];
  summary: OpenCodexTelemetrySummary;
}

/** Scans local `~/.opencodex/usage.jsonl` with mtime+size+range caching. */
export class OpenCodexLogScanner {
  private readonly cache = new Map<string, CachedOpenCodexScan>();

  async scan(
    range: OpenCodexRange = "7d",
    filePath: string = openCodexUsageLogPath(),
  ): Promise<{ turns: TurnRecord[]; summary: OpenCodexTelemetrySummary; rawEntries: number } | null> {
    let info;
    try {
      info = await stat(filePath);
    } catch {
      return null;
    }
    if (!info.isFile() || info.size === 0) return null;

    const nowMs = Date.now();
    const dayKey = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit" }).format(
      new Date(nowMs),
    );
    const cacheKey = `${filePath}:${range}`;
    const hit = this.cache.get(cacheKey);
    if (hit && hit.mtimeMs === info.mtimeMs && hit.size === info.size && hit.dayKey === dayKey) {
      return { turns: hit.turns, summary: hit.summary, rawEntries: hit.rawEntries };
    }

    const raw = await readFile(filePath, "utf8").catch(() => "");
    if (!raw.trim()) return null;

    const parsed = parseOpenCodexUsageJsonl(raw, { range, nowMs });
    if (parsed.rawEntries === 0) return null;

    this.cache.set(cacheKey, {
      file: filePath,
      range,
      mtimeMs: info.mtimeMs,
      size: info.size,
      dayKey,
      rawEntries: parsed.rawEntries,
      turns: parsed.turns,
      summary: parsed.summary,
    });
    return { turns: parsed.turns, summary: parsed.summary, rawEntries: parsed.rawEntries };
  }
}
