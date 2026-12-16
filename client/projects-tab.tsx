import { useTranslation } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Switch, Text, View } from "react-native";
import { folderName, formatDurationMs, roomTone } from "../shared/format";
import {
  FAMILY_LABEL,
  type AccountView,
  type ProjectGroup,
  type StateView,
  type WorkspaceAssignmentView,
} from "../shared/model";
import { policyOf } from "../shared/policy";
import {
  assignWorkspaceProject,
  removeProjectGroup,
  removeWorkspaceRule,
  setAccountFolders,
  setWorkspaceCollection,
} from "../shared/rpc";
import { AddFolderModal, AddWorkspaceModal, ProjectGroupModal, workspaceSourceLabel } from "./projects-modals";
import { describe, type AccountsStore } from "./store";
import { messages } from "./translations";
import {
  Badge,
  Button,
  Card,
  Checkbox,
  Dot,
  IconButton,
  TABULAR_NUMS,
  toneColor,
  useText,
  type Theme,
} from "./ui";

type EditingGroupState = ProjectGroup | { mode: "new"; initialPaths?: string[] } | null;

export function ProjectsTab({ theme, state, store }: { theme: Theme; state: StateView; store: AccountsStore }) {
  const text = useText(theme);
  const toast = useToast();
  const { t } = useTranslation(messages);
  const [addingFolder, setAddingFolder] = useState(false);
  const [addingWorkspace, setAddingWorkspace] = useState(false);
  const [editingGroup, setEditingGroup] = useState<EditingGroupState>(null);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [busyWorkspacePath, setBusyWorkspacePath] = useState<string | null>(null);

  const isOpenCodex = state.operatingMode === "opencodex";
  const eligibleAccounts = state.accounts.filter((a) => policyOf(a.family).supportsFolderPinning && a.status !== "signed_out");
  const rules = state.accounts.flatMap((account) => account.folders.map((path) => ({ path, account })));
  const recentPaths = [
    ...new Set([
      ...state.workspaces.map((w) => w.path),
      ...state.agents.map((a) => a.cwd).filter((cwd): cwd is string => Boolean(cwd)),
    ]),
  ];

  const activeProject = state.projectGroups.find((g) => g.id === selectedProjectId) ?? state.projectGroups[0] ?? null;
  const linkedToActiveCount = activeProject
    ? state.workspaces.filter((w) => w.projectId === activeProject.id).length
    : 0;
  const collectingCount = state.workspaces.filter((w) => w.collectUsage).length;

  const removeRule = async (account: AccountView, path: string) => {
    try {
      await store.rpc(setAccountFolders, {
        accountId: account.id,
        paths: account.folders.filter((folder) => folder !== path),
      });
      toast.show(`Removed rule for ${folderName(path)}`, { variant: "success" });
    } catch (error) {
      toast.error(describe(error));
    }
  };

  const deleteProject = async (group: ProjectGroup) => {
    try {
      await store.rpc(removeProjectGroup, { groupId: group.id });
      toast.show(`Removed project "${group.name}"`, { variant: "success" });
    } catch (error) {
      toast.error(describe(error));
    }
  };

  const toggleWorkspaceLink = async (ws: WorkspaceAssignmentView, nextValue: boolean) => {
    if (!activeProject) {
      setEditingGroup({ mode: "new", initialPaths: [ws.path] });
      return;
    }
    setBusyWorkspacePath(ws.path);
    try {
      await store.rpc(assignWorkspaceProject, {
        path: ws.path,
        workspaceId: ws.workspaceId,
        projectId: nextValue ? activeProject.id : null,
        label: ws.name,
      });
      toast.show(`${ws.name} → ${nextValue ? activeProject.name : t("unassignedLabel")}`, {
        variant: "success",
      });
    } catch (error) {
      toast.error(describe(error));
    } finally {
      setBusyWorkspacePath(null);
    }
  };

  const toggleWorkspaceCollection = async (ws: WorkspaceAssignmentView, nextValue: boolean) => {
    setBusyWorkspacePath(ws.path);
    try {
      await store.rpc(setWorkspaceCollection, {
        path: ws.path,
        workspaceId: ws.workspaceId,
        collectUsage: nextValue,
        label: ws.name,
      });
      toast.show(
        `${ws.name}: ${nextValue ? t("collectingLabel") : t("collectionOffLabel")}`,
        { variant: "success" },
      );
    } catch (error) {
      toast.error(describe(error));
    } finally {
      setBusyWorkspacePath(null);
    }
  };

  const deleteManualWorkspace = async (ws: WorkspaceAssignmentView) => {
    setBusyWorkspacePath(ws.path);
    try {
      await store.rpc(removeWorkspaceRule, { path: ws.path });
      toast.show(`Removed ${ws.name}`, { variant: "success" });
    } catch (error) {
      toast.error(describe(error));
    } finally {
      setBusyWorkspacePath(null);
    }
  };

  return (
    <View style={{ gap: 20 }}>
      {/* 1. Developer Projects */}
      <View style={{ gap: 10 }}>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
          <View style={{ flex: 1 }}>
            <Text style={text.heading}>{t("projectsSectionTitle")}</Text>
            <Text style={text.small}>{t("projectsSectionDesc")}</Text>
          </View>
          <Button
            theme={theme}
            size="small"
            tone="primary"
            icon="FolderGit2"
            label={t("addProject")}
            onPress={() => setEditingGroup({ mode: "new" })}
          />
        </View>

        {state.projectGroups.length === 0 ? (
          <Card theme={theme}>
            <Text style={text.small}>{t("noProjectsYet")}</Text>
          </Card>
        ) : (
          <Card theme={theme} padding={0}>
            {state.projectGroups.map((group, index) => {
              const isSelected = activeProject?.id === group.id;
              return (
                <View
                  key={group.id}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 10,
                    paddingHorizontal: 14,
                    paddingVertical: 10,
                    borderTopWidth: index > 0 ? 1 : 0,
                    borderTopColor: theme.colors.border,
                    borderLeftWidth: isSelected ? 3 : 0,
                    borderLeftColor: theme.colors.accent,
                    backgroundColor: isSelected ? theme.colors.surface2 : "transparent",
                  }}
                >
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ selected: isSelected }}
                    onPress={() => setSelectedProjectId(group.id)}
                    style={{ flex: 1, minWidth: 0, gap: 3 }}
                  >
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                      <Text style={text.strong} numberOfLines={1}>
                        {group.name}
                      </Text>
                      {isSelected ? <Badge theme={theme} label={t("selectedBadge")} tone="accent" /> : null}
                      <Badge
                        theme={theme}
                        label={`${group.projectPaths.length} ${t("assignedWorkspacesCount")}`}
                        tone={group.projectPaths.length > 0 ? "accent" : "muted"}
                      />
                    </View>
                    {group.projectPaths.length > 0 ? (
                      <Text style={text.small} numberOfLines={2}>
                        {group.projectPaths.map((p) => folderName(p)).join(" · ")}
                      </Text>
                    ) : null}
                  </Pressable>
                  <IconButton theme={theme} icon="Pencil" label={group.name} onPress={() => setEditingGroup(group)} />
                  <IconButton theme={theme} icon="X" label={group.name} onPress={() => void deleteProject(group)} />
                </View>
              );
            })}
          </Card>
        )}
      </View>

      {/* 2. Current Workspaces: Checkbox Project Linking + Per-Workspace Collection Toggle */}
      <View style={{ gap: 10 }}>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
          <View style={{ flex: 1 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <Text style={text.heading}>{t("currentWorkspacesTitle")}</Text>
              {activeProject && state.workspaces.length > 0 ? (
                <Badge
                  theme={theme}
                  label={`${linkedToActiveCount}/${state.workspaces.length} ${t("linkedSummary")}`}
                  tone={linkedToActiveCount > 0 ? "accent" : "muted"}
                />
              ) : null}
              {state.workspaces.length > 0 ? (
                <Badge
                  theme={theme}
                  label={`${collectingCount}/${state.workspaces.length} ${t("collectingSummary")}`}
                  tone={collectingCount === 0 ? "warning" : "ok"}
                />
              ) : null}
            </View>
            <Text style={text.small}>
              {activeProject
                ? `${activeProject.name} — ${t("currentWorkspacesHint")}`
                : t("currentWorkspacesCreateProjectHint")}
            </Text>
          </View>
          <Button
            theme={theme}
            size="small"
            icon="FolderPlus"
            label={t("addWorkspacePath")}
            onPress={() => setAddingWorkspace(true)}
          />
        </View>

        {state.projectGroups.length > 1 ? (
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            {state.projectGroups.map((group) => (
              <Button
                key={group.id}
                theme={theme}
                size="small"
                tone={group.id === activeProject?.id ? "primary" : "secondary"}
                icon="Layers"
                label={`${group.name} (${group.projectPaths.length})`}
                onPress={() => setSelectedProjectId(group.id)}
              />
            ))}
          </View>
        ) : null}

        {state.workspaces.length === 0 ? (
          <Card theme={theme}>
            <Text style={text.small}>{t("noCurrentWorkspacesHint")}</Text>
          </Card>
        ) : (
          <Card theme={theme} padding={0}>
            {state.workspaces.map((ws, index) => {
              const isBusy = busyWorkspacePath === ws.path;
              const isLinked = Boolean(activeProject && ws.projectId === activeProject.id);
              const linkedElsewhere = Boolean(ws.projectId && (!activeProject || ws.projectId !== activeProject.id));
              return (
                <View
                  key={ws.path}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 10,
                    paddingHorizontal: 14,
                    paddingVertical: 11,
                    borderTopWidth: index > 0 ? 1 : 0,
                    borderTopColor: theme.colors.border,
                    backgroundColor: isLinked ? theme.colors.surface2 : "transparent",
                    opacity: ws.collectUsage ? 1 : 0.76,
                  }}
                >
                  <View style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 10, minWidth: 0 }}>
                    <Checkbox
                      theme={theme}
                      checked={isLinked}
                      disabled={isBusy}
                      accessibilityLabel={ws.name}
                      onToggle={(next) => void toggleWorkspaceLink(ws, next)}
                    />
                    <Pressable
                      disabled={isBusy}
                      onPress={() => void toggleWorkspaceLink(ws, !isLinked)}
                      style={{ flex: 1, minWidth: 0, gap: 4 }}
                    >
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                        <Text style={text.strong} numberOfLines={1}>
                          {ws.name}
                        </Text>
                        <Badge
                          theme={theme}
                          label={workspaceSourceLabel(ws.source, t)}
                          tone={ws.source === "paseo" ? "accent" : "muted"}
                        />
                        {ws.collectUsage && ws.todayMs >= 1_000 ? (
                          <Badge
                            theme={theme}
                            label={`${t("presetToday")}: ${formatDurationMs(ws.todayMs)}`}
                            tone="ok"
                          />
                        ) : null}
                        {linkedElsewhere && ws.projectName ? (
                          <Badge
                            theme={theme}
                            label={`${t("linkedToOtherPrefix")}: ${ws.projectName}`}
                            tone="muted"
                          />
                        ) : null}
                      </View>
                      {ws.workspaceTitle ? (
                        <Text style={text.muted} numberOfLines={1}>
                          {ws.workspaceTitle}
                        </Text>
                      ) : null}
                      <Text style={text.small} numberOfLines={1}>
                        {ws.path}
                      </Text>
                    </Pressable>
                  </View>

                  <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                      <Text
                        style={[
                          text.small,
                          TABULAR_NUMS,
                          { color: ws.collectUsage ? theme.colors.statusSuccess : theme.colors.foregroundMuted },
                        ]}
                      >
                        {ws.collectUsage ? t("collectingLabel") : t("collectionOffLabel")}
                      </Text>
                      <Switch
                        accessibilityLabel={`${ws.name} usage collection`}
                        value={ws.collectUsage}
                        disabled={isBusy}
                        onValueChange={(next) => void toggleWorkspaceCollection(ws, next)}
                        trackColor={{ false: theme.colors.surface2, true: theme.colors.accent }}
                        thumbColor={theme.colors.surface0}
                      />
                    </View>

                    {ws.source === "manual" ? (
                      <IconButton
                        theme={theme}
                        icon="X"
                        label={ws.name}
                        disabled={isBusy}
                        onPress={() => void deleteManualWorkspace(ws)}
                      />
                    ) : null}
                  </View>
                </View>
              );
            })}
          </Card>
        )}
      </View>

      {!isOpenCodex ? (
        <>
          {/* 3. Dedicated Folder -> Account Routing Rules */}
          <View style={{ gap: 10 }}>
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
              <View style={{ flex: 1 }}>
                <Text style={text.heading}>{t("folderRulesTitle")}</Text>
                <Text style={text.small}>{t("folderRulesDesc")}</Text>
              </View>
              <Button
                theme={theme}
                size="small"
                tone="primary"
                icon="FolderPlus"
                label={t("addFolderRule")}
                disabled={eligibleAccounts.length === 0}
                onPress={() => setAddingFolder(true)}
              />
            </View>

            {rules.length === 0 ? (
              <Card theme={theme}>
                <Text style={text.small}>{t("noFolderRulesYet")}</Text>
              </Card>
            ) : (
              <Card theme={theme} padding={0}>
                {rules.map(({ path, account }, index) => (
                  <View
                    key={`${account.id}:${path}`}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 10,
                      paddingHorizontal: 14,
                      paddingVertical: 10,
                      borderTopWidth: index > 0 ? 1 : 0,
                      borderTopColor: theme.colors.border,
                    }}
                  >
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text style={text.strong} numberOfLines={1}>
                        {folderName(path)}
                      </Text>
                      <Text style={text.small} numberOfLines={1}>
                        {path}
                      </Text>
                    </View>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                      <Dot color={toneColor(theme, roomTone(account))} size={6} />
                      <Text style={text.small}>{account.label}</Text>
                      <Text style={text.small}>({FAMILY_LABEL[account.family]})</Text>
                    </View>
                    <IconButton theme={theme} icon="X" label={folderName(path)} onPress={() => void removeRule(account, path)} />
                  </View>
                ))}
              </Card>
            )}
          </View>

          {addingFolder ? (
            <AddFolderModal
              theme={theme}
              accounts={eligibleAccounts}
              recentPaths={recentPaths}
              store={store}
              onClose={() => setAddingFolder(false)}
            />
          ) : null}
        </>
      ) : null}
      {addingWorkspace ? (
        <AddWorkspaceModal
          theme={theme}
          projects={state.projectGroups}
          store={store}
          onClose={() => setAddingWorkspace(false)}
        />
      ) : null}
      {editingGroup ? (
        <ProjectGroupModal
          theme={theme}
          initial={"mode" in editingGroup ? null : editingGroup}
          initialPaths={"mode" in editingGroup ? editingGroup.initialPaths : undefined}
          workspaces={state.workspaces}
          store={store}
          onClose={() => setEditingGroup(null)}
        />
      ) : null}
    </View>
  );
}
