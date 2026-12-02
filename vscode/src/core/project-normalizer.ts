import { createHash } from "node:crypto";
import { basename, dirname, resolve } from "node:path";
import { run as runCommand } from "./process";

export interface ResolvedProject {
  projectId: string;
  projectName: string;
  projectRoot: string;
}

const CACHE_TTL_MS = 5 * 60_000;
const cache = new Map<string, { at: number; value: ResolvedProject }>();

function makeProject(root: string): ResolvedProject {
  const normalized = resolve(root);
  const projectId = createHash("sha256").update(normalized).digest("hex").slice(0, 12);
  const projectName = basename(normalized) || normalized;
  return { projectId, projectName, projectRoot: normalized };
}

/**
 * Resolves any working directory (including Git worktrees or subdirectories)
 * to a single canonical repository root so parallel worktrees roll up together.
 */
export async function resolveProject(cwd: string | null | undefined): Promise<ResolvedProject> {
  if (!cwd?.trim()) {
    return { projectId: "unknown", projectName: "Unknown workspace", projectRoot: "unknown" };
  }
  const normalized = resolve(cwd.trim());
  const cached = cache.get(normalized);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.value;

  let canonical = normalized;
  try {
    const res = await runCommand("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
      cwd: normalized,
      timeoutMs: 2_500,
    });
    if (res.code === 0) {
      const commonDir = res.stdout.trim();
      if (commonDir && basename(commonDir) === ".git") {
        canonical = dirname(commonDir);
      } else if (commonDir) {
        canonical = commonDir;
      }
    }
  } catch {
    // Non-git folder: fall back to the directory itself.
  }

  const value = makeProject(canonical);
  cache.set(normalized, { at: Date.now(), value });
  return value;
}
