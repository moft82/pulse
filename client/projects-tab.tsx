import { useTranslation } from "@getpaseo/plugin/client";
import { Modal, TextInput, useToast } from "@getpaseo/plugin/client/ui";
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
  upsertProjectGroup,
} from "../shared/rpc";
import { describe, type AccountsStore } from "./store";
import { messages } from "./translations";
import { Badge, Button, Card, Dot, IconButton, ModalFooter, TABULAR_NUMS, toneColor, useText, type Theme } from "./ui";

export function ProjectsTab({ theme, state, store }: { theme: Theme; state: StateView; store: AccountsStore }) {
  const text = useText(theme);
  const toast = useToast();
  const { t } = useTranslation(messages);
  const [addingFolder, setAddingFolder] = useState(false);
  const [addingWorkspace, setAddingWorkspace] = useState(false);
  const [editingGroup, setEditingGroup] = useState<ProjectGroup | "new" | null>(null);
  const [assigningWorkspace, setAssigningWorkspace] = useState<WorkspaceAssignmentView | null>(null);
  const [busyWorkspacePath, setBusyWorkspacePath] = useState<string | null>(null);

  const eligibleAccounts = state.accounts.filter((a) => policyOf(a.family).supportsFolderPinning && a.status !== "signed_out");
  const rules = state.accounts.flatMap((account) => account.folders.map((path) => ({ path, account })));
  const recentPaths = [
    ...new Set([
      ...state.workspaces.map((w) => w.path),
      ...state.agents.map((a) => a.cwd).filter((cwd): cwd is string => Boolean(cwd)),
    ]),
  ];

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

  const sourceLabel = (src: WorkspaceAssignmentView["source"]): string => {
    if (src === "paseo") return t("sourcePaseo");
    if (src === "agent") return t("sourceAgent");
    if (src === "ledger") return t("sourceLedger");
    return t("sourceManual");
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
            onPress={() => setEditingGroup("new")}
          />
        </View>

        {state.projectGroups.length === 0 ? (
          <Card theme={theme}>
            <Text style={text.small}>{t("noProjectsYet")}</Text>
          </Card>
        ) : (
          <Card theme={theme} padding={0}>
            {state.projectGroups.map((group, index) => (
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
                }}
              >
                <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                    <Text style={text.strong} numberOfLines={1}>
                      {group.name}
                    </Text>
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
                </View>
                <IconButton theme={theme} icon="Pencil" label={group.name} onPress={() => setEditingGroup(group)} />
                <IconButton theme={theme} icon="X" label={group.name} onPress={() => void deleteProject(group)} />
              </View>
            ))}
          </Card>
        )}
      </View>

      {/* 2. Workspaces: Project Assignment + Per-Workspace Collection Toggle */}
      <View style={{ gap: 10 }}>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
          <View style={{ flex: 1 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <Text style={text.heading}>{t("workspacesSectionTitle")}</Text>
              {state.workspaces.length > 0 ? (
                <Badge
                  theme={theme}
                  label={`${collectingCount}/${state.workspaces.length} ${t("collectingSummary")}`}
                  tone={collectingCount === 0 ? "warning" : "ok"}
                />
              ) : null}
            </View>
            <Text style={text.small}>{t("workspacesSectionDesc")}</Text>
          </View>
          <Button
            theme={theme}
            size="small"
            icon="FolderPlus"
            label={t("addWorkspacePath")}
            onPress={() => setAddingWorkspace(true)}
          />
        </View>

        {state.workspaces.length === 0 ? (
          <Card theme={theme}>
            <Text style={text.small}>{t("noWorkspacesYet")}</Text>
          </Card>
        ) : (
          <Card theme={theme} padding={0}>
            {state.workspaces.map((ws, index) => {
              const isBusy = busyWorkspacePath === ws.path;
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
                    opacity: ws.collectUsage ? 1 : 0.72,
                  }}
                >
                  <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                      <Text style={text.strong} numberOfLines={1}>
                        {ws.name}
                      </Text>
                      <Badge theme={theme} label={sourceLabel(ws.source)} tone="muted" />
                      {ws.collectUsage && ws.todayMs >= 1_000 ? (
                        <Badge
                          theme={theme}
                          label={`${t("presetToday")}: ${formatDurationMs(ws.todayMs)}`}
                          tone="ok"
                        />
                      ) : null}
                    </View>
                    <Text style={text.small} numberOfLines={1}>
                      {ws.path}
                    </Text>
                  </View>

                  <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                    <Button
                      theme={theme}
                      size="small"
                      tone={ws.projectName ? "secondary" : "primary"}
                      icon="Layers"
                      disabled={isBusy}
                      label={ws.projectName ?? t("unassignedLabel")}
                      onPress={() => setAssigningWorkspace(ws)}
                    />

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
      {addingWorkspace ? (
        <AddWorkspaceModal
          theme={theme}
          projects={state.projectGroups}
          store={store}
          onClose={() => setAddingWorkspace(false)}
        />
      ) : null}
      {assigningWorkspace ? (
        <AssignProjectModal
          theme={theme}
          workspace={assigningWorkspace}
          projects={state.projectGroups}
          store={store}
          onCreateProject={() => {
            setAssigningWorkspace(null);
            setEditingGroup("new");
          }}
          onClose={() => setAssigningWorkspace(null)}
        />
      ) : null}
      {editingGroup ? (
        <ProjectGroupModal
          theme={theme}
          initial={editingGroup === "new" ? null : editingGroup}
          workspaces={state.workspaces}
          store={store}
          onClose={() => setEditingGroup(null)}
        />
      ) : null}
    </View>
  );
}

function ProjectGroupModal({
  theme,
  initial,
  workspaces,
  store,
  onClose,
}: {
  theme: Theme;
  initial: ProjectGroup | null;
  workspaces: readonly WorkspaceAssignmentView[];
  store: AccountsStore;
  onClose(): void;
}) {
  const text = useText(theme);
  const { t } = useTranslation(messages);
  const toast = useToast();
  const [name, setName] = useState(initial?.name ?? "");
  const [selectedPaths, setSelectedPaths] = useState<string[]>(initial?.projectPaths ?? []);
  const [manualText, setManualText] = useState("");
  const [saving, setSaving] = useState(false);

  const knownSet = new Set(workspaces.map((w) => w.path));
  const extraInitialPaths = selectedPaths.filter((p) => !knownSet.has(p));

  const toggleWorkspacePath = (path: string) => {
    setSelectedPaths((prev) => (prev.includes(path) ? prev.filter((p) => p !== path) : [...prev, path]));
  };

  const save = async () => {
    const manualPaths = manualText
      .split(/[\n,]/)
      .map((s) => s.trim())
      .filter(Boolean);
    const projectPaths = [...new Set([...selectedPaths, ...manualPaths])];
    if (!name.trim()) return;
    setSaving(true);
    try {
      await store.rpc(upsertProjectGroup, {
        ...(initial ? { id: initial.id } : {}),
        name: name.trim(),
        projectPaths,
      });
      toast.show(`Saved project "${name.trim()}"`, { variant: "success" });
      onClose();
    } catch (error) {
      toast.error(describe(error));
    } finally {
      setSaving(false);
    }
  };

  const inputStyle = {
    color: theme.colors.foreground,
    backgroundColor: theme.colors.surface0,
    borderColor: theme.colors.border,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
  };

  return (
    <Modal title={initial ? t("editProjectTitle") : t("newProjectTitle")} open onOpenChange={(open) => !open && onClose()}>
      <Modal.Content>
        <View style={{ gap: 12 }}>
          <Text style={text.small}>{t("projectNameLabel")}</Text>
          <TextInput
            value={name}
            onChangeText={setName}
            placeholder={t("projectNamePlaceholder")}
            placeholderTextColor={theme.colors.foregroundMuted}
            style={inputStyle}
          />

          {workspaces.length > 0 ? (
            <View style={{ gap: 6 }}>
              <Text style={text.small}>{t("selectWorkspacesLabel")}</Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {workspaces.map((ws) => {
                  const selected = selectedPaths.includes(ws.path);
                  return (
                    <Button
                      key={ws.path}
                      theme={theme}
                      size="small"
                      tone={selected ? "primary" : "secondary"}
                      icon={selected ? "Check" : "Plus"}
                      label={ws.name}
                      onPress={() => toggleWorkspacePath(ws.path)}
                    />
                  );
                })}
              </View>
            </View>
          ) : null}

          {extraInitialPaths.length > 0 ? (
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              {extraInitialPaths.map((p) => (
                <Button
                  key={p}
                  theme={theme}
                  size="small"
                  tone="primary"
                  icon="Check"
                  label={folderName(p)}
                  onPress={() => toggleWorkspacePath(p)}
                />
              ))}
            </View>
          ) : null}

          <Text style={text.small}>{t("manualPathsOptionalLabel")}</Text>
          <TextInput
            value={manualText}
            onChangeText={setManualText}
            multiline
            numberOfLines={3}
            placeholder={"~/work/project-api\n~/work/project-web"}
            placeholderTextColor={theme.colors.foregroundMuted}
            style={[inputStyle, { minHeight: 72, textAlignVertical: "top" }]}
          />

          <ModalFooter>
            <Button theme={theme} label={t("cancel")} disabled={saving} onPress={onClose} />
            <Button
              theme={theme}
              tone="primary"
              busy={saving}
              label={saving ? t("saving") : t("saveProject")}
              disabled={!name.trim()}
              onPress={() => void save()}
            />
          </ModalFooter>
        </View>
      </Modal.Content>
    </Modal>
  );
}

function AssignProjectModal({
  theme,
  workspace,
  projects,
  store,
  onCreateProject,
  onClose,
}: {
  theme: Theme;
  workspace: WorkspaceAssignmentView;
  projects: readonly ProjectGroup[];
  store: AccountsStore;
  onCreateProject(): void;
  onClose(): void;
}) {
  const text = useText(theme);
  const { t } = useTranslation(messages);
  const toast = useToast();
  const [saving, setSaving] = useState(false);

  const assign = async (projectId: string | null, projectLabel: string) => {
    setSaving(true);
    try {
      await store.rpc(assignWorkspaceProject, {
        path: workspace.path,
        workspaceId: workspace.workspaceId,
        projectId,
        label: workspace.name,
      });
      toast.show(`${workspace.name} → ${projectLabel}`, { variant: "success" });
      onClose();
    } catch (error) {
      toast.error(describe(error));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal title={t("assignProjectTitle")} open onOpenChange={(open) => !open && onClose()}>
      <Modal.Content>
        <View style={{ gap: 12 }}>
          <View style={{ gap: 2 }}>
            <Text style={text.strong}>{workspace.name}</Text>
            <Text style={text.small}>{workspace.path}</Text>
          </View>

          {projects.length === 0 ? (
            <View style={{ gap: 8 }}>
              <Text style={text.small}>{t("createProjectFirstHint")}</Text>
              <Button theme={theme} tone="primary" icon="Plus" label={t("addProject")} onPress={onCreateProject} />
            </View>
          ) : (
            <View style={{ gap: 6 }}>
              <Pressable
                disabled={saving}
                onPress={() => void assign(null, t("unassignedLabel"))}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  padding: 10,
                  borderRadius: 8,
                  borderWidth: 1,
                  borderColor: workspace.projectId === null ? theme.colors.accent : theme.colors.border,
                  backgroundColor: workspace.projectId === null ? theme.colors.surface2 : theme.colors.surface0,
                }}
              >
                <Text style={text.body}>{t("unassignedLabel")}</Text>
                <Text style={text.small}>{workspace.projectId === null ? "Selected" : ""}</Text>
              </Pressable>

              {projects.map((proj) => {
                const selected = workspace.projectId === proj.id;
                return (
                  <Pressable
                    key={proj.id}
                    disabled={saving}
                    onPress={() => void assign(proj.id, proj.name)}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      padding: 10,
                      borderRadius: 8,
                      borderWidth: 1,
                      borderColor: selected ? theme.colors.accent : theme.colors.border,
                      backgroundColor: selected ? theme.colors.surface2 : theme.colors.surface0,
                    }}
                  >
                    <Text style={text.strong}>{proj.name}</Text>
                    <Text style={text.small}>
                      {selected ? "Selected" : `${proj.projectPaths.length} ${t("assignedWorkspacesCount")}`}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          )}

          <ModalFooter>
            <Button theme={theme} label={t("cancel")} disabled={saving} onPress={onClose} />
          </ModalFooter>
        </View>
      </Modal.Content>
    </Modal>
  );
}

function AddWorkspaceModal({
  theme,
  projects,
  store,
  onClose,
}: {
  theme: Theme;
  projects: readonly ProjectGroup[];
  store: AccountsStore;
  onClose(): void;
}) {
  const text = useText(theme);
  const { t } = useTranslation(messages);
  const toast = useToast();
  const [path, setPath] = useState("");
  const [projectId, setProjectId] = useState<string | null>(projects[0]?.id ?? null);
  const [collectUsage, setCollectUsage] = useState(true);
  const [saving, setSaving] = useState(false);

  const save = async () => {
    const cleanPath = path.trim();
    if (!cleanPath) return;
    setSaving(true);
    try {
      await store.rpc(setWorkspaceCollection, {
        path: cleanPath,
        collectUsage,
      });
      if (projectId) {
        await store.rpc(assignWorkspaceProject, {
          path: cleanPath,
          projectId,
        });
      }
      toast.show(`Added ${folderName(cleanPath)}`, { variant: "success" });
      onClose();
    } catch (error) {
      toast.error(describe(error));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal title={t("addWorkspaceTitle")} open onOpenChange={(open) => !open && onClose()}>
      <Modal.Content>
        <View style={{ gap: 12 }}>
          <Text style={text.small}>{t("workspacePathLabel")}</Text>
          <TextInput
            value={path}
            onChangeText={setPath}
            placeholder="~/work/my-service"
            placeholderTextColor={theme.colors.foregroundMuted}
            style={{
              color: theme.colors.foreground,
              backgroundColor: theme.colors.surface0,
              borderColor: theme.colors.border,
              borderWidth: 1,
              borderRadius: 8,
              paddingHorizontal: 10,
              paddingVertical: 8,
            }}
          />

          {projects.length > 0 ? (
            <View style={{ gap: 6 }}>
              <Text style={text.small}>{t("assignProjectTitle")}</Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                <Button
                  theme={theme}
                  size="small"
                  tone={projectId === null ? "primary" : "secondary"}
                  label={t("unassignedLabel")}
                  onPress={() => setProjectId(null)}
                />
                {projects.map((p) => (
                  <Button
                    key={p.id}
                    theme={theme}
                    size="small"
                    tone={projectId === p.id ? "primary" : "secondary"}
                    label={p.name}
                    onPress={() => setProjectId(p.id)}
                  />
                ))}
              </View>
            </View>
          ) : null}

          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingTop: 4 }}>
            <Text style={text.body}>{t("collectingLabel")}</Text>
            <Switch
              value={collectUsage}
              onValueChange={setCollectUsage}
              trackColor={{ false: theme.colors.surface2, true: theme.colors.accent }}
              thumbColor={theme.colors.surface0}
            />
          </View>

          <ModalFooter>
            <Button theme={theme} label={t("cancel")} disabled={saving} onPress={onClose} />
            <Button
              theme={theme}
              tone="primary"
              busy={saving}
              label={saving ? t("saving") : t("addWorkspacePath")}
              disabled={!path.trim()}
              onPress={() => void save()}
            />
          </ModalFooter>
        </View>
      </Modal.Content>
    </Modal>
  );
}

function AddFolderModal({
  theme,
  accounts,
  recentPaths,
  store,
  onClose,
}: {
  theme: Theme;
  accounts: readonly AccountView[];
  recentPaths: readonly string[];
  store: AccountsStore;
  onClose(): void;
}) {
  const text = useText(theme);
  const { t } = useTranslation(messages);
  const toast = useToast();
  const [path, setPath] = useState("");
  const [selectedId, setSelectedId] = useState<string>(accounts[0]?.id ?? "");
  const [saving, setSaving] = useState(false);

  const save = async () => {
    const account = accounts.find((a) => a.id === selectedId);
    if (!account || !path.trim()) return;
    setSaving(true);
    try {
      await store.rpc(setAccountFolders, { accountId: account.id, paths: [...account.folders, path.trim()] });
      toast.show(`Pinned ${folderName(path.trim())} to ${account.label}`, { variant: "success" });
      onClose();
    } catch (error) {
      toast.error(describe(error));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal title={t("pinFolderTitle")} open onOpenChange={(open) => !open && onClose()}>
      <Modal.Content>
        <View style={{ gap: 12 }}>
          <Text style={text.small}>{t("folderPathLabel")}</Text>
          <TextInput
            value={path}
            onChangeText={setPath}
            placeholder="~/work/client-project"
            placeholderTextColor={theme.colors.foregroundMuted}
            style={{
              color: theme.colors.foreground,
              backgroundColor: theme.colors.surface0,
              borderColor: theme.colors.border,
              borderWidth: 1,
              borderRadius: 8,
              paddingHorizontal: 10,
              paddingVertical: 8,
            }}
          />
          {recentPaths.length > 0 ? (
            <View style={{ gap: 6 }}>
              <Text style={text.small}>{t("recentPathsLabel")}</Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {recentPaths.slice(0, 8).map((p) => (
                  <Button key={p} theme={theme} size="small" icon="Folder" label={folderName(p)} onPress={() => setPath(p)} />
                ))}
              </View>
            </View>
          ) : null}
          <Text style={text.small}>{t("dedicatedAccountLabel")}</Text>
          <View style={{ gap: 6 }}>
            {accounts.map((a) => {
              const selected = a.id === selectedId;
              return (
                <Pressable
                  key={a.id}
                  onPress={() => setSelectedId(a.id)}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    padding: 10,
                    borderRadius: 8,
                    borderWidth: 1,
                    borderColor: selected ? theme.colors.accent : theme.colors.border,
                    backgroundColor: selected ? theme.colors.surface2 : theme.colors.surface0,
                  }}
                >
                  <Text style={text.strong}>
                    {a.label} ({FAMILY_LABEL[a.family]})
                  </Text>
                  <Text style={text.small}>{selected ? "Selected" : ""}</Text>
                </Pressable>
              );
            })}
          </View>
          <ModalFooter>
            <Button theme={theme} label={t("cancel")} disabled={saving} onPress={onClose} />
            <Button
              theme={theme}
              tone="primary"
              busy={saving}
              label={saving ? t("saving") : t("saveRule")}
              disabled={!path.trim() || !selectedId}
              onPress={() => void save()}
            />
          </ModalFooter>
        </View>
      </Modal.Content>
    </Modal>
  );
}
