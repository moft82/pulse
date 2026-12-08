import { createHash } from "node:crypto";
import { dirname, isAbsolute, normalize, resolve } from "node:path";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { folderName } from "../shared/format";
import { normalizeGitRemoteToRepoKey } from "../shared/sync";
import { run } from "./process";

type PaseoApi = PluginHandlerContext["paseo"];

export interface ResolvedProject {
  projectId: string;
  projectName: string;
  projectRoot: string;
  repoKey?: string | null;
}

const CACHE_TTL_MS = 60_000;

export interface PaseoWorkspaceItem {
  workspaceId: string;
  name: string;
  path: string;
}

interface WorkspaceCacheEntry {
  at: number;
  byWorkspace: Map<string, ResolvedProject>;
  workspaces: PaseoWorkspaceItem[];
}

/**
 * Normalizes any agent's `(workspaceId, cwd)` onto a single canonical project identity so multiple
 * git worktrees of the same repository aggregate under one project.
 */
export class ProjectResolver {
  private wsCache: WorkspaceCacheEntry | null = null;
  private readonly gitRootCache = new Map<string, { at: number; root: string | null }>();
  private readonly gitRepoCache = new Map<string, { at: number; repoKey: string | null }>();

  async resolve(input: { workspaceId: string | null; cwd: string }, paseo?: PaseoApi): Promise<ResolvedProject> {
    if (input.workspaceId && paseo) {
      const fromPaseo = await this.resolveFromPaseo(input.workspaceId, paseo);
      if (fromPaseo) {
        const repoKey = await this.resolveGitRepoKey(fromPaseo.projectRoot);
        return { ...fromPaseo, ...(repoKey ? { repoKey } : {}) };
      }
    }

    const cleanCwd = normalize(resolve(input.cwd || "."));
    const gitRoot = await this.resolveGitCommonRoot(cleanCwd);
    const projectRoot = gitRoot ?? cleanCwd;
    const repoKey = await this.resolveGitRepoKey(projectRoot);
    return {
      projectId: stableProjectId(projectRoot),
      projectName: folderName(projectRoot),
      projectRoot,
      ...(repoKey ? { repoKey } : {}),
    };
  }

  async listPaseoWorkspaces(paseo: PaseoApi): Promise<PaseoWorkspaceItem[]> {
    await this.refreshPaseoWorkspaces(paseo);
    return [...(this.wsCache?.workspaces ?? [])];
  }

  private async resolveFromPaseo(workspaceId: string, paseo: PaseoApi): Promise<ResolvedProject | null> {
    await this.refreshPaseoWorkspaces(paseo);
    return this.wsCache?.byWorkspace.get(workspaceId) ?? null;
  }

  private async refreshPaseoWorkspaces(paseo: PaseoApi): Promise<void> {
    if (!this.wsCache || Date.now() - this.wsCache.at > CACHE_TTL_MS) {
      const byWorkspace = new Map<string, ResolvedProject>();
      const workspaces: PaseoWorkspaceItem[] = [];
      try {
        const wsResult = await (
          paseo.workspaces as { list?: () => Promise<{ entries?: Array<Record<string, unknown>>; workspaces?: Array<Record<string, unknown>> }> }
        ).list?.();
        const projResult = await (
          paseo.projects as { list?: () => Promise<{ entries?: Array<Record<string, unknown>>; projects?: Array<Record<string, unknown>> }> }
        ).list?.();
        const projectsById = new Map<string, { id: string; name: string; rootPath: string }>();
        for (const p of projResult?.entries ?? projResult?.projects ?? []) {
          const id = typeof p.id === "string" ? p.id : null;
          const rootPath = typeof p.rootPath === "string" ? p.rootPath : typeof p.path === "string" ? p.path : null;
          const name = typeof p.name === "string" && p.name.trim() ? p.name.trim() : rootPath ? folderName(rootPath) : null;
          if (id && rootPath && name) projectsById.set(id, { id, name, rootPath: normalize(resolve(rootPath)) });
        }
        for (const w of wsResult?.entries ?? wsResult?.workspaces ?? []) {
          const id = typeof w.id === "string" ? w.id : null;
          const projectId = typeof w.projectId === "string" ? w.projectId : null;
          const cwd = typeof w.cwd === "string" ? normalize(resolve(w.cwd)) : null;
          if (!id) continue;
          const project = projectId ? projectsById.get(projectId) : undefined;
          const wsPath = cwd ?? project?.rootPath ?? null;
          if (wsPath) {
            const wsName = typeof w.name === "string" && w.name.trim() ? w.name.trim() : folderName(wsPath);
            workspaces.push({ workspaceId: id, name: wsName, path: wsPath });
          }
          if (project) {
            byWorkspace.set(id, { projectId: project.id, projectName: project.name, projectRoot: project.rootPath });
          } else if (cwd) {
            byWorkspace.set(id, {
              projectId: projectId ?? stableProjectId(cwd),
              projectName: typeof w.name === "string" && w.name.trim() ? w.name.trim() : folderName(cwd),
              projectRoot: cwd,
            });
          }
        }
      } catch {
        // Fall through to git/cwd resolution when daemon API shape differs or is unavailable.
      }
      this.wsCache = { at: Date.now(), byWorkspace, workspaces };
    }
  }

  private async resolveGitCommonRoot(cwd: string): Promise<string | null> {
    const cached = this.gitRootCache.get(cwd);
    if (cached && Date.now() - cached.at < CACHE_TTL_MS * 5) return cached.root;
    let root: string | null = null;
    try {
      const result = await run("git", ["rev-parse", "--git-common-dir"], { cwd, timeoutMs: 3_000 });
      if (result.code === 0) {
        const raw = result.stdout.trim();
        if (raw) {
          const commonDir = isAbsolute(raw) ? normalize(raw) : normalize(resolve(cwd, raw));
          // For standard repos and worktrees, `--git-common-dir` points to `<repo>/.git`.
          root = commonDir.endsWith("/.git") || commonDir.endsWith("\\.git") ? dirname(commonDir) : commonDir;
        }
      }
    } catch {
      root = null;
    }
    this.gitRootCache.set(cwd, { at: Date.now(), root });
    return root;
  }

  async resolveGitRepoKey(cwd: string): Promise<string | null> {
    const cached = this.gitRepoCache.get(cwd);
    if (cached && Date.now() - cached.at < CACHE_TTL_MS * 5) return cached.repoKey;
    let repoKey: string | null = null;
    try {
      const result = await run("git", ["config", "--get", "remote.origin.url"], { cwd, timeoutMs: 3_000 });
      if (result.code === 0) {
        repoKey = normalizeGitRemoteToRepoKey(result.stdout);
      }
    } catch {
      repoKey = null;
    }
    this.gitRepoCache.set(cwd, { at: Date.now(), repoKey });
    return repoKey;
  }
}

export function stableProjectId(rootPath: string): string {
  const normalized = process.platform === "darwin" || process.platform === "win32" ? rootPath.toLowerCase() : rootPath;
  return `proj_${createHash("sha256").update(normalized).digest("hex").slice(0, 12)}`;
}
