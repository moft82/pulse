import type { PluginHandlerContext, PluginTurnOutcome } from "@getpaseo/plugin/server";
import type { Family, LoginMethod, LoginStep, Usage } from "../../shared/model";
import type { RedeemOutcome } from "../../shared/rpc";

export type AgentTimelineItem = Awaited<
  ReturnType<ReturnType<PluginHandlerContext["paseo"]["agents"]["ref"]>["timeline"]["refetch"]>
>["entries"][number]["item"];

export interface RedeemReply {
  outcome: RedeemOutcome;
  message: string;
  left: number | null;
}

export interface Identity {
  signedIn: boolean;
  email: string | null;
  plan: string | null;
  organization: string | null;
  /** Stable non-secret key for detecting duplicate sign-ins. */
  identity: string | null;
}

export type LimitKind = "window" | "budget";

export type UsageRead = Usage & { retryAt?: number; signedOut?: boolean };

export interface LimitHit {
  kind: LimitKind;
  resetsAt: string | null;
  message: string;
}

export interface TurnEvent {
  outcome: PluginTurnOutcome;
  timeline: readonly AgentTimelineItem[];
  turnId?: string | null;
}

export interface LoginProgress {
  step: LoginStep;
  url: string | null;
  codeUrl: string | null;
  userCode: string | null;
  message: string | null;
}

export interface LoginHandle {
  readonly progress: LoginProgress;
  onProgress(listener: (progress: LoginProgress) => void): void;
  submitCode(code: string): Promise<void>;
  cancel(): void;
  readonly finished: Promise<{ ok: boolean; message: string | null }>;
}

export type EnvPatch = Record<string, string | null>;

export interface UsageOptions {
  renewLogin?: boolean;
  /** True only when triggered by an explicit user refresh action (required for manual-only providers like agy). */
  manual?: boolean;
}

export interface FamilyAdapter {
  readonly family: Family;
  readonly portable: boolean;
  readonly usageSpacingMs: number;
  available(): Promise<{ ok: boolean; detail: string | null }>;
  prepareHome(home: string): Promise<void>;
  env(home: string | null): Promise<EnvPatch>;
  identity(home: string | null): Promise<Identity>;
  usage(home: string | null, options?: UsageOptions): Promise<UsageRead>;
  redeemReset(home: string | null, options?: { onlyAtLimit?: boolean }): Promise<RedeemReply>;
  login(home: string | null, method: LoginMethod): Promise<LoginHandle>;
  logout(home: string | null): Promise<void>;
  detectLimit(event: TurnEvent): LimitHit | null;
  detectSignOut(event: TurnEvent): string | null;
}

export function spawnEnv(patch: EnvPatch): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const [key, value] of Object.entries(patch)) {
    if (value !== null) env[key] = value;
  }
  return env;
}

export function applyEnvPatch(env: Record<string, string>, patch: EnvPatch): Record<string, string> {
  const next = { ...env };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete next[key];
    else next[key] = value;
  }
  return next;
}

export class ProgressEmitter {
  private _progress: LoginProgress = { step: "starting", url: null, codeUrl: null, userCode: null, message: null };
  private readonly listeners = new Set<(progress: LoginProgress) => void>();

  get progress(): LoginProgress {
    return this._progress;
  }

  onProgress(listener: (progress: LoginProgress) => void): void {
    this.listeners.add(listener);
  }

  protected update(patch: Partial<LoginProgress>): void {
    this._progress = { ...this._progress, ...patch };
    for (const listener of this.listeners) listener(this._progress);
  }
}

export function unsupportedRedeem(): Promise<RedeemReply> {
  return Promise.resolve({ outcome: "none", message: "This provider does not support banked limit resets.", left: null });
}
