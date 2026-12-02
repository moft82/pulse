import { stat } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { AccountKindSchema, AccountPrioritySchema, FAMILIES, FamilySchema, ProjectGroupSchema, UsageSchema, type Family, type ProjectGroup, type Usage } from "../../../shared/model";
import { policyOf } from "../../../shared/policy";
import { Mutex, readJson, writeJsonAtomic } from "./json-file";
import { normalizePath, paseoCandidateDirs, statePath, usageCachePath } from "./paths";

export const PulseAccountSchema = z.object({
  id: z.string(),
  family: FamilySchema,
  label: z.string(),
  kind: AccountKindSchema,
  home: z.string().nullable(),
  email: z.string().nullable().default(null),
  plan: z.string().nullable().default(null),
  organization: z.string().nullable().default(null),
  priority: AccountPrioritySchema.default("normal"),
  disabled: z.boolean().default(false),
  createdAt: z.string(),
});
export type PulseAccount = z.infer<typeof PulseAccountSchema>;

export const FolderPinSchema = z.object({
  path: z.string(),
  accountId: z.string(),
});
export type FolderPin = z.infer<typeof FolderPinSchema>;

export const PulseStateSchema = z.object({
  version: z.literal(1).default(1),
  accounts: z.array(PulseAccountSchema).default([]),
  activeByFamily: z.record(z.string(), z.string()).default({}),
  folderPins: z.array(FolderPinSchema).default([]),
  projectGroups: z.array(ProjectGroupSchema).default([]),
  importedIds: z.array(z.string()).default([]),
});
export type PulseState = z.infer<typeof PulseStateSchema>;

const DEFAULT_LABELS: Record<Family, string> = {
  claude: "Claude CLI",
  codex: "Codex CLI",
  agy: "Antigravity CLI",
  grok: "Grok CLI",
};

async function dirExists(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

export class PulseStateStore {
  private readonly lock = new Mutex();
  private readonly fileFn: () => string;

  constructor(fileFn: () => string = statePath) {
    this.fileFn = fileFn;
  }

  async read(): Promise<PulseState> {
    const raw = await readJson(this.fileFn());
    const parsed = PulseStateSchema.safeParse(raw ?? {});
    const state = parsed.success ? parsed.data : PulseStateSchema.parse({});
    this.ensureMainAccounts(state);
    return state;
  }

  async update<T>(mutator: (draft: PulseState) => T | Promise<T>): Promise<{ state: PulseState; result: T }> {
    return this.lock.run(async () => {
      const state = await this.read();
      const result = await mutator(state);
      this.ensureMainAccounts(state);
      await writeJsonAtomic(this.fileFn(), state);
      return { state, result };
    });
  }

  private ensureMainAccounts(state: PulseState): void {
    const now = new Date().toISOString();
    for (const family of FAMILIES) {
      if (!state.accounts.some((a) => a.family === family && a.kind === "main")) {
        state.accounts.push({
          id: `${family}-main`,
          family,
          label: DEFAULT_LABELS[family],
          kind: "main",
          home: null,
          email: null,
          plan: null,
          organization: null,
          priority: "normal",
          disabled: false,
          createdAt: now,
        });
      }
      if (!state.activeByFamily[family]) {
        state.activeByFamily[family] = `${family}-main`;
      }
    }
  }

  /**
   * Non-destructively imports existing managed accounts, labels, folder rules, and project groups
   * from `~/.paseo/paseo-pulse`, `~/.paseo/paseo-accounts-pro`, or `~/.paseo/paseo-accounts`
   * so users with existing isolated homes get zero-relogin setup in VS Code.
   */
  async importFromPaseo(candidateDirs: readonly string[] = paseoCandidateDirs()): Promise<{ imported: number; usage: Map<string, Usage> }> {
    let importedCount = 0;
    const usageOut = new Map<string, Usage>();

    for (const dir of candidateDirs) {
      const raw = await readJson(join(dir, "state.json")).catch(() => undefined);
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
      const source = raw as Record<string, unknown>;

      await this.update(async (draft) => {
        const seen = new Set(draft.importedIds);
        const rawAccounts = Array.isArray(source.accounts) ? source.accounts : [];

        for (const item of rawAccounts) {
          if (!item || typeof item !== "object") continue;
          const rec = item as Record<string, unknown>;
          const fam = FamilySchema.safeParse(rec.family);
          if (!fam.success) continue;
          const family = fam.data;
          const policy = policyOf(family);
          const id = typeof rec.id === "string" ? rec.id : null;
          const label = typeof rec.label === "string" ? rec.label : null;
          const kind = rec.kind === "main" || rec.kind === "managed" ? rec.kind : null;
          const home = typeof rec.home === "string" ? rec.home : null;
          if (!id || !kind) continue;

          if (kind === "main") {
            const current = draft.accounts.find((a) => a.family === family && a.kind === "main");
            if (current && !seen.has(id)) {
              if (label && label !== "CLI login" && current.label === DEFAULT_LABELS[family]) {
                current.label = label;
              }
              if (typeof rec.email === "string" && !current.email) current.email = rec.email;
              if (typeof rec.plan === "string" && !current.plan) current.plan = rec.plan;
              if (typeof rec.organization === "string" && !current.organization) current.organization = rec.organization;
              seen.add(id);
            }
            continue;
          }

          if (!policy.supportsMultiAccount || seen.has(id)) continue;
          if (!home || !(await dirExists(home))) continue;

          seen.add(id);
          const dup = draft.accounts.some((a) => a.id === id || (a.family === family && a.home === home));
          if (dup) continue;

          draft.accounts.push({
            id,
            family,
            label: label ?? id,
            kind: "managed",
            home,
            email: typeof rec.email === "string" ? rec.email : null,
            plan: typeof rec.plan === "string" ? rec.plan : null,
            organization: typeof rec.organization === "string" ? rec.organization : null,
            priority: rec.priority === "first" || rec.priority === "last" ? rec.priority : "normal",
            disabled: Boolean(rec.disabled),
            createdAt: typeof rec.createdAt === "string" ? rec.createdAt : new Date().toISOString(),
          });
          importedCount += 1;
        }

        if (Array.isArray(source.folders)) {
          for (const entry of source.folders) {
            if (!entry || typeof entry !== "object") continue;
            const e = entry as Record<string, unknown>;
            if (typeof e.path !== "string" || typeof e.accountId !== "string") continue;
            const acc = draft.accounts.find((a) => a.id === e.accountId);
            if (!acc || !policyOf(acc.family).supportsFolderPinning) continue;
            const norm = normalizePath(e.path);
            if (!draft.folderPins.some((p) => p.path === norm && p.accountId === e.accountId)) {
              draft.folderPins.push({ path: norm, accountId: e.accountId });
            }
          }
        }

        if (Array.isArray(source.projectGroups)) {
          for (const entry of source.projectGroups) {
            const parsed = ProjectGroupSchema.safeParse(entry);
            if (!parsed.success) continue;
            if (!draft.projectGroups.some((g) => g.id === parsed.data.id || g.name === parsed.data.name)) {
              draft.projectGroups.push(parsed.data);
            }
          }
        }

        draft.importedIds = [...seen];
      });

      const rawUsage = await readJson(join(dir, "usage.json")).catch(() => undefined);
      if (rawUsage && typeof rawUsage === "object" && !Array.isArray(rawUsage)) {
        for (const [accId, val] of Object.entries(rawUsage)) {
          const parsed = UsageSchema.safeParse(val);
          if (parsed.success && !usageOut.has(accId)) usageOut.set(accId, parsed.data);
        }
      }
    }

    return { imported: importedCount, usage: usageOut };
  }
}

export async function loadUsageCache(file: string = usageCachePath()): Promise<Map<string, Usage>> {
  const out = new Map<string, Usage>();
  const raw = await readJson(file).catch(() => undefined);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [id, val] of Object.entries(raw)) {
    const parsed = UsageSchema.safeParse(val);
    if (parsed.success) out.set(id, parsed.data);
  }
  return out;
}

export async function saveUsageCache(map: ReadonlyMap<string, Usage>, file: string = usageCachePath()): Promise<void> {
  await writeJsonAtomic(file, Object.fromEntries(map.entries()));
}

/** Resolves the effective account for a family given an optional workspace path. */
export function resolveActiveAccount(
  state: PulseState,
  family: Family,
  workspacePath?: string | null,
): PulseAccount | undefined {
  const policy = policyOf(family);
  if (workspacePath && policy.supportsFolderPinning) {
    const norm = normalizePath(workspacePath);
    // Longest matching folder pin wins
    let bestPin: { len: number; account: PulseAccount } | null = null;
    for (const pin of state.folderPins) {
      const pinNorm = normalizePath(pin.path);
      if (norm === pinNorm || norm.startsWith(`${pinNorm}/`) || norm.startsWith(`${pinNorm}\\`)) {
        const acc = state.accounts.find((a) => a.id === pin.accountId && a.family === family && !a.disabled);
        if (acc && (!bestPin || pinNorm.length > bestPin.len)) {
          bestPin = { len: pinNorm.length, account: acc };
        }
      }
    }
    if (bestPin) return bestPin.account;
  }

  const activeId = state.activeByFamily[family];
  const active = state.accounts.find((a) => a.id === activeId && a.family === family && !a.disabled);
  if (active) return active;
  return state.accounts.find((a) => a.family === family && !a.disabled) ?? state.accounts.find((a) => a.family === family);
}
