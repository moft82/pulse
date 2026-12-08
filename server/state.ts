import { copyFile } from "node:fs/promises";
import { z } from "zod";
import {
  AccountKindSchema,
  AccountPrioritySchema,
  FAMILIES,
  FamilySchema,
  ProjectGroupSchema,
  WorkspaceCollectionRuleSchema,
  type Family,
  type ProjectGroup,
  type WorkspaceCollectionRule,
} from "../shared/model";
import { OpenCodexStoredProfileSchema, type OpenCodexStoredProfile } from "../shared/opencodex";
import { Mutex, readJson, writeJsonAtomic } from "./json-file";
import { statePath } from "./paths";

export const StoredAccountSchema = z.object({
  id: z.string(),
  family: FamilySchema,
  label: z.string(),
  autoLabel: z.boolean().default(true),
  kind: AccountKindSchema,
  home: z.string().nullable(),
  email: z.string().nullable().default(null),
  plan: z.string().nullable().default(null),
  organization: z.string().nullable().default(null),
  identity: z.string().nullable().default(null),
  signedIn: z.boolean().default(true),
  disabled: z.boolean().default(false),
  priority: AccountPrioritySchema.default("normal"),
  limitedUntil: z.string().nullable().default(null),
  limitKind: z.enum(["window", "budget"]).nullable().default(null),
  limitedAt: z.string().nullable().default(null),
  createdAt: z.string(),
});
export type StoredAccount = z.infer<typeof StoredAccountSchema>;

export const BindingSchema = z.object({
  accountId: z.string(),
  source: z.enum(["user", "auto", "balance", "thread"]),
  at: z.string(),
});
export type Binding = z.infer<typeof BindingSchema>;

export const LiveSessionSchema = z.object({
  accountId: z.string(),
  family: FamilySchema,
  openedAt: z.string(),
  cwd: z.string().optional(),
  workspaceId: z.string().nullable().optional(),
});
export type LiveSession = z.infer<typeof LiveSessionSchema>;

export const FolderRuleSchema = z.object({ path: z.string(), accountId: z.string() });
export type FolderRule = z.infer<typeof FolderRuleSchema>;

/** Tracks sibling continuation tabs for the same task so Codex/cross-provider switches reuse tabs. */
export const ContinuationLinkSchema = z.object({
  taskId: z.string(),
  agentId: z.string(),
  accountId: z.string().nullable(),
  provider: z.string(),
  workspaceId: z.string().nullable(),
  modeId: z.string().nullable().default(null),
  lastHandoffCount: z.number().int().nonnegative().default(0),
  updatedAt: z.string(),
});
export type ContinuationLink = z.infer<typeof ContinuationLinkSchema>;

export const StoredStateSchema = z.object({
  version: z.literal(1).default(1),
  accounts: z.array(StoredAccountSchema).default([]),
  defaults: z.record(z.string(), z.string().nullable()).default({}),
  bindings: z.record(z.string(), BindingSchema).default({}),
  sessions: z.record(z.string(), LiveSessionSchema).default({}),
  folders: z.array(FolderRuleSchema).default([]),
  projectGroups: z.array(ProjectGroupSchema).default([]),
  workspaceSettings: z.array(WorkspaceCollectionRuleSchema).default([]),
  continuations: z.array(ContinuationLinkSchema).default([]),
  /** Account IDs already imported once from legacy `paseo-accounts`, so removed ones aren't resurrected. */
  importedLegacyIds: z.array(z.string()).default([]),
  /** Saved OpenCodex gateway profiles (secrets stay on disk under 0600, never returned in StateView). */
  opencodexProfiles: z.array(OpenCodexStoredProfileSchema).default([]),
  /** Active saved OpenCodex profile ID, or null to fall back to plugin preferences/local defaults. */
  activeOpencodexProfileId: z.string().nullable().default(null),
  /** User-linked or auto-discovered absolute CLI binary overrides keyed by CliToolId. */
  cliPaths: z.record(z.string(), z.string()).default({}),
});
export type StoredState = z.infer<typeof StoredStateSchema>;
export type { OpenCodexStoredProfile, ProjectGroup, WorkspaceCollectionRule };

export const MAIN_ACCOUNT_ID = Object.fromEntries(FAMILIES.map((family) => [family, `${family}-main`])) as Record<Family, string>;

export function emptyState(): StoredState {
  return StoredStateSchema.parse({});
}

export function salvageState(raw: unknown): { state: StoredState; dropped: boolean } {
  const whole = StoredStateSchema.safeParse(raw);
  if (whole.success) return { state: whole.data, dropped: false };
  const source = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  let dropped = false;
  const keep = <T>(schema: z.ZodType<T>, value: unknown): T | undefined => {
    const parsed = schema.safeParse(value);
    if (!parsed.success) dropped = true;
    return parsed.success ? parsed.data : undefined;
  };
  const accounts = (Array.isArray(source.accounts) ? source.accounts : [])
    .map((entry) => keep(StoredAccountSchema, entry))
    .filter((entry): entry is StoredAccount => entry !== undefined);
  const records = <T>(schema: z.ZodType<T>, value: unknown): Record<string, T> => {
    const result: Record<string, T> = {};
    if (!value || typeof value !== "object") return result;
    for (const [key, entry] of Object.entries(value)) {
      const valid = keep(schema, entry);
      if (valid !== undefined) result[key] = valid;
    }
    return result;
  };
  const folders = (Array.isArray(source.folders) ? source.folders : [])
    .map((entry) => keep(FolderRuleSchema, entry))
    .filter((entry): entry is FolderRule => entry !== undefined);
  const projectGroups = (Array.isArray(source.projectGroups) ? source.projectGroups : [])
    .map((entry) => keep(ProjectGroupSchema, entry))
    .filter((entry): entry is ProjectGroup => entry !== undefined);
  const workspaceSettings = (Array.isArray(source.workspaceSettings) ? source.workspaceSettings : [])
    .map((entry) => keep(WorkspaceCollectionRuleSchema, entry))
    .filter((entry): entry is WorkspaceCollectionRule => entry !== undefined);
  const continuations = (Array.isArray(source.continuations) ? source.continuations : [])
    .map((entry) => keep(ContinuationLinkSchema, entry))
    .filter((entry): entry is ContinuationLink => entry !== undefined);
  const importedLegacyIds = Array.isArray(source.importedLegacyIds)
    ? source.importedLegacyIds.filter((entry): entry is string => typeof entry === "string")
    : [];
  const opencodexProfiles = (Array.isArray(source.opencodexProfiles) ? source.opencodexProfiles : [])
    .map((entry) => keep(OpenCodexStoredProfileSchema, entry))
    .filter((entry): entry is OpenCodexStoredProfile => entry !== undefined);
  const activeOpencodexProfileId =
    typeof source.activeOpencodexProfileId === "string" ? source.activeOpencodexProfileId : null;
  const cliPaths = records(z.string(), source.cliPaths);
  return {
    state: {
      version: 1,
      accounts,
      defaults: records(z.string().nullable(), source.defaults),
      bindings: records(BindingSchema, source.bindings),
      sessions: records(LiveSessionSchema, source.sessions),
      folders,
      projectGroups,
      workspaceSettings,
      continuations,
      importedLegacyIds,
      opencodexProfiles,
      activeOpencodexProfileId,
      cliPaths,
    },
    dropped,
  };
}

export function findAccount(state: StoredState, id: string | null | undefined): StoredAccount | undefined {
  return id ? state.accounts.find((account) => account.id === id) : undefined;
}

export function accountsOf(state: StoredState, family: Family): StoredAccount[] {
  return state.accounts.filter((account) => account.family === family);
}

export function mainAccount(state: StoredState, family: Family): StoredAccount | undefined {
  return state.accounts.find((account) => account.family === family && account.kind === "main");
}

export function defaultAccount(state: StoredState, family: Family): StoredAccount | undefined {
  return findAccount(state, state.defaults[family]) ?? mainAccount(state, family) ?? accountsOf(state, family)[0];
}

export function newAccount(input: {
  id: string;
  family: Family;
  kind: "main" | "managed";
  home: string | null;
  label?: string;
}): StoredAccount {
  return StoredAccountSchema.parse({
    id: input.id,
    family: input.family,
    kind: input.kind,
    home: input.home,
    label: input.label ?? (input.kind === "main" ? "CLI login" : "Account"),
    autoLabel: !input.label,
    createdAt: new Date().toISOString(),
  });
}

export class StateStore {
  private readonly mutex = new Mutex();
  private cached: StoredState | null = null;
  private warning: string | null = null;

  constructor(private readonly path: () => string = statePath) {}

  async read(): Promise<StoredState> {
    if (this.cached) return structuredClone(this.cached);
    return this.mutex.run(async () => structuredClone(await this.load()));
  }

  async update<T>(change: (draft: StoredState) => T | Promise<T>): Promise<{ state: StoredState; result: T }> {
    return this.mutex.run(async () => {
      const draft = structuredClone(await this.load());
      const result = await change(draft);
      await writeJsonAtomic(this.path(), draft);
      this.cached = draft;
      return { state: structuredClone(draft), result };
    });
  }

  currentWarning(): string | null {
    return this.warning;
  }

  private async load(): Promise<StoredState> {
    if (this.cached) return this.cached;
    let raw: unknown;
    try {
      raw = await readJson(this.path());
    } catch (error) {
      const backup = `${this.path()}.corrupt.${Date.now()}`;
      await copyFile(this.path(), backup).catch(() => undefined);
      this.warning = `Saved state could not be read (${error instanceof Error ? error.message : String(error)}); backed up to ${backup}.`;
      this.cached = emptyState();
      return this.cached;
    }
    if (raw === undefined) {
      this.cached = emptyState();
      return this.cached;
    }
    const { state, dropped } = salvageState(raw);
    if (dropped) {
      this.warning = "Some saved records were incompatible with this version and were skipped.";
    }
    this.cached = state;
    return this.cached;
  }
}
