import { join } from "node:path";
import { UsageSchema, type Usage } from "../shared/model";
import { readJson, writeJsonAtomic } from "./json-file";
import { dataDir } from "./paths";

const MATCH_MS = 20 * 60_000;

export function retryDelayMs(retryAfter: string | null, now: number = Date.now()): number {
  const fallback = 2 * 60_000;
  if (!retryAfter) return fallback;
  const seconds = Number(retryAfter);
  const ms = Number.isFinite(seconds) ? seconds * 1_000 : Date.parse(retryAfter) - now;
  if (!Number.isFinite(ms)) return fallback;
  return Math.min(30 * 60_000, Math.max(30_000, ms));
}

export function showLimit(usage: Usage, resetsAt: string | null): Usage {
  const at = resetsAt ? Date.parse(resetsAt) : Number.NaN;
  if (!Number.isFinite(at)) return usage;
  let match = -1;
  for (const [index, window] of usage.windows.entries()) {
    if (!window.resetsAt || Math.abs(Date.parse(window.resetsAt) - at) > MATCH_MS) continue;
    if (match < 0 || window.usedPercent > (usage.windows[match]?.usedPercent ?? 0)) match = index;
  }
  if (match < 0) return usage;
  return {
    ...usage,
    windows: usage.windows.map((window, index) => (index === match ? { ...window, usedPercent: Math.max(100, window.usedPercent) } : window)),
  };
}

export function mergeUsage(previous: Usage | undefined, next: Usage): Usage {
  if (!previous || previous.windows.length === 0) return next;
  if (next.windows.length === 0) return { ...previous, error: next.error };
  if (next.cached && Date.parse(next.fetchedAt) <= Date.parse(previous.fetchedAt)) return previous;
  return next.cached && !next.extra && previous.extra ? { ...next, extra: previous.extra } : next;
}

function usagePath(): string {
  return join(dataDir(), "usage.json");
}

export async function loadReadings(): Promise<Map<string, Usage>> {
  const readings = new Map<string, Usage>();
  const saved = await readJson(usagePath()).catch(() => undefined);
  if (!saved || typeof saved !== "object") return readings;
  for (const [accountId, value] of Object.entries(saved)) {
    const parsed = UsageSchema.safeParse(value);
    if (parsed.success) readings.set(accountId, parsed.data);
  }
  return readings;
}

export function saveReadings(readings: ReadonlyMap<string, Usage>): Promise<void> {
  return writeJsonAtomic(usagePath(), Object.fromEntries(readings));
}
