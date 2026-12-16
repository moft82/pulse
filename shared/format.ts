import type { AccountView, ExtraUsage, HostInfo, UsageWindow } from "./model";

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

export interface HostIdentityDisplay {
  primary: string;
  meta: string | null;
  full: string;
}

const PLATFORM_LABEL: Record<HostInfo["platform"], string | null> = {
  darwin: "macOS",
  linux: "Linux",
  win32: "Windows",
  other: null,
};

function normalizeHostToken(value: string): string {
  return value
    .replace(/\.local$/i, "")
    .toLowerCase()
    .replace(/[^a-z0-9가-힣ㄱ-ㅎㅏ-ㅣ\u3040-\u30ff\u4e00-\u9fff]+/g, "");
}

/** Formats Paseo host label plus server hostname/OS into a deduplicated display pair. */
export function formatHostIdentity(input: {
  hostLabel?: string | null;
  hostInfo?: HostInfo | null;
}): HostIdentityDisplay {
  const cleanLabel = input.hostLabel?.trim() || null;
  const cleanHostname = input.hostInfo?.hostname.trim().replace(/\.local$/i, "") || null;
  const primary = cleanLabel ?? cleanHostname ?? "Host";

  const metaParts: string[] = [];
  if (cleanLabel && cleanHostname && normalizeHostToken(cleanLabel) !== normalizeHostToken(cleanHostname)) {
    metaParts.push(cleanHostname);
  }
  const osLabel = input.hostInfo ? PLATFORM_LABEL[input.hostInfo.platform] : null;
  if (osLabel) {
    metaParts.push(osLabel);
  }

  const meta = metaParts.length > 0 ? metaParts.join(" · ") : null;
  return {
    primary,
    meta,
    full: meta ? `${primary} · ${meta}` : primary,
  };
}
