import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import {
  CliEnvironmentSummarySchema,
  CliInstallJobSchema,
  CliInstallMethodIdSchema,
  CliToolIdSchema,
} from "./cli-tools";
import {
  AccountPrioritySchema,
  FamilySchema,
  LoginMethodSchema,
  LoginViewSchema,
  OpenCodexModelItemSchema,
  OpenCodexProfileSchema,
  OpenCodexRuntimeStatusSchema,
  OpenCodexTelemetrySummarySchema,
  StateViewSchema,
  SyncRunResultSchema,
  SyncTestResultSchema,
} from "./model";
import { OpenCodexRangeSchema } from "./opencodex";
import {
  TimeExportFormatSchema,
  TimeExportGranularitySchema,
  TimeExportResultSchema,
  TimeFilterSchema,
  TimeReportSchema,
} from "./time-model";
import { OtelTestResultSchema, TelemetryLogsQuerySchema, TelemetryLogsResponseSchema } from "./telemetry";

export const getState = defineRpc({
  name: "paseo-pulse.state.get",
  input: z.object({ refreshUsage: z.boolean().optional() }),
  output: StateViewSchema,
});

/** Explicit usage refresh for a specific account or family (required for manual-only providers like agy). */
export const refreshUsage = defineRpc({
  name: "paseo-pulse.usage.refresh",
  input: z.object({
    accountId: z.string().optional(),
    family: FamilySchema.optional(),
  }),
  output: z.object({
    ok: z.literal(true),
    refreshed: z.number().int().nonnegative(),
    skipped: z.array(z.string()).default([]),
  }),
});

export const startLogin = defineRpc({
  name: "paseo-pulse.login.start",
  input: z.object({
    family: FamilySchema,
    method: LoginMethodSchema,
    accountId: z.string().optional(),
  }),
  output: LoginViewSchema,
});

export const submitLoginCode = defineRpc({
  name: "paseo-pulse.login.code",
  input: z.object({ loginId: z.string(), code: z.string().trim().min(1) }),
  output: z.object({ ok: z.literal(true) }),
});

export const cancelLogin = defineRpc({
  name: "paseo-pulse.login.cancel",
  input: z.object({ loginId: z.string() }),
  output: z.object({ ok: z.literal(true) }),
});

export const renameAccount = defineRpc({
  name: "paseo-pulse.accounts.rename",
  input: z.object({ accountId: z.string(), label: z.string().trim().min(1).max(40) }),
  output: z.object({ ok: z.literal(true) }),
});

export const removeAccount = defineRpc({
  name: "paseo-pulse.accounts.remove",
  input: z.object({ accountId: z.string() }),
  output: z.object({ ok: z.literal(true), movedAgents: z.number() }),
});

export const signOutAccount = defineRpc({
  name: "paseo-pulse.accounts.signout",
  input: z.object({ accountId: z.string() }),
  output: z.object({ ok: z.literal(true), movedAgents: z.number() }),
});

export const ReopenSummarySchema = z.object({
  reopened: z.array(z.string()),
  deferred: z.array(z.string()),
  failed: z.array(z.object({ agentId: z.string(), error: z.string() })),
  continuedIn: z.object({ agentId: z.string(), title: z.string() }).nullable().default(null),
});
export type ReopenSummary = z.infer<typeof ReopenSummarySchema>;

export const clearAccountLimit = defineRpc({
  name: "paseo-pulse.accounts.available",
  input: z.object({ accountId: z.string() }),
  output: z.object({ ok: z.literal(true) }),
});

export const RedeemOutcomeSchema = z.enum(["reset", "not_limited", "none", "already_used", "cooldown", "unavailable", "error"]);
export type RedeemOutcome = z.infer<typeof RedeemOutcomeSchema>;

export const RedeemResultSchema = z.object({
  outcome: RedeemOutcomeSchema,
  message: z.string(),
  left: z.number().nullable(),
  continued: z.boolean(),
});
export type RedeemResult = z.infer<typeof RedeemResultSchema>;

export const redeemReset = defineRpc({
  name: "paseo-pulse.accounts.redeem",
  input: z.object({ accountId: z.string(), agentId: z.string().optional() }),
  output: RedeemResultSchema,
});

export const setDefaultAccount = defineRpc({
  name: "paseo-pulse.accounts.default",
  input: z.object({ accountId: z.string() }),
  output: ReopenSummarySchema,
});

export const setAccountPriority = defineRpc({
  name: "paseo-pulse.accounts.priority",
  input: z.object({ accountId: z.string(), priority: AccountPrioritySchema }),
  output: z.object({ ok: z.literal(true) }),
});

export const upsertProjectGroup = defineRpc({
  name: "paseo-pulse.groups.upsert",
  input: z.object({
    id: z.string().optional(),
    name: z.string().trim().min(1).max(60),
    projectPaths: z.array(z.string().trim().min(1)).max(100).default([]),
  }),
  output: z.object({ id: z.string() }),
});

export const removeProjectGroup = defineRpc({
  name: "paseo-pulse.groups.remove",
  input: z.object({ groupId: z.string() }),
  output: z.object({ ok: z.literal(true) }),
});

export const assignWorkspaceProject = defineRpc({
  name: "paseo-pulse.workspaces.assign",
  input: z.object({
    path: z.string().trim().min(1),
    workspaceId: z.string().nullable().optional(),
    projectId: z.string().nullable(),
    label: z.string().trim().max(80).nullable().optional(),
  }),
  output: z.object({ ok: z.literal(true) }),
});

export const setWorkspaceCollection = defineRpc({
  name: "paseo-pulse.workspaces.collection",
  input: z.object({
    path: z.string().trim().min(1),
    workspaceId: z.string().nullable().optional(),
    collectUsage: z.boolean(),
    label: z.string().trim().max(80).nullable().optional(),
  }),
  output: z.object({ ok: z.literal(true) }),
});

export const removeWorkspaceRule = defineRpc({
  name: "paseo-pulse.workspaces.remove",
  input: z.object({ path: z.string().trim().min(1) }),
  output: z.object({ ok: z.literal(true) }),
});

export const setAccountFolders = defineRpc({
  name: "paseo-pulse.accounts.folders",
  input: z.object({ accountId: z.string(), paths: z.array(z.string().trim().min(1)).max(50) }),
  output: ReopenSummarySchema,
});

export const setAccountEnabled = defineRpc({
  name: "paseo-pulse.accounts.enabled",
  input: z.object({ accountId: z.string(), enabled: z.boolean() }),
  output: ReopenSummarySchema.extend({ stayed: z.number() }),
});

export const setAgentAccount = defineRpc({
  name: "paseo-pulse.agents.account",
  input: z.object({ agentId: z.string(), accountId: z.string().nullable() }),
  output: ReopenSummarySchema,
});

export const forkAgent = defineRpc({
  name: "paseo-pulse.agents.fork",
  input: z.object({ agentId: z.string(), to: z.string().optional() }),
  output: z.object({ agentId: z.string(), title: z.string() }),
});

export const testAlert = defineRpc({
  name: "paseo-pulse.alerts.test",
  input: z.object({ url: z.string().trim().url() }),
  output: z.object({ ok: z.literal(true) }),
});

export const testOpenCodexGateway = defineRpc({
  name: "paseo-pulse.opencodex.test",
  input: z.object({
    url: z.string().trim().min(1).max(500),
    apiKey: z.string().trim().max(500).optional(),
    profileId: z.string().optional(),
  }),
  output: z.object({
    ok: z.literal(true),
    modelCount: z.number().int().nonnegative(),
    models: z.array(OpenCodexModelItemSchema).default([]),
  }),
});

export const upsertOpenCodexProfile = defineRpc({
  name: "paseo-pulse.opencodex.profile.upsert",
  input: z.object({
    id: z.string().optional(),
    name: z.string().trim().min(1).max(60),
    url: z.string().trim().min(1).max(500),
    apiKey: z.string().trim().max(500).optional(),
    activate: z.boolean().optional(),
  }),
  output: z.object({
    profile: OpenCodexProfileSchema,
  }),
});

export const removeOpenCodexProfile = defineRpc({
  name: "paseo-pulse.opencodex.profile.remove",
  input: z.object({ profileId: z.string() }),
  output: z.object({ ok: z.literal(true) }),
});

export const setActiveOpenCodexProfile = defineRpc({
  name: "paseo-pulse.opencodex.profile.activate",
  input: z.object({ profileId: z.string().nullable() }),
  output: z.object({ ok: z.literal(true) }),
});

export const refreshOpenCodexTelemetry = defineRpc({
  name: "paseo-pulse.opencodex.telemetry.refresh",
  input: z.object({
    range: OpenCodexRangeSchema.default("7d"),
  }),
  output: z.object({
    summary: OpenCodexTelemetrySummarySchema.nullable(),
    models: z.array(OpenCodexModelItemSchema).default([]),
  }),
});

export const refreshOpenCodexStatus = defineRpc({
  name: "paseo-pulse.opencodex.status.refresh",
  input: z.object({
    forceRefresh: z.boolean().default(false),
  }),
  output: OpenCodexRuntimeStatusSchema,
});

export const getTimeReport = defineRpc({
  name: "paseo-pulse.time.report",
  input: TimeFilterSchema,
  output: TimeReportSchema,
});

export const exportTimeReport = defineRpc({
  name: "paseo-pulse.time.export",
  input: z.object({
    filter: TimeFilterSchema,
    format: TimeExportFormatSchema,
    granularity: TimeExportGranularitySchema.default("summary"),
    saveToDisk: z.boolean().default(true),
  }),
  output: TimeExportResultSchema,
});

export const sendTimeReportWebhook = defineRpc({
  name: "paseo-pulse.time.webhook",
  input: z.object({
    filter: TimeFilterSchema,
    url: z.string().trim().url().optional(),
  }),
  output: z.object({ ok: z.literal(true) }),
});

export const scanCliTools = defineRpc({
  name: "paseo-pulse.cli.scan",
  input: z.object({}),
  output: CliEnvironmentSummarySchema,
});

export const linkCliPath = defineRpc({
  name: "paseo-pulse.cli.link",
  input: z.object({
    toolId: CliToolIdSchema,
    path: z.string().trim().min(1).nullable(),
  }),
  output: CliEnvironmentSummarySchema,
});

export const startCliInstall = defineRpc({
  name: "paseo-pulse.cli.install.start",
  input: z.object({
    toolId: CliToolIdSchema,
    method: CliInstallMethodIdSchema,
    confirm: z.literal(true),
  }),
  output: CliInstallJobSchema,
});

export const startCliUpdate = defineRpc({
  name: "paseo-pulse.cli.update.start",
  input: z.object({
    toolId: CliToolIdSchema,
    method: CliInstallMethodIdSchema,
    confirm: z.literal(true),
  }),
  output: CliInstallJobSchema,
});

export const cancelCliInstall = defineRpc({
  name: "paseo-pulse.cli.install.cancel",
  input: z.object({ jobId: z.string() }),
  output: z.object({ ok: z.literal(true) }),
});

export const testSyncConnection = defineRpc({
  name: "paseo-pulse.sync.test",
  input: z.object({
    url: z.string().trim().min(1).max(500),
    apiToken: z.string().trim().max(500).optional(),
  }),
  output: SyncTestResultSchema,
});

export const syncNow = defineRpc({
  name: "paseo-pulse.sync.now",
  input: z.object({}),
  output: SyncRunResultSchema,
});

export const getTelemetryLogs = defineRpc({
  name: "paseo-pulse.telemetry.logs",
  input: TelemetryLogsQuerySchema,
  output: TelemetryLogsResponseSchema,
});

export const testOtelConnection = defineRpc({
  name: "paseo-pulse.telemetry.otel.test",
  input: z.object({
    endpoint: z.string().trim().min(1).max(500),
    headers: z.string().trim().max(1000).optional(),
  }),
  output: OtelTestResultSchema,
});

export const exportOtelBatch = defineRpc({
  name: "paseo-pulse.telemetry.otel.export",
  input: TimeFilterSchema,
  output: z.object({ ok: z.literal(true), exported: z.number().int().nonnegative() }),
});
