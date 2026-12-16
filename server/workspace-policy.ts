import { createHash } from "node:crypto";
import type { WorkspaceCollectionRule } from "../shared/model";
import { normalizeAssignedProjectName } from "../shared/sync";
import { normalizeFolder } from "./routing";

/** Normalizes a workspace path into a canonical comparison key for the host OS. */
export function canonicalPathKey(inputPath: string): string {
  const normalized = normalizeFolder(inputPath);
  return process.platform === "darwin" || process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

export function sameWorkspacePath(a: string, b: string): boolean {
  return canonicalPathKey(a) === canonicalPathKey(b);
}

/**
 * Generates a deterministic cross-device project key from a developer-defined Project name
 * (e.g. "Payment Platform" -> "project:payment-platform-a1b2c3d4e5").
 */
export function normalizeAssignedProjectKey(projectName: string): string {
  const normalized = normalizeAssignedProjectName(projectName);
  const hash = createHash("sha256").update(normalized, "utf8").digest("hex").slice(0, 10);
  const asciiSlug = normalized
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/, "");
  return asciiSlug ? `project:${asciiSlug}-${hash}` : `project:${hash}`;
}

/**
 * Resolves whether usage collection is enabled for a turn or workspace.
 * Matches only the workspace itself (never cascades from parent folders into nested child workspaces):
 * Precedence: exact `workspaceId` match > exact `cwd` match > exact `projectRoot` match > default `true`.
 */
export function isWorkspaceUsageEnabled(
  target: { workspaceId?: string | null; cwd?: string | null; projectRoot?: string | null },
  rules: readonly WorkspaceCollectionRule[],
): boolean {
  if (rules.length === 0) return true;

  const targetWsId = target.workspaceId?.trim();
  if (targetWsId) {
    const byId = rules.find((rule) => rule.workspaceId === targetWsId);
    if (byId) return byId.collectUsage;
  }

  const cwd = target.cwd?.trim();
  if (cwd) {
    const byCwd = rules.find((rule) => sameWorkspacePath(rule.path, cwd));
    if (byCwd) return byCwd.collectUsage;
  }

  const projectRoot = target.projectRoot?.trim();
  if (projectRoot) {
    const byRoot = rules.find((rule) => sameWorkspacePath(rule.path, projectRoot));
    if (byRoot) return byRoot.collectUsage;
  }

  return true;
}
