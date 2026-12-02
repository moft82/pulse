import { copyFile, mkdir, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { FamilySchema, ProjectGroupSchema, UsageSchema, type Usage } from "../shared/model";
import { policyOf } from "../shared/policy";
import { readJson } from "./json-file";
import { paseoHome, timeLedgerDir } from "./paths";
import { FolderRuleSchema, StoredAccountSchema, findAccount, type StoredAccount, type StoredState } from "./state";

export function legacyDataDir(): string {
  return join(paseoHome(), "paseo-accounts");
}

export function legacyDataDirs(): string[] {
  return [join(paseoHome(), "paseo-accounts-pro"), join(paseoHome(), "paseo-accounts")];
}

export interface LegacyImportResult {
  importedAccounts: string[];
  updatedMainAccounts: string[];
  importedFolders: number;
}

async function dirExists(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Non-destructively imports existing accounts, labels, defaults, and folder rules from
 * `jgreys/paseo-accounts` (`~/.paseo/paseo-accounts/state.json`).
 *
 * Managed accounts keep their original `home` path so macOS Claude Keychain items (keyed by
 * sha256 of `CLAUDE_CONFIG_DIR`) and Codex `auth.json` continue working with zero re-login.
 * Because `removeHome()` refuses to delete paths outside `paseo-accounts-pro/homes/`, removing
 * an imported account later unregisters it safely without deleting the original directory.
 */
export async function importLegacyStateInto(
  draft: StoredState,
  options: { legacyDir?: string; checkDirExists?: (path: string) => Promise<boolean> } = {},
): Promise<LegacyImportResult> {
  const result: LegacyImportResult = { importedAccounts: [], updatedMainAccounts: [], importedFolders: 0 };
  const dir = options.legacyDir ?? legacyDataDir();
  const exists = options.checkDirExists ?? dirExists;
  const raw = await readJson(join(dir, "state.json")).catch(() => undefined);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return result;

  const source = raw as Record<string, unknown>;
  const rawAccounts = Array.isArray(source.accounts) ? source.accounts : [];
  const seenImported = new Set(draft.importedLegacyIds);

  for (const item of rawAccounts) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const familyParsed = FamilySchema.safeParse(rec.family);
    if (!familyParsed.success) continue;
    const family = familyParsed.data;
    const policy = policyOf(family);

    const parsed = StoredAccountSchema.safeParse(rec);
    if (!parsed.success) continue;
    const legacy: StoredAccount = parsed.data;

    // 1. Main account: adopt custom label / metadata if our main account still has its generic placeholder.
    if (legacy.kind === "main") {
      const current = draft.accounts.find((a) => a.family === family && a.kind === "main");
      if (current && !seenImported.has(legacy.id)) {
        if ((current.autoLabel || current.label === "CLI login") && legacy.label && legacy.label !== "CLI login") {
          current.label = legacy.label;
          current.autoLabel = legacy.autoLabel;
          result.updatedMainAccounts.push(current.id);
        }
        if (!current.email && legacy.email) current.email = legacy.email;
        if (!current.plan && legacy.plan) current.plan = legacy.plan;
        if (!current.organization && legacy.organization) current.organization = legacy.organization;
        if (!current.identity && legacy.identity) current.identity = legacy.identity;
        current.priority = legacy.priority;
        seenImported.add(legacy.id);
      }
      continue;
    }

    // 2. Managed account: only import for families whose vendor policy allows multi-account.
    if (!policy.supportsMultiAccount) continue;
    if (seenImported.has(legacy.id)) continue;
    if (!legacy.home || !(await exists(legacy.home))) continue;

    const duplicate = draft.accounts.find(
      (a) =>
        a.id === legacy.id ||
        (a.family === family && a.home === legacy.home) ||
        (a.family === family && legacy.identity !== null && a.identity === legacy.identity),
    );
    seenImported.add(legacy.id);
    if (duplicate) continue;

    draft.accounts.push({
      ...legacy,
      // Keep original home path intact for macOS Keychain & auth.json compatibility.
      home: legacy.home,
    });
    result.importedAccounts.push(legacy.id);
  }

  // 3. Defaults: adopt legacy default if we haven't chosen one yet and the target account exists.
  if (source.defaults && typeof source.defaults === "object" && !Array.isArray(source.defaults)) {
    for (const [famKey, accountId] of Object.entries(source.defaults as Record<string, unknown>)) {
      if (typeof accountId !== "string") continue;
      const fam = FamilySchema.safeParse(famKey);
      if (!fam.success || draft.defaults[fam.data]) continue;
      if (findAccount(draft, accountId)) draft.defaults[fam.data] = accountId;
    }
  }

  // 4. Folder rules: import rules pointing to accounts present in our state (for policy-allowed families).
  if (Array.isArray(source.folders)) {
    for (const entry of source.folders) {
      const rule = FolderRuleSchema.safeParse(entry);
      if (!rule.success) continue;
      const account = findAccount(draft, rule.data.accountId);
      if (!account || !policyOf(account.family).supportsFolderPinning) continue;
      const dup = draft.folders.some((existing) => existing.path === rule.data.path && existing.accountId === rule.data.accountId);
      if (!dup) {
        draft.folders.push(rule.data);
        result.importedFolders += 1;
      }
    }
  }

  // 5. Project groups (from prior paseo-accounts-pro installs): import non-destructively.
  if (Array.isArray(source.projectGroups)) {
    for (const entry of source.projectGroups) {
      const group = ProjectGroupSchema.safeParse(entry);
      if (!group.success) continue;
      if (!draft.projectGroups.some((existing) => existing.id === group.data.id || existing.name === group.data.name)) {
        draft.projectGroups.push(group.data);
      }
    }
  }

  draft.importedLegacyIds = [...seenImported];
  return result;
}

/** Copies prior `paseo-accounts-pro/time-ledger/*.jsonl` files non-destructively if missing in `paseo-pulse`. */
export async function migratePriorTimeLedgers(
  sourceDir: string = join(paseoHome(), "paseo-accounts-pro", "time-ledger"),
  targetDir: string = timeLedgerDir(),
): Promise<number> {
  if (!(await dirExists(sourceDir))) return 0;
  let files: string[];
  try {
    files = (await readdir(sourceDir)).filter((f) => f.endsWith(".jsonl"));
  } catch {
    return 0;
  }
  if (files.length === 0) return 0;
  await mkdir(targetDir, { recursive: true, mode: 0o700 });
  let copied = 0;
  for (const file of files) {
    const dest = join(targetDir, file);
    try {
      await stat(dest);
    } catch {
      await copyFile(join(sourceDir, file), dest).catch(() => undefined);
      copied += 1;
    }
  }
  return copied;
}

/** Loads cached usage snapshots from legacy `usage.json` so imported cards populate right away. */
export async function loadLegacyUsageReadings(legacyDir: string = legacyDataDir()): Promise<Map<string, Usage>> {
  const readings = new Map<string, Usage>();
  const saved = await readJson(join(legacyDir, "usage.json")).catch(() => undefined);
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) return readings;
  for (const [accountId, value] of Object.entries(saved)) {
    const parsed = UsageSchema.safeParse(value);
    if (parsed.success) readings.set(accountId, parsed.data);
  }
  return readings;
}
