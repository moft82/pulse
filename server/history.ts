import { join } from "node:path";
import type { Usage, UsageWindow } from "../shared/model";
import { readJson, writeJsonAtomic } from "./json-file";
import { dataDir } from "./paths";

export type Sample = [number, number];
export type History = Record<string, Record<string, Sample[]>>;

const KEEP_MS = 8 * 24 * 60 * 60_000;
const SPACING_MS = 10 * 60_000;
const RESET_DROP = 15;
const TREND_MS = 24 * 60 * 60_000;

export function record(history: History, accountId: string, usage: Usage, now: number = Date.now()): boolean {
  let changed = false;
  const windows = (history[accountId] ??= {});
  for (const window of usage.windows) {
    const samples = (windows[window.id] ??= []);
    const last = samples.at(-1);
    if (last && now - last[0] < SPACING_MS && Math.abs(last[1] - window.usedPercent) < 1) continue;
    samples.push([now, Math.round(window.usedPercent * 10) / 10]);
    while (samples.length > 0 && now - samples[0]![0] > KEEP_MS) samples.shift();
    changed = true;
  }
  return changed;
}

export function currentCycle(samples: readonly Sample[]): Sample[] {
  let start = 0;
  for (let index = 1; index < samples.length; index += 1) {
    if (samples[index - 1]![1] - samples[index]![1] >= RESET_DROP) start = index;
  }
  return samples.slice(start);
}

export interface Forecast {
  windowId: string;
  windowLabel: string;
  runsOutAt: string | null;
  resetsAt: string | null;
}

export function windowLength(window: UsageWindow): number | null {
  const name = `${window.id} ${window.label}`;
  if (/five|5h|5-hour|session/i.test(name)) return 5 * 60 * 60_000;
  if (/week|seven|7d/i.test(name)) return 7 * 24 * 60 * 60_000;
  if (/month/i.test(name)) return 30 * 24 * 60 * 60_000;
  return null;
}

export function forecastWindow(window: UsageWindow, samples: readonly Sample[], now: number = Date.now()): Forecast | null {
  if (window.usedPercent >= 100) return null;
  const recent = currentCycle(samples).filter(([at]) => now - at <= TREND_MS);
  if (recent.length < 3 || recent.at(-1)![0] - recent[0]![0] < 60 * 60_000) return averagePace(window, now);
  const n = recent.length;
  const meanT = recent.reduce((sum, [t]) => sum + t, 0) / n;
  const meanU = recent.reduce((sum, [, u]) => sum + u, 0) / n;
  let numerator = 0;
  let denominator = 0;
  for (const [t, u] of recent) {
    numerator += (t - meanT) * (u - meanU);
    denominator += (t - meanT) ** 2;
  }
  const slope = denominator > 0 ? numerator / denominator : 0;
  if (slope <= 0) return null;
  const at = now + Math.max(0, 100 - window.usedPercent) / slope;
  const resets = window.resetsAt ? Date.parse(window.resetsAt) : Number.NaN;
  return {
    windowId: window.id,
    windowLabel: window.label,
    runsOutAt: Number.isFinite(resets) && at >= resets ? null : new Date(at).toISOString(),
    resetsAt: window.resetsAt,
  };
}

function averagePace(window: UsageWindow, now: number): Forecast | null {
  const length = windowLength(window);
  const resets = window.resetsAt ? Date.parse(window.resetsAt) : Number.NaN;
  if (!length || !Number.isFinite(resets)) return null;
  const elapsed = now - (resets - length);
  if (elapsed < Math.min(length / 10, 60 * 60_000) || window.usedPercent <= 0) return null;
  const at = now + ((100 - window.usedPercent) * elapsed) / window.usedPercent;
  return { windowId: window.id, windowLabel: window.label, runsOutAt: at >= resets ? null : new Date(at).toISOString(), resetsAt: window.resetsAt };
}

export function accountForecast(usage: Usage | undefined, windows: Record<string, Sample[]> | undefined, now: number = Date.now()): Forecast | null {
  if (!usage || !windows) return null;
  const forecasts = usage.windows
    .map((window) => forecastWindow(window, windows[window.id] ?? [], now))
    .filter((forecast): forecast is Forecast => forecast !== null);
  const running = forecasts.filter((forecast) => forecast.runsOutAt).sort((a, b) => Date.parse(a.runsOutAt!) - Date.parse(b.runsOutAt!));
  if (running[0]) return running[0];
  const long = forecasts.find((forecast) => /week|seven|month/i.test(`${forecast.windowId} ${forecast.windowLabel}`));
  return long ?? forecasts[0] ?? null;
}

export function trend(samples: readonly Sample[] | undefined, points = 42, now: number = Date.now()): Array<number | null> {
  const span = 7 * 24 * 60 * 60_000;
  const bucket = span / points;
  const out: Array<number | null> = new Array(points).fill(null);
  for (const [at, used] of samples ?? []) {
    const index = Math.floor((at - (now - span)) / bucket);
    if (index >= 0 && index < points) out[index] = Math.max(out[index] ?? 0, used);
  }
  return out;
}

export function hostWhen(at: string | null, now: number = Date.now(), timeZone?: string): string | null {
  const time = at ? Date.parse(at) : Number.NaN;
  if (!Number.isFinite(time)) return null;
  const options: Intl.DateTimeFormatOptions =
    time - now < 6 * 24 * 60 * 60_000
      ? { weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone }
      : { month: "short", day: "numeric", timeZone };
  return new Intl.DateTimeFormat("en-GB", options).format(new Date(time)).replace(",", "");
}

export function hostTimeZone(now: number = Date.now()): { name: string; offsetMinutes: number } {
  const id = Intl.DateTimeFormat().resolvedOptions().timeZone ?? "UTC";
  return { name: id.split("/").pop()?.replace(/_/g, " ") ?? id, offsetMinutes: -new Date(now).getTimezoneOffset() };
}

const historyPath = () => join(dataDir(), "usage-history.json");

export async function loadHistory(): Promise<History> {
  const saved = await readJson(historyPath()).catch(() => undefined);
  return saved && typeof saved === "object" ? (saved as History) : {};
}

export async function saveHistory(history: History): Promise<void> {
  await writeJsonAtomic(historyPath(), history);
}
