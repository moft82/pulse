import { randomUUID } from "node:crypto";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { folderName } from "../shared/format";
import type { WorkspaceAssignmentView } from "../shared/model";
import { normalizeFolder } from "./routing";
import type { StateStore, StoredState } from "./state";
import { matchProjectGroup, type TimeTracker } from "./time-tracker";
import { canonicalPathKey, isWorkspaceUsageEnabled, sameWorkspacePath } from "./workspace-policy";

type PaseoApi = PluginHandlerContext["paseo"];

const SOURCE_RANK: Record<WorkspaceAssignmentView["source"], number> = {
  paseo: 0,
  agent: 1,
  ledger: 2,
  manual: 3,
};

export async function buildWorkspaceViews(input: {
  paseo: PaseoApi;
  state: StoredState;
  listedAgents: ReadonlyArray<{ cwd?: string | null; workspaceId?: string | null }>;
  today: { byWorkspace: Record<string, number>; byProjectRoot: Record<string, number> };
  now: number;
  timeTracker: TimeTracker;
}): Promise<WorkspaceAssignmentView[]> {
  const { paseo, state, listedAgents, today, now, timeTracker } = input;
  const wsMap = new Map<
    string,
    {
      path: string;
      workspaceId: string | null;
      name: string;
      workspaceTitle: string | null;
      projectRoot: string | null;
      source: WorkspaceAssignmentView["source"];
    }
  >();

  const addWorkspaceCandidate = (item: {
    path: string;
    workspaceId: string | null;
    name: string;
    workspaceTitle?: string | null;
    projectRoot?: string | null;
    source: WorkspaceAssignmentView["source"];
    preferLabel?: boolean;
  }) => {
    const norm = normalizeFolder(item.path);
    const key = canonicalPathKey(norm);
    const existing = wsMap.get(key);
    const title = item.workspaceTitle?.trim() || null;
    const projectRoot = item.projectRoot ? normalizeFolder(item.projectRoot) : null;
    if (!existing) {
      wsMap.set(key, {
        path: norm,
        workspaceId: item.workspaceId,
        name: item.name.trim() || folderName(norm),
        workspaceTitle: title,
        projectRoot,
        source: item.source,
      });
      return;
    }
    if (!existing.workspaceId && item.workspaceId) {
      existing.workspaceId = item.workspaceId;
    }
    if (!existing.workspaceTitle && title) {
      existing.workspaceTitle = title;
    }
    if (!existing.projectRoot && projectRoot) {
      existing.projectRoot = projectRoot;
    }
    if (item.preferLabel && existing.source === "manual" && item.name.trim()) {
      existing.name = item.name.trim();
    }
  };

  for (const pw of await timeTracker.listPaseoWorkspaces(paseo)) {
    addWorkspaceCandidate({
      path: pw.path,
      workspaceId: pw.workspaceId,
      name: pw.name,
      workspaceTitle: pw.workspaceTitle ?? null,
      projectRoot: pw.projectRoot ?? null,
      source: "paseo",
    });
  }
  for (const agent of listedAgents) {
    if (!agent.cwd) continue;
    addWorkspaceCandidate({
      path: agent.cwd,
      workspaceId: agent.workspaceId ?? null,
      name: folderName(agent.cwd),
      source: "agent",
    });
  }
  for (const known of await timeTracker.knownWorkspaceRoots(now)) {
    addWorkspaceCandidate({
      path: known.path,
      workspaceId: known.workspaceId,
      name: known.name,
      source: "ledger",
    });
  }
  for (const rule of state.workspaceSettings) {
    addWorkspaceCandidate({
      path: rule.path,
      workspaceId: rule.workspaceId,
      name: rule.label ?? folderName(rule.path),
      source: "manual",
      preferLabel: Boolean(rule.label),
    });
  }
  for (const grp of state.projectGroups) {
    for (const grpPath of grp.projectPaths) {
      addWorkspaceCandidate({
        path: grpPath,
        workspaceId: null,
        name: folderName(grpPath),
        source: "manual",
      });
    }
  }

  return [...wsMap.values()]
    .map((ws) => {
      const assigned = matchProjectGroup(ws.path, state.projectGroups);
      const collectUsage = isWorkspaceUsageEnabled(
        { workspaceId: ws.workspaceId, cwd: ws.path, projectRoot: ws.projectRoot ?? ws.path },
        state.workspaceSettings,
      );
      const rawTodayMs =
        (ws.workspaceId ? today.byWorkspace[ws.workspaceId] : undefined) ??
        today.byProjectRoot[canonicalPathKey(ws.path)] ??
        0;
      return {
        path: ws.path,
        workspaceId: ws.workspaceId,
        name: ws.name,
        workspaceTitle: ws.workspaceTitle,
        projectId: assigned?.id ?? null,
        projectName: assigned?.name ?? null,
        collectUsage,
        source: ws.source,
        todayMs: collectUsage ? rawTodayMs : 0,
      };
    })
    .sort((a, b) => SOURCE_RANK[a.source] - SOURCE_RANK[b.source] || b.todayMs - a.todayMs || a.name.localeCompare(b.name));
}

export async function upsertProjectGroup(
  store: StateStore,
  input: { id?: string; name: string; projectPaths?: string[] },
): Promise<{ id: string }> {
  const normalizedPaths = [...new Set((input.projectPaths ?? []).map((p) => normalizeFolder(p)))];
  const { result } = await store.update((draft) => {
    const id = input.id
      ? draft.projectGroups.find((g) => g.id === input.id)?.id ?? input.id
      : `grp_${randomUUID().slice(0, 8)}`;
    // Ensure single-project ownership: strip newly claimed paths from all other projects.
    for (const group of draft.projectGroups) {
      if (group.id === id) continue;
      group.projectPaths = group.projectPaths.filter(
        (existingPath) => !normalizedPaths.some((claimed) => sameWorkspacePath(existingPath, claimed)),
      );
    }
    const existing = draft.projectGroups.find((g) => g.id === id);
    if (existing) {
      existing.name = input.name.trim();
      existing.projectPaths = normalizedPaths;
      return existing.id;
    }
    draft.projectGroups.push({ id, name: input.name.trim(), projectPaths: normalizedPaths });
    return id;
  });
  return { id: result };
}

export async function removeProjectGroup(store: StateStore, groupId: string): Promise<void> {
  await store.update((draft) => {
    draft.projectGroups = draft.projectGroups.filter((g) => g.id !== groupId);
  });
}

export async function assignWorkspaceProject(
  store: StateStore,
  input: { path: string; workspaceId?: string | null; projectId: string | null; label?: string | null },
): Promise<void> {
  const normalized = normalizeFolder(input.path);
  await store.update((draft) => {
    for (const group of draft.projectGroups) {
      group.projectPaths = group.projectPaths.filter((p) => !sameWorkspacePath(p, normalized));
    }
    if (input.projectId !== null) {
      const target = draft.projectGroups.find((g) => g.id === input.projectId);
      if (!target) throw new Error("Project not found.");
      target.projectPaths.push(normalized);
    }
    const existingRule = draft.workspaceSettings.find(
      (r) => (input.workspaceId && r.workspaceId === input.workspaceId) || sameWorkspacePath(r.path, normalized),
    );
    if (!existingRule) {
      if (input.projectId !== null) {
        draft.workspaceSettings.push({
          path: normalized,
          workspaceId: input.workspaceId ?? null,
          collectUsage: true,
          label: input.label ?? null,
        });
      }
    } else {
      if (!existingRule.workspaceId && input.workspaceId) existingRule.workspaceId = input.workspaceId;
      if (!existingRule.label && input.label) existingRule.label = input.label;
    }
  });
}

export async function setWorkspaceCollection(
  store: StateStore,
  timeTracker: TimeTracker,
  input: { path: string; workspaceId?: string | null; collectUsage: boolean; label?: string | null },
): Promise<void> {
  const normalized = normalizeFolder(input.path);
  const { state } = await store.update((draft) => {
    const existing = draft.workspaceSettings.find(
      (r) => (input.workspaceId && r.workspaceId === input.workspaceId) || sameWorkspacePath(r.path, normalized),
    );
    if (existing) {
      existing.path = normalized;
      existing.collectUsage = input.collectUsage;
      if (input.workspaceId !== undefined) existing.workspaceId = input.workspaceId ?? existing.workspaceId;
      if (input.label !== undefined && input.label !== null) existing.label = input.label;
    } else {
      draft.workspaceSettings.push({
        path: normalized,
        workspaceId: input.workspaceId ?? null,
        collectUsage: input.collectUsage,
        label: input.label ?? null,
      });
    }
  });
  if (!input.collectUsage) {
    await timeTracker.discardInFlightMatching(
      { path: normalized, workspaceId: input.workspaceId ?? null },
      state.workspaceSettings,
    );
  }
}

export async function removeWorkspaceRule(store: StateStore, path: string): Promise<void> {
  const normalized = normalizeFolder(path);
  await store.update((draft) => {
    draft.workspaceSettings = draft.workspaceSettings.filter((r) => !sameWorkspacePath(r.path, normalized));
    for (const group of draft.projectGroups) {
      group.projectPaths = group.projectPaths.filter((p) => !sameWorkspacePath(p, normalized));
    }
  });
}
