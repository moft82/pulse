import { z } from "zod";

export const CLI_TOOL_IDS = ["claude", "codex", "agy", "grok", "ocx"] as const;
export const CliToolIdSchema = z.enum(CLI_TOOL_IDS);
export type CliToolId = z.infer<typeof CliToolIdSchema>;

export const CLI_TOOL_LABEL: Record<CliToolId, string> = {
  claude: "Claude Code",
  codex: "Codex CLI",
  agy: "Antigravity CLI",
  grok: "Grok CLI",
  ocx: "OpenCodex (ocx)",
};

export const CLI_TOOL_BIN: Record<CliToolId, string> = {
  claude: "claude",
  codex: "codex",
  agy: "agy",
  grok: "grok",
  ocx: "ocx",
};

export const CLI_TOOL_DOCS: Record<CliToolId, string> = {
  claude: "https://docs.anthropic.com/en/docs/claude-code/overview",
  codex: "https://github.com/openai/codex",
  agy: "https://antigravity.google/",
  grok: "https://docs.x.ai/",
  ocx: "https://github.com/lidge-jun/opencodex",
};

export const CliInstallMethodIdSchema = z.enum(["npm", "brew", "brew_cask", "self_update", "manual"]);
export type CliInstallMethodId = z.infer<typeof CliInstallMethodIdSchema>;

export const CliInstallOptionSchema = z.object({
  method: CliInstallMethodIdSchema,
  label: z.string(),
  command: z.string(),
  executable: z.boolean(),
  recommended: z.boolean().default(false),
  note: z.string().nullable().default(null),
});
export type CliInstallOption = z.infer<typeof CliInstallOptionSchema>;

export const CliToolStatusKindSchema = z.enum(["ready", "outside_path", "missing"]);
export type CliToolStatusKind = z.infer<typeof CliToolStatusKindSchema>;

export const CliToolSourceSchema = z.enum(["config", "linked", "path", "discovered", "none"]);
export type CliToolSource = z.infer<typeof CliToolSourceSchema>;

export const CliToolStatusSchema = z.object({
  id: CliToolIdSchema,
  label: z.string(),
  binaryName: z.string(),
  status: CliToolStatusKindSchema,
  source: CliToolSourceSchema,
  resolvedPath: z.string().nullable(),
  version: z.string().nullable(),
  detail: z.string().nullable(),
  docsUrl: z.string(),
  installOptions: z.array(CliInstallOptionSchema).default([]),
  updateOptions: z.array(CliInstallOptionSchema).default([]),
  latestVersion: z.string().nullable().default(null),
  updateAvailable: z.boolean().nullable().default(null),
  checkedAt: z.string(),
});
export type CliToolStatus = z.infer<typeof CliToolStatusSchema>;

export const CliJobActionSchema = z.enum(["install", "update"]);
export type CliJobAction = z.infer<typeof CliJobActionSchema>;

export const CliInstallJobStatusSchema = z.enum(["running", "succeeded", "failed", "canceled"]);
export type CliInstallJobStatus = z.infer<typeof CliInstallJobStatusSchema>;

export const CliInstallJobSchema = z.object({
  id: z.string(),
  toolId: CliToolIdSchema,
  action: CliJobActionSchema.default("install"),
  method: CliInstallMethodIdSchema,
  commandDisplay: z.string(),
  status: CliInstallJobStatusSchema,
  startedAt: z.string(),
  finishedAt: z.string().nullable().default(null),
  exitCode: z.number().int().nullable().default(null),
  logs: z.array(z.string()).default([]),
  error: z.string().nullable().default(null),
});
export type CliInstallJob = z.infer<typeof CliInstallJobSchema>;

export const CliEnvironmentSummarySchema = z.object({
  platform: z.string().default("unknown"),
  arch: z.string().default("unknown"),
  packageManagers: z
    .object({
      npm: z.boolean().default(false),
      brew: z.boolean().default(false),
      curl: z.boolean().default(false),
    })
    .default({ npm: false, brew: false, curl: false }),
  tools: z.array(CliToolStatusSchema).default([]),
  jobs: z.array(CliInstallJobSchema).default([]),
  scannedAt: z.string().nullable().default(null),
});
export type CliEnvironmentSummary = z.infer<typeof CliEnvironmentSummarySchema>;

export const EMPTY_CLI_ENVIRONMENT: CliEnvironmentSummary = {
  platform: "unknown",
  arch: "unknown",
  packageManagers: { npm: false, brew: false, curl: false },
  tools: [],
  jobs: [],
  scannedAt: null,
};
