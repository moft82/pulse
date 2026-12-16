import { useTranslation } from "@getpaseo/plugin/client";
import { Modal, ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Switch, Text, View } from "react-native";
import { folderName } from "../shared/format";
import {
  FAMILY_LABEL,
  type AccountView,
  type ProjectGroup,
  type WorkspaceAssignmentView,
} from "../shared/model";
import {
  assignWorkspaceProject,
  setAccountFolders,
  setWorkspaceCollection,
  upsertProjectGroup,
} from "../shared/rpc";
import { describe, type AccountsStore } from "./store";
import { messages } from "./translations";
import { Badge, Button, Checkbox, ModalFooter, useText, type Theme } from "./ui";

const SOURCE_TRANSLATION_KEY: Record<
  WorkspaceAssignmentView["source"],
  "sourcePaseo" | "sourceAgent" | "sourceLedger" | "sourceManual"
> = {
  paseo: "sourcePaseo",
  agent: "sourceAgent",
  ledger: "sourceLedger",
  manual: "sourceManual",
};

export function workspaceSourceLabel(
  src: WorkspaceAssignmentView["source"],
  t: (key: "sourcePaseo" | "sourceAgent" | "sourceLedger" | "sourceManual") => string,
): string {
  return t(SOURCE_TRANSLATION_KEY[src]);
}

export function ProjectGroupModal({
  theme,
  initial,
  initialPaths,
  workspaces,
  store,
  onClose,
}: {
  theme: Theme;
  initial: ProjectGroup | null;
  initialPaths?: readonly string[];
  workspaces: readonly WorkspaceAssignmentView[];
  store: AccountsStore;
  onClose(): void;
}) {
  const text = useText(theme);
  const { t } = useTranslation(messages);
  const toast = useToast();
  const [name, setName] = useState(initial?.name ?? "");
  const [selectedPaths, setSelectedPaths] = useState<string[]>([...(initial?.projectPaths ?? initialPaths ?? [])]);
  const [showManualPaths, setShowManualPaths] = useState(false);
  const [manualText, setManualText] = useState("");
  const [saving, setSaving] = useState(false);

  const knownSet = new Set(workspaces.map((w) => w.path));
  const extraInitialPaths = selectedPaths.filter((p) => !knownSet.has(p));
  const totalCheckableCount = workspaces.length + extraInitialPaths.length;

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

          <View style={{ gap: 6 }}>
            <Text style={text.small}>
              {t("selectWorkspacesLabel")} ({selectedPaths.length}/{totalCheckableCount})
            </Text>
            {totalCheckableCount === 0 ? (
              <Text style={text.small}>{t("noCurrentWorkspacesHint")}</Text>
            ) : (
              <ScrollView style={{ maxHeight: 260 }} contentContainerStyle={{ gap: 6 }}>
                {workspaces.map((ws) => {
                  const selected = selectedPaths.includes(ws.path);
                  const otherProject =
                    ws.projectName && ws.projectId && ws.projectId !== initial?.id ? ws.projectName : null;
                  return (
                    <View
                      key={ws.path}
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 10,
                        paddingHorizontal: 10,
                        paddingVertical: 8,
                        borderRadius: 8,
                        borderWidth: 1,
                        borderColor: selected ? theme.colors.accent : theme.colors.border,
                        backgroundColor: selected ? theme.colors.surface2 : theme.colors.surface0,
                      }}
                    >
                      <Checkbox
                        theme={theme}
                        checked={selected}
                        accessibilityLabel={ws.name}
                        onToggle={() => toggleWorkspacePath(ws.path)}
                      />
                      <Pressable
                        onPress={() => toggleWorkspacePath(ws.path)}
                        style={{ flex: 1, minWidth: 0, gap: 2 }}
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
                          {otherProject ? (
                            <Badge theme={theme} label={`${t("linkedToOtherPrefix")}: ${otherProject}`} tone="muted" />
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
                  );
                })}
                {extraInitialPaths.map((p) => {
                  const selected = selectedPaths.includes(p);
                  return (
                    <View
                      key={p}
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 10,
                        paddingHorizontal: 10,
                        paddingVertical: 8,
                        borderRadius: 8,
                        borderWidth: 1,
                        borderColor: selected ? theme.colors.accent : theme.colors.border,
                        backgroundColor: selected ? theme.colors.surface2 : theme.colors.surface0,
                      }}
                    >
                      <Checkbox
                        theme={theme}
                        checked={selected}
                        accessibilityLabel={folderName(p)}
                        onToggle={() => toggleWorkspacePath(p)}
                      />
                      <Pressable
                        onPress={() => toggleWorkspacePath(p)}
                        style={{ flex: 1, minWidth: 0, gap: 2 }}
                      >
                        <Text style={text.strong} numberOfLines={1}>
                          {folderName(p)}
                        </Text>
                        <Text style={text.small} numberOfLines={1}>
                          {p}
                        </Text>
                      </Pressable>
                    </View>
                  );
                })}
              </ScrollView>
            )}
          </View>

          {showManualPaths ? (
            <View style={{ gap: 6 }}>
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
            </View>
          ) : (
            <View style={{ alignItems: "flex-start" }}>
              <Button
                theme={theme}
                size="small"
                icon="FolderPlus"
                label={t("addManualPathsToggle")}
                onPress={() => setShowManualPaths(true)}
              />
            </View>
          )}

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

export function AddWorkspaceModal({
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

export function AddFolderModal({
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
