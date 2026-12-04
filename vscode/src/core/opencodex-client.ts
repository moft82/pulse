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

export async function testAndListOpenCodexModels(url: string, apiKey?: string): Promise<OpenCodexModelItem[]> {
  const normalized = normalizeOpenCodexUrl(url);
  const res = await fetch(`${normalized.v1}/models`, {
    method: "GET",
    headers: buildHeaders(apiKey),
    signal: AbortSignal.timeout(8_000),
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
        signal: AbortSignal.timeout(6_000),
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

/** Scans local `~/.opencodex/usage.jsonl` with mtime+size caching. */
export class OpenCodexLogScanner {
  private cache: {
    file: string;
    range: OpenCodexRange;
    mtimeMs: number;
    size: number;
    turns: TurnRecord[];
    summary: OpenCodexTelemetrySummary;
  } | null = null;

  async scan(
    range: OpenCodexRange = "7d",
    filePath: string = openCodexUsageLogPath(),
  ): Promise<{ turns: TurnRecord[]; summary: OpenCodexTelemetrySummary } | null> {
    let info;
    try {
      info = await stat(filePath);
    } catch {
      return null;
    }
    if (!info.isFile() || info.size === 0) return null;

    if (
      this.cache &&
      this.cache.file === filePath &&
      this.cache.range === range &&
      this.cache.mtimeMs === info.mtimeMs &&
      this.cache.size === info.size
    ) {
      return { turns: this.cache.turns, summary: this.cache.summary };
    }

    const raw = await readFile(filePath, "utf8").catch(() => "");
    if (!raw.trim()) return null;

    const parsed = parseOpenCodexUsageJsonl(raw, { range });
    if (parsed.rawEntries === 0) return null;

    this.cache = {
      file: filePath,
      range,
      mtimeMs: info.mtimeMs,
      size: info.size,
      turns: parsed.turns,
      summary: parsed.summary,
    };
    return { turns: parsed.turns, summary: parsed.summary };
  }
}
