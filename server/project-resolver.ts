import { createHash } from "node:crypto";
import { dirname, isAbsolute, normalize, resolve } from "node:path";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { folderName } from "../shared/format";
import { normalizeGitRemoteToRepoKey } from "../shared/sync";
import { run } from "./process";
import { canonicalPathKey } from "./workspace-policy";

type PaseoApi = PluginHandlerContext["paseo"];

export interface ResolvedProject {
  projectId: string;
  projectName: string;
  projectRoot: string;
  repoKey?: string | null;
}

const CACHE_TTL_MS = 60_000;
const WS_CACHE_TTL_MS = 10_000;

export interface PaseoWorkspaceItem {
  workspaceId: string | null;
  name: string;
  path: string;
  workspaceTitle?: string | null;
  projectRoot?: string | null;
}

function pickString(...values: unknown[]): string | null {
  for (const val of values) {
    if (typeof val === "string" && val.trim().length > 0) return val.trim();
  }
  return null;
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
    if (!this.wsCache || Date.now() - this.wsCache.at > WS_CACHE_TTL_MS) {
      const byWorkspace = new Map<string, ResolvedProject>();
      const workspacesByKey = new Map<string, PaseoWorkspaceItem>();
      const projectsById = new Map<string, { id: string; name: string; rootPath: string }>();

      try {
        const projResult = await (
          paseo.projects as { list?: () => Promise<{ entries?: Array<Record<string, unknown>>; projects?: Array<Record<string, unknown>> }> }
        ).list?.();
        for (const raw of projResult?.projects ?? projResult?.entries ?? []) {
          if (!raw || typeof raw !== "object") continue;
          const p = (raw.project && typeof raw.project === "object" ? raw.project : raw) as Record<string, unknown>;
          const id = pickString(p.projectId, p.id);
          const rawRoot = pickString(p.projectRootPath, p.rootPath, p.path);
          const rootPath = rawRoot ? normalize(resolve(rawRoot)) : null;
          const name = pickString(p.projectCustomName, p.projectDisplayName, p.customName, p.displayName, p.name) ?? (rootPath ? folderName(rootPath) : null);
          if (id && rootPath && name) projectsById.set(id, { id, name, rootPath });
        }
      } catch {
        // Fall through so workspace listing can still succeed independently.
      }

      try {
        const wsResult = await (
          paseo.workspaces as { list?: () => Promise<{ entries?: Array<Record<string, unknown>>; workspaces?: Array<Record<string, unknown>> }> }
        ).list?.();
        for (const raw of wsResult?.entries ?? wsResult?.workspaces ?? []) {
          if (!raw || typeof raw !== "object") continue;
          const w = (raw.workspace && typeof raw.workspace === "object" ? raw.workspace : raw) as Record<string, unknown>;
          if (w.internal === true) continue;
          if (typeof w.archivingAt === "string" && w.archivingAt.trim().length > 0) continue;

          const id = pickString(w.id, w.workspaceId);
          if (!id) continue;
          const projectId = pickString(w.projectId);
          const project = projectId ? projectsById.get(projectId) : undefined;
          const rawDir = pickString(w.workspaceDirectory, w.directory, w.cwd);
          const rawProjectRoot = pickString(w.projectRootPath, project?.rootPath);
          const wsDir = rawDir ? normalize(resolve(rawDir)) : null;
          const projRoot = rawProjectRoot ? normalize(resolve(rawProjectRoot)) : null;
          const wsPath = wsDir ?? projRoot;
          const projName = pickString(w.projectCustomName, w.projectDisplayName, project?.name, w.project);
          const isWorktree = Boolean(wsDir && projRoot && canonicalPathKey(wsDir) !== canonicalPathKey(projRoot));
          const wsName =
            isWorktree && wsDir
              ? projName
                ? `${projName} / ${folderName(wsDir)}`
                : folderName(wsDir)
              : projName ?? (wsPath ? folderName(wsPath) : null) ?? pickString(w.name, w.title);
          const branch = pickString(w.branch);
          const rawTitle =
            pickString(w.title) ??
            (typeof w.name === "string" && w.name.trim() && w.name.trim() !== branch ? w.name.trim() : null);
          const workspaceTitle = rawTitle && wsName && rawTitle.toLowerCase() !== wsName.toLowerCase() ? rawTitle : null;

          if (wsPath && wsName) {
            const key = canonicalPathKey(wsPath);
            const existing = workspacesByKey.get(key);
            if (!existing) {
              workspacesByKey.set(key, {
                workspaceId: id,
                name: wsName,
                path: wsPath,
                workspaceTitle,
                ...(isWorktree && projRoot ? { projectRoot: projRoot } : {}),
              });
            } else {
              if (!existing.workspaceTitle && workspaceTitle) {
                existing.workspaceTitle = workspaceTitle;
              }
              if (!existing.projectRoot && isWorktree && projRoot) {
                existing.projectRoot = projRoot;
              }
            }
          }
          if (projRoot) {
            byWorkspace.set(id, {
              projectId: project?.id ?? projectId ?? stableProjectId(projRoot),
              projectName: projName ?? folderName(projRoot),
              projectRoot: projRoot,
            });
          } else if (wsDir) {
            byWorkspace.set(id, {
              projectId: projectId ?? stableProjectId(wsDir),
              projectName: projName ?? folderName(wsDir),
              projectRoot: wsDir,
            });
          }
        }
      } catch {
        // Fall through to git/cwd resolution when daemon API shape differs or is unavailable.
      }

      for (const project of projectsById.values()) {
        const key = canonicalPathKey(project.rootPath);
        if (!workspacesByKey.has(key)) {
          workspacesByKey.set(key, {
            workspaceId: null,
            name: project.name,
            path: project.rootPath,
            workspaceTitle: null,
          });
        }
      }

      this.wsCache = { at: Date.now(), byWorkspace, workspaces: [...workspacesByKey.values()] };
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
