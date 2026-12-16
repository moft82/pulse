import { z } from "zod";
import { CliEnvironmentSummarySchema, EMPTY_CLI_ENVIRONMENT } from "./cli-tools";
import {
  OpenCodexAccountStatusSchema,
  OpenCodexConnectionModeSchema,
  OpenCodexCreditsSchema,
  OpenCodexModelItemSchema,
  OpenCodexProfileSchema,
  OpenCodexProviderStatusSchema,
  OpenCodexQuotaWindowSchema,
  OpenCodexRuntimeStatusSchema,
  OpenCodexTelemetryProviderSchema,
  OpenCodexTelemetrySummarySchema,
  matchOpenCodexProviderKey,
  openCodexGatewayOrigin,
  resolveBoundOpenCodexApiKey,
  resolveOpenCodexConnectionMode,
  type OpenCodexAccountStatus,
  type OpenCodexConnectionMode,
  type OpenCodexCredits,
  type OpenCodexModelItem,
  type OpenCodexProfile,
  type OpenCodexProviderStatus,
  type OpenCodexQuotaWindow,
  type OpenCodexRuntimeStatus,
  type OpenCodexTelemetryProvider,
  type OpenCodexTelemetrySummary,
} from "./opencodex";
import type { Family as PolicyFamily } from "./policy";
import {
  SyncPrivacyModeSchema,
  SyncRunResultSchema,
  SyncStatusSchema,
  SyncTestResultSchema,
  normalizeGitRemoteToRepoKey,
  normalizeSyncUrl,
  resolveBoundSyncToken,
  syncServerOrigin,
  type SyncPrivacyMode,
  type SyncRunResult,
  type SyncStatus,
  type SyncTestResult,
} from "./sync";
import {
  OtelStatusSchema,
  OtelTestResultSchema,
  otelEndpointOrigin,
  resolveBoundOtelHeaders,
  type OtelStatus,
  type OtelTestResult,
} from "./telemetry";
import {
  MachineQuotaBasisSchema,
  MachineWindowQuotaSchema,
  type MachineQuotaBasis,
  type MachineWindowQuota,
} from "./quota-share";

export {
  MachineQuotaBasisSchema,
  MachineWindowQuotaSchema,
  type MachineQuotaBasis,
  type MachineWindowQuota,
};

export {
  OtelStatusSchema,
  OtelTestResultSchema,
  otelEndpointOrigin,
  resolveBoundOtelHeaders,
  type OtelStatus,
  type OtelTestResult,
};

export {
  SyncPrivacyModeSchema,
  SyncRunResultSchema,
  SyncStatusSchema,
  SyncTestResultSchema,
  normalizeGitRemoteToRepoKey,
  normalizeSyncUrl,
  resolveBoundSyncToken,
  syncServerOrigin,
  type SyncPrivacyMode,
  type SyncRunResult,
  type SyncStatus,
  type SyncTestResult,
};

export {
  OpenCodexAccountStatusSchema,
  OpenCodexConnectionModeSchema,
  OpenCodexCreditsSchema,
  OpenCodexModelItemSchema,
  OpenCodexProfileSchema,
  OpenCodexProviderStatusSchema,
  OpenCodexQuotaWindowSchema,
  OpenCodexRuntimeStatusSchema,
  OpenCodexTelemetryProviderSchema,
  OpenCodexTelemetrySummarySchema,
  matchOpenCodexProviderKey,
  openCodexGatewayOrigin,
  resolveBoundOpenCodexApiKey,
  resolveOpenCodexConnectionMode,
  type OpenCodexAccountStatus,
  type OpenCodexConnectionMode,
  type OpenCodexCredits,
  type OpenCodexModelItem,
  type OpenCodexProfile,
  type OpenCodexProviderStatus,
  type OpenCodexQuotaWindow,
  type OpenCodexRuntimeStatus,
  type OpenCodexTelemetryProvider,
  type OpenCodexTelemetrySummary,
};

export const FamilySchema = z.enum(["claude", "codex", "agy", "grok"]);
export type Family = z.infer<typeof FamilySchema>;

export const OperatingModeSchema = z.enum(["direct", "opencodex"]);
export type OperatingMode = z.infer<typeof OperatingModeSchema>;
export const FAMILIES: readonly Family[] = FamilySchema.options;

/** Agent metadata key written by the draft/new-workspace composer picker to pre-bind an account. */
export const ACCOUNT_METADATA_KEY = "paseo-pulse.accountId";

// Compile-time guard ensuring shared/policy.ts and shared/model.ts stay aligned.
const _assertSameFamily: Family extends PolicyFamily ? (PolicyFamily extends Family ? true : never) : never = true;
void _assertSameFamily;

export const FAMILY_LABEL: Record<Family, string> = {
  claude: "Claude",
  codex: "ChatGPT",
  agy: "Antigravity",
  grok: "Grok",
};

export const FAMILY_HEADING: Record<Family, string> = {
  claude: "Claude",
  codex: "ChatGPT (Codex)",
  agy: "Antigravity (agy)",
  grok: "Grok (xAI)",
};

/**
 * Cross-provider fallback order when a provider is exhausted and the user enables or triggers a
 * cross-provider fork.
 */
export const FALLBACK_ORDER: readonly Family[] = ["claude", "codex", "agy", "grok"];

export function fallbackFamilies(from: Family, customOrder?: readonly Family[]): Family[] {
  const base = customOrder && customOrder.length > 0 ? [...customOrder, ...FALLBACK_ORDER] : [...FALLBACK_ORDER];
  const unique: Family[] = [];
  for (const fam of base) {
    if (fam !== from && !unique.includes(fam)) unique.push(fam);
  }
  return unique;
}

export function familyLabel(id: string): string {
  return (FAMILY_LABEL as Record<string, string>)[id] ?? id;
}

export const UsageWindowSchema = z.object({
  id: z.string(),
  label: z.string(),
  usedPercent: z.number(),
  resetsAt: z.string().nullable(),
  machine: MachineWindowQuotaSchema.optional(),
});
export type UsageWindow = z.infer<typeof UsageWindowSchema>;

export const ResetOfferSchema = z.object({
  available: z.number(),
  usableNow: z.boolean(),
  blockedReason: z.string().nullable(),
  expiresAt: z.string().nullable(),
  refills: z.array(z.string()),
  label: z.string().nullable(),
});
export type ResetOffer = z.infer<typeof ResetOfferSchema>;

export const ExtraUsageSchema = z.object({
  usedMinor: z.number(),
  limitMinor: z.number(),
  currency: z.string(),
  exponent: z.number().int().min(0).max(6),
});
export type ExtraUsage = z.infer<typeof ExtraUsageSchema>;

export const UsageSchema = z.object({
  fetchedAt: z.string(),
  windows: z.array(UsageWindowSchema),
  error: z.string().nullable(),
  cached: z.boolean().default(false),
  resets: ResetOfferSchema.nullable().default(null),
  extra: ExtraUsageSchema.nullable().default(null),
});
export type Usage = z.infer<typeof UsageSchema>;

export const AccountKindSchema = z.enum(["main", "managed"]);
export type AccountKind = z.infer<typeof AccountKindSchema>;

export const AccountStatusSchema = z.enum(["ready", "limited", "signed_out", "disabled"]);
export type AccountStatus = z.infer<typeof AccountStatusSchema>;

export const AccountPrioritySchema = z.enum(["first", "normal", "last"]);
export type AccountPriority = z.infer<typeof AccountPrioritySchema>;

export const ForecastSchema = z.object({
  windowId: z.string(),
  windowLabel: z.string(),
  runsOutAt: z.string().nullable(),
  resetsAt: z.string().nullable(),
  runsOutLabel: z.string().nullable().default(null),
  resetsLabel: z.string().nullable().default(null),
});
export type Forecast = z.infer<typeof ForecastSchema>;

export const AccountViewSchema = z.object({
  id: z.string(),
  family: FamilySchema,
  label: z.string(),
  kind: AccountKindSchema,
  email: z.string().nullable(),
  plan: z.string().nullable(),
  organization: z.string().nullable(),
  status: AccountStatusSchema,
  disabled: z.boolean().default(false),
  priority: AccountPrioritySchema.default("normal"),
  isDefault: z.boolean(),
  limitedUntil: z.string().nullable(),
  limitKind: z.enum(["window", "budget"]).nullable().default(null),
  usage: UsageSchema.nullable(),
  forecast: ForecastSchema.nullable().default(null),
  trend: z.array(z.number().nullable()).default([]),
  activeAgents: z.number(),
  folders: z.array(z.string()).default([]),
});
export type AccountView = z.infer<typeof AccountViewSchema>;

export const ProjectGroupSchema = z.object({
  id: z.string(),
  name: z.string().trim().min(1).max(60),
  /** Folder paths or repo roots belonging to this client/task group. */
  projectPaths: z.array(z.string()).default([]),
});
export type ProjectGroup = z.infer<typeof ProjectGroupSchema>;

export const WorkspaceCollectionRuleSchema = z.object({
  path: z.string().trim().min(1),
  workspaceId: z.string().nullable().default(null),
  collectUsage: z.boolean().default(true),
  label: z.string().trim().max(80).nullable().default(null),
});
export type WorkspaceCollectionRule = z.infer<typeof WorkspaceCollectionRuleSchema>;

export const WorkspaceAssignmentViewSchema = z.object({
  path: z.string(),
  workspaceId: z.string().nullable().default(null),
  name: z.string(),
  workspaceTitle: z.string().nullable().default(null),
  projectId: z.string().nullable().default(null),
  projectName: z.string().nullable().default(null),
  collectUsage: z.boolean().default(true),
  source: z.enum(["paseo", "agent", "ledger", "manual"]).default("manual"),
  todayMs: z.number().nonnegative().default(0),
});
export type WorkspaceAssignmentView = z.infer<typeof WorkspaceAssignmentViewSchema>;

export const AgentRouteSchema = z.object({
  agentId: z.string(),
  title: z.string(),
  provider: z.string(),
  family: FamilySchema,
  accountId: z.string().nullable(),
  accountLabel: z.string().nullable(),
  pinned: z.boolean(),
  movable: z.boolean().default(true),
  source: z.enum(["user", "auto", "balance", "thread", "folder", "default"]),
  pendingAccountId: z.string().nullable().default(null),
  pendingAccountLabel: z.string().nullable().default(null),
  cwd: z.string().nullable().default(null),
  status: z.string().default("idle"),
});
export type AgentRoute = z.infer<typeof AgentRouteSchema>;

export const LoginStepSchema = z.enum(["starting", "waiting", "verifying", "done", "failed", "canceled"]);
export type LoginStep = z.infer<typeof LoginStepSchema>;

export const LoginMethodSchema = z.enum(["browser", "code"]);
export type LoginMethod = z.infer<typeof LoginMethodSchema>;

export const LoginViewSchema = z.object({
  id: z.string(),
  family: FamilySchema,
  method: LoginMethodSchema,
  accountId: z.string().nullable(),
  step: LoginStepSchema,
  url: z.string().nullable(),
  codeUrl: z.string().nullable(),
  userCode: z.string().nullable(),
  message: z.string().nullable(),
  startedAt: z.string(),
});
export type LoginView = z.infer<typeof LoginViewSchema>;

export const HostInfoSchema = z.object({
  hostname: z.string(),
  platform: z.enum(["darwin", "linux", "win32", "other"]).default("other"),
  arch: z.string().default(""),
  username: z.string().nullable().default(null),
});
export type HostInfo = z.infer<typeof HostInfoSchema>;

export const UsagePeriodSummarySchema = z.object({
  wallClockMs: z.number().nonnegative().default(0),
  activeTurnMs: z.number().nonnegative().default(0),
  turnCount: z.number().int().nonnegative().default(0),
  actualTokens: z.number().nonnegative().default(0),
  cachedTokens: z.number().nonnegative().default(0),
  totalTokens: z.number().nonnegative().default(0),
  estimatedCostUsd: z.number().nonnegative().default(0),
});
export type UsagePeriodSummary = z.infer<typeof UsagePeriodSummarySchema>;

export const PersonalUsageSummarySchema = z.object({
  today: UsagePeriodSummarySchema,
  week: UsagePeriodSummarySchema,
  weekFromDate: z.string().nullable().default(null),
  weekToDate: z.string().nullable().default(null),
  hasRemoteDevices: z.boolean().optional(),
  localToday: UsagePeriodSummarySchema.optional(),
  localWeek: UsagePeriodSummarySchema.optional(),
});
export type PersonalUsageSummary = z.infer<typeof PersonalUsageSummarySchema>;

export const StateViewSchema = z.object({
  accounts: z.array(AccountViewSchema),
  agents: z.array(AgentRouteSchema),
  logins: z.array(LoginViewSchema),
  activity: z
    .array(z.object({ agentId: z.string(), agentTitle: z.string().nullable(), row: z.record(z.string(), z.unknown()) }))
    .default([]),
  nextUp: z.record(z.string(), z.string()).default({}),
  providers: z.record(z.string(), FamilySchema),
  canReopen: z.boolean(),
  hostTimeZone: z.object({ name: z.string(), offsetMinutes: z.number() }).default({ name: "UTC", offsetMinutes: 0 }),
  hostInfo: HostInfoSchema.nullable().default(null),
  installed: z.array(FamilySchema).default([]),
  fallbacks: z.array(z.object({ id: z.string(), label: z.string() })).default([]),
  browserSignIn: z.boolean().default(true),
  showComposerPill: z.boolean(),
  todayWallClockMs: z.number().nonnegative().default(0),
  todayActiveTurnMs: z.number().nonnegative().default(0),
  activeTurnCount: z.number().int().nonnegative().default(0),
  /** Personal absolute usage & time summary for Today and This Week (Mon–today). */
  personalUsage: PersonalUsageSummarySchema.nullable().default(null),
  /** Today's deduplicated wall-clock ms keyed by Paseo workspaceId for sidebar workspace badges. */
  workspaceTodayMs: z.record(z.string(), z.number().nonnegative()).default({}),
  /** Current cross-provider fallback order from preferences. */
  fallbackOrder: z.array(FamilySchema).default([...FALLBACK_ORDER]),
  /** User-defined client/task groups combining multiple repositories. */
  projectGroups: z.array(ProjectGroupSchema).default([]),
  /** Detected and configured workspaces with assigned project & usage collection status. */
  workspaces: z.array(WorkspaceAssignmentViewSchema).default([]),
  /** Active operating mode: direct (multi-account + telemetry) or opencodex (gateway telemetry only). */
  operatingMode: OperatingModeSchema.default("direct"),
  /** Resolved OpenCodex connection mode: local CLI vs remote HTTP gateway API. */
  opencodexConnection: OpenCodexConnectionModeSchema.default("local"),
  /** True when operatingMode is opencodex and a remote gateway URL is configured (never exposes raw API key). */
  opencodexConfigured: z.boolean().default(false),
  /** Saved OpenCodex gateway profiles (raw apiKey is stripped; only hasApiKey is returned). */
  opencodexProfiles: z.array(OpenCodexProfileSchema).default([]),
  /** Active saved OpenCodex profile ID, or null when using preference URL/local defaults. */
  activeOpencodexProfileId: z.string().nullable().default(null),
  /** Discovered `/v1/models` items from the last OpenCodex gateway probe/refresh. */
  opencodexModels: z.array(OpenCodexModelItemSchema).default([]),
  /** Local `~/.opencodex/usage.jsonl` or remote `/v1/usage` telemetry snapshot. */
  opencodexTelemetry: OpenCodexTelemetrySummarySchema.nullable().default(null),
  /** Live OpenCodex proxy, configured providers, and pool account/quota status via `ocx` CLI. */
  opencodexStatus: OpenCodexRuntimeStatusSchema.nullable().default(null),
  /** Host AI CLI doctor, outside-PATH discovery, and whitelisted installer state. */
  cliEnvironment: CliEnvironmentSummarySchema.default(EMPTY_CLI_ENVIRONMENT),
  /** Opt-in Pulse Sync v1 multi-device sync status (never exposes API tokens). */
  syncStatus: SyncStatusSchema.nullable().default(null),
  /** Opt-in OpenTelemetry OTLP/HTTP trace export status (never exposes auth headers). */
  otelStatus: OtelStatusSchema.nullable().default(null),
  warnings: z.array(z.string()),
});
export type StateView = z.infer<typeof StateViewSchema>;
