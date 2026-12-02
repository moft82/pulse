import type { AccountView, ExtraUsage, UsageWindow } from "./model";

export function formatResetIn(resetsAt: string | null, now: number = Date.now()): string | null {
  if (!resetsAt) return null;
  const at = Date.parse(resetsAt);
  if (!Number.isFinite(at)) return null;
  const minutes = Math.round((at - now) / 60_000);
  if (minutes <= 0) return "now";
  if (minutes < 60) return `in ${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    const rest = minutes % 60;
    return rest === 0 ? `in ${hours}h` : `in ${hours}h ${rest}m`;
  }
  const days = Math.floor(hours / 24);
  const restHours = hours % 24;
  return restHours === 0 ? `in ${days}d` : `in ${days}d ${restHours}h`;
}

export function formatPercent(value: number): string {
  return `${Math.round(Math.min(100, Math.max(0, value)))}%`;
}

export function peakUsage(windows: readonly UsageWindow[]): UsageWindow | null {
  let peak: UsageWindow | null = null;
  for (const limit of windows) {
    if (!peak || limit.usedPercent > peak.usedPercent) peak = limit;
  }
  return peak;
}

const PLAN_LABELS: Record<string, string> = {
  max: "Max",
  ultra: "Ultra",
  pro: "Pro",
  prolite: "Pro Lite",
  team: "Team",
  enterprise: "Enterprise",
  plus: "Plus",
  go: "Go",
  business: "Business",
  supergrok: "SuperGrok",
  premium: "Premium",
  free: "Free",
};

export function formatPlan(plan: string | null): string | null {
  if (!plan) return null;
  const key = plan.toLowerCase();
  return PLAN_LABELS[key] ?? plan.charAt(0).toUpperCase() + plan.slice(1);
}

export function shortLabel(account: Pick<AccountView, "label">, max = 18): string {
  const label = account.label.trim();
  return label.length <= max ? label : `${label.slice(0, max - 1)}…`;
}

export function accountSubtitle(account: Pick<AccountView, "email" | "organization">): string | null {
  const organization = account.organization?.trim() || null;
  const telling =
    organization && organization.toLowerCase() !== account.email?.toLowerCase() && !/'s organi[sz]ation$/i.test(organization)
      ? organization
      : null;
  return [account.email, telling].filter(Boolean).join(" · ") || null;
}

export function formatAge(at: string, now: number = Date.now()): string {
  const minutes = Math.floor((now - Date.parse(at)) / 60_000);
  if (!Number.isFinite(minutes) || minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours}h ago` : `${Math.round(hours / 24)}d ago`;
}

export function usageSummary(account: AccountView, now: number = Date.now()): string | null {
  if (account.status === "disabled") return "Disabled for now";
  if (account.status === "limited") {
    const reset = formatResetIn(account.limitedUntil, now);
    return reset ? `Limit reached · resets ${reset}` : "Limit reached";
  }
  const peak = account.usage ? peakUsage(account.usage.windows) : null;
  if (!peak) return null;
  const reset = formatResetIn(peak.resetsAt, now);
  const base = `${formatPercent(peak.usedPercent)} of ${peak.label.toLowerCase()} used`;
  return reset ? `${base} · resets ${reset}` : base;
}

export function roomLeft(account: Pick<AccountView, "status" | "usage">): number | null {
  if (account.status === "limited") return 0;
  if (account.status !== "ready") return null;
  const peak = account.usage ? peakUsage(account.usage.windows) : null;
  return peak ? Math.max(0, 100 - peak.usedPercent) : null;
}

export type RoomTone = "room" | "low" | "out" | "off" | "unknown";

export function roomTone(account: Pick<AccountView, "status" | "usage">): RoomTone {
  if (account.status === "signed_out" || account.status === "disabled") return "off";
  const left = roomLeft(account);
  if (left === null) return "unknown";
  return left <= 5 ? "out" : left < 30 ? "low" : "room";
}

export function nextRefill(account: Pick<AccountView, "status" | "usage" | "limitedUntil">, now: number = Date.now()): string | null {
  if (account.status === "limited") return formatResetIn(account.limitedUntil, now);
  const peak = account.usage ? peakUsage(account.usage.windows) : null;
  return peak ? formatResetIn(peak.resetsAt, now) : null;
}

export function usedOf(account: Pick<AccountView, "status" | "usage">): number | null {
  const left = roomLeft(account);
  return left === null ? null : 100 - left;
}

export function folderName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

export function formatExtra(extra: ExtraUsage): string {
  const money = (minor: number) => {
    const value = minor / 10 ** extra.exponent;
    try {
      return value.toLocaleString("en-US", { style: "currency", currency: extra.currency });
    } catch {
      return `${value.toFixed(extra.exponent)} ${extra.currency}`;
    }
  };
  return `${money(Math.max(0, extra.limitMinor - extra.usedMinor))} of ${money(extra.limitMinor)} left`;
}

/** Human-friendly duration: "0m", "45s", "12m", "2h 15m", "14h 03m". */
export function formatDurationMs(ms: number): string {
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
export function formatHms(ms: number): string {
  const totalSeconds = Math.max(0, Math.round(ms / 1_000));
  const hours = Math.floor(totalSeconds / 3_600);
  const minutes = Math.floor((totalSeconds % 3_600) / 60);
  const seconds = totalSeconds % 60;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}
