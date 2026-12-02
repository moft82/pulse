import { homedir } from "node:os";
import { normalize, resolve, sep } from "node:path";
import { peakUsage } from "../shared/format";
import type { Family, Usage } from "../shared/model";
import { policyOf } from "../shared/policy";
import { accountsOf, defaultAccount, findAccount, mainAccount, type Binding, type StoredAccount, type StoredState } from "./state";

export function isLimited(account: StoredAccount, now: number): boolean {
  if (!account.limitedUntil) return false;
  const until = Date.parse(account.limitedUntil);
  return Number.isFinite(until) && until > now;
}

export function isUsable(account: StoredAccount, now: number): boolean {
  return account.signedIn && !account.disabled && !isLimited(account, now);
}

export function normalizeFolder(input: string, home: string = homedir()): string {
  const trimmed = input.trim();
  const expanded = trimmed === "~" ? home : trimmed.startsWith("~/") || trimmed.startsWith("~\\") ? `${home}${trimmed.slice(1)}` : trimmed;
  const resolved = resolve(normalize(expanded));
  return resolved.length > 1 && resolved.endsWith(sep) ? resolved.slice(0, -1) : resolved;
}

export function folderMatches(rulePath: string, cwd: string | undefined): boolean {
  if (!cwd) return false;
  const target = normalizeFolder(cwd);
  const rule = normalizeFolder(rulePath);
  if (process.platform === "win32" || process.platform === "darwin") {
    const t = target.toLowerCase();
    const r = rule.toLowerCase();
    return t === r || t.startsWith(`${r}${sep}`);
  }
  return target === rule || target.startsWith(`${rule}${sep}`);
}

export function folderAccount(state: StoredState, family: Family, cwd: string | undefined): StoredAccount | undefined {
  if (!cwd || !policyOf(family).supportsFolderPinning) return undefined;
  let best: { length: number; account: StoredAccount } | null = null;
  for (const rule of state.folders) {
    if (!folderMatches(rule.path, cwd)) continue;
    const account = findAccount(state, rule.accountId);
    if (!account || account.family !== family) continue;
    const length = normalizeFolder(rule.path).length;
    if (!best || length > best.length) best = { length, account };
  }
  return best?.account;
}

export function dedicatedElsewhere(state: StoredState, cwd: string | undefined): Set<string> {
  const here = new Set(state.folders.filter((rule) => folderMatches(rule.path, cwd)).map((rule) => rule.accountId));
  return new Set(state.folders.map((rule) => rule.accountId).filter((id) => !here.has(id)));
}

export interface PickOptions {
  spendExtraUsage?: boolean;
  pacing?: boolean;
}

const PRIORITY_RANK = { first: 0, normal: 1, last: 2 } as const;

function hasExtraLeft(usage: Usage | null | undefined): boolean {
  const extra = usage?.extra;
  return Boolean(extra && extra.limitMinor > extra.usedMinor);
}

function soonestLongReset(usage: Usage | null | undefined): number {
  let soonest = Number.POSITIVE_INFINITY;
  for (const window of usage?.windows ?? []) {
    if (!/week|seven|month/i.test(`${window.id} ${window.label}`) || !window.resetsAt) continue;
    const at = Date.parse(window.resetsAt);
    if (Number.isFinite(at) && at < soonest) soonest = at;
  }
  return soonest;
}

export function mostAvailable(
  state: StoredState,
  family: Family,
  usageOf: (accountId: string) => Usage | null | undefined,
  now: number,
  exclude: ReadonlySet<string> = new Set(),
  options: PickOptions = {},
): StoredAccount | undefined {
  const candidates = accountsOf(state, family).filter((account) => {
    if (exclude.has(account.id)) return false;
    if (!account.signedIn || account.disabled) return false;
    if (isLimited(account, now)) return Boolean(options.spendExtraUsage && hasExtraLeft(usageOf(account.id)));
    return true;
  });
  if (candidates.length === 0) return undefined;

  const score = (account: StoredAccount) => {
    const usage = usageOf(account.id);
    const limited = isLimited(account, now);
    const peak = usage ? peakUsage(usage.windows)?.usedPercent ?? 50 : 50;
    const effectivePeak = limited ? 100 : peak;
    return {
      overflowOnly: limited ? 1 : 0,
      priority: PRIORITY_RANK[account.priority],
      nearFull: effectivePeak >= 95 ? 1 : 0,
      reset: options.pacing ? soonestLongReset(usage) : Number.POSITIVE_INFINITY,
      used: effectivePeak,
    };
  };

  return candidates.sort((a, b) => {
    const sa = score(a);
    const sb = score(b);
    if (sa.overflowOnly !== sb.overflowOnly) return sa.overflowOnly - sb.overflowOnly;
    if (sa.priority !== sb.priority) return sa.priority - sb.priority;
    if (sa.nearFull !== sb.nearFull) return sa.nearFull - sb.nearFull;
    if (options.pacing && sa.reset !== sb.reset && sa.used < 85 && sb.used < 85) return sa.reset - sb.reset;
    return sa.used - sb.used;
  })[0];
}

export interface RouteInput {
  agentId: string;
  family: Family;
  cwd?: string;
  reason: "create" | "resume" | "refresh" | "import";
  now: number;
  autoSwitch: boolean;
  balanceNewAgents: boolean;
  portable: boolean;
  usageOf(accountId: string): Usage | null | undefined;
  pick?: PickOptions;
}

export interface RouteDecision {
  account: StoredAccount;
  bind: Binding | null;
  skipped: { account: StoredAccount; why: "limited" | "signed_out" | "disabled" } | null;
}

/**
 * Policy-aware routing:
 * - Single-account families (`agy`): always stay on the single main CLI login; never swap or balance.
 * - Context-isolation families (`grok`): honor explicit folder rules and user bindings, but NEVER
 *   auto-balance or auto-failover across accounts within the same family (xAI AUP compliance).
 * - Full multi-account families (`claude`, `codex`): honor folder rules, balance new agents, and
 *   auto-route around exhausted/disabled accounts.
 */
export function chooseAccount(state: StoredState, input: RouteInput): RouteDecision | null {
  const accounts = accountsOf(state, input.family);
  if (accounts.length === 0) return null;
  const policy = policyOf(input.family);
  const at = new Date(input.now).toISOString();

  // Single-account policy (e.g. Antigravity): always return the official CLI login untouched.
  if (!policy.supportsMultiAccount) {
    const main = mainAccount(state, input.family) ?? accounts[0]!;
    return { account: main, bind: null, skipped: null };
  }

  const fresh = input.reason === "create";
  const binding = state.bindings[input.agentId];
  const bound = findAccount(state, binding?.accountId);
  let account = bound && bound.family === input.family ? bound : undefined;
  let bind: Binding | null = null;
  const cwd = input.cwd ?? state.sessions[input.agentId]?.cwd;
  const reserved = dedicatedElsewhere(state, cwd);

  const dedicated = folderAccount(state, input.family, cwd);
  const automatic =
    dedicated !== undefined && (binding?.source === "balance" || (binding?.source === "auto" && isUsable(dedicated, input.now)));
  if (dedicated && (!account || automatic)) {
    account = dedicated;
    if (!input.portable && bound?.id !== dedicated.id) bind = { accountId: dedicated.id, source: "thread", at };
  }

  if (!account && fresh && input.balanceNewAgents && policy.supportsBalancing && accounts.length > 1) {
    account = mostAvailable(state, input.family, input.usageOf, input.now, reserved, input.pick);
    if (account) bind = { accountId: account.id, source: "balance", at };
  }

  if (!account) {
    const imported = !input.portable && input.reason === "import" ? mainAccount(state, input.family) : undefined;
    account = imported ?? defaultAccount(state, input.family);
    if (account && !input.portable) bind = { accountId: account.id, source: "thread", at };
  }
  if (!account) return null;

  let skipped: RouteDecision["skipped"] = null;
  const why = !account.signedIn ? "signed_out" : account.disabled ? "disabled" : isLimited(account, input.now) ? "limited" : null;
  const mayMove = fresh || input.portable;
  const allowAutoSwap = policy.supportsSameFamilyFailover && (input.autoSwitch || why !== "limited");
  if (why && mayMove && allowAutoSwap) {
    const alternative = mostAvailable(state, input.family, input.usageOf, input.now, new Set([...reserved, account.id]), input.pick);
    if (alternative) {
      skipped = { account, why };
      account = alternative;
      bind = !input.portable
        ? { accountId: alternative.id, source: "thread", at }
        : why === "disabled"
          ? null
          : { accountId: alternative.id, source: "auto", at };
    }
  }
  return { account, bind, skipped };
}

export function effectiveAccountId(state: StoredState, agentId: string, family: Family, cwd?: string): string | undefined {
  if (!policyOf(family).supportsMultiAccount) return mainAccount(state, family)?.id ?? accountsOf(state, family)[0]?.id;
  const bound = findAccount(state, state.bindings[agentId]?.accountId);
  if (bound && bound.family === family) return bound.id;
  const dedicated = folderAccount(state, family, cwd ?? state.sessions[agentId]?.cwd);
  if (dedicated) return dedicated.id;
  return defaultAccount(state, family)?.id;
}
