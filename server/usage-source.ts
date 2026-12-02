import type { UsageReport, UsageWindow as PaseoWindow } from "@getpaseo/plugin/server/usage";
import { formatPlan } from "../shared/format";
import type { Usage } from "../shared/model";
import type { StoredAccount } from "./state";

export function usageKey(accountId: string): string {
  return accountId.replace(/[^A-Za-z0-9._-]/g, "-").slice(0, 128) || "account";
}

const SHORT: Record<string, string> = {
  five_hour: "5h",
  seven_day: "wk",
  primary: "5h",
  secondary: "wk",
  weekly: "wk",
  monthly: "mo",
};

function tone(used: number): PaseoWindow["tone"] {
  return used >= 100 ? "danger" : used >= 80 ? "warning" : "ok";
}

export function usageReport(account: StoredAccount, usage: Usage | undefined): UsageReport {
  if (!account.signedIn) return { status: "error", error: "Signed out. Sign in again in Accounts." };
  if (!usage || usage.windows.length === 0) return { status: "error", error: usage?.error ?? "No usage reading yet." };
  const summary = (id: string, index: number) => SHORT[id] !== undefined || (index === 0 && !usage.windows.some((w) => SHORT[w.id]));
  const windows = usage.windows.map((window, index): PaseoWindow => ({
    id: window.id,
    label: window.label,
    ...(SHORT[window.id] ? { shortLabel: SHORT[window.id] } : {}),
    ...(summary(window.id, index) ? { summary: true } : {}),
    usedPct: window.usedPercent,
    remainingPct: Math.max(0, 100 - window.usedPercent),
    resetsAt: window.resetsAt,
    tone: tone(window.usedPercent),
  }));
  const plan = formatPlan(account.plan);
  const extra = usage.extra;
  const balances =
    extra && extra.currency === "USD"
      ? [
          {
            id: "extra_usage",
            label: "Extra usage",
            used: extra.usedMinor / 10 ** extra.exponent,
            limit: extra.limitMinor / 10 ** extra.exponent,
            remaining: Math.max(0, extra.limitMinor - extra.usedMinor) / 10 ** extra.exponent,
            unit: "usd" as const,
          },
        ]
      : [];
  return { status: "available", ...(plan ? { planLabel: plan } : {}), windows, ...(balances.length ? { balances } : {}) };
}
