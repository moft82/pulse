import { useTranslation } from "@getpaseo/plugin/client";
import { Modal, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { folderName, roomTone } from "../shared/format";
import { FAMILY_LABEL, type AccountView, type ProjectGroup, type StateView } from "../shared/model";
import { policyOf } from "../shared/policy";
import { removeProjectGroup, setAccountFolders, upsertProjectGroup } from "../shared/rpc";
import { describe, type AccountsStore } from "./store";
import { messages } from "./translations";
import { Badge, Button, Card, Dot, IconButton, ModalFooter, toneColor, useText, type Theme } from "./ui";

export function ProjectsTab({ theme, state, store }: { theme: Theme; state: StateView; store: AccountsStore }) {
  const text = useText(theme);
  const toast = useToast();
  const { t } = useTranslation(messages);
  const [addingFolder, setAddingFolder] = useState(false);
  const [editingGroup, setEditingGroup] = useState<ProjectGroup | "new" | null>(null);

  const eligibleAccounts = state.accounts.filter((a) => policyOf(a.family).supportsFolderPinning && a.status !== "signed_out");
  const rules = state.accounts.flatMap((account) => account.folders.map((path) => ({ path, account })));
  const recentPaths = [...new Set(state.agents.map((a) => a.cwd).filter((cwd): cwd is string => Boolean(cwd)))];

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

  const deleteGroup = async (group: ProjectGroup) => {
    try {
      await store.rpc(removeProjectGroup, { groupId: group.id });
      toast.show(`Removed group "${group.name}"`, { variant: "success" });
    } catch (error) {
      toast.error(describe(error));
    }
  };

  return (
    <View style={{ gap: 18 }}>
      {/* Client / Task Groups (multi-repo rollup) */}
      <View style={{ gap: 10 }}>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
          <View style={{ flex: 1 }}>
            <Text style={text.heading}>{t("groupsTitle")}</Text>
            <Text style={text.small}>{t("groupsDesc")}</Text>
          </View>
          <Button theme={theme} size="small" tone="primary" icon="Layers" label={t("addGroup")} onPress={() => setEditingGroup("new")} />
        </View>

        {state.projectGroups.length === 0 ? (
          <Card theme={theme}>
            <Text style={text.small}>{t("noGroupsYet")}</Text>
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
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                    <Text style={text.strong} numberOfLines={1}>
                      {group.name}
                    </Text>
                    <Badge theme={theme} label={`${group.projectPaths.length}`} tone="accent" />
                  </View>
                  <Text style={text.small} numberOfLines={2}>
                    {group.projectPaths.join(" · ")}
                  </Text>
                </View>
                <IconButton theme={theme} icon="Pencil" label={group.name} onPress={() => setEditingGroup(group)} />
                <IconButton theme={theme} icon="X" label={group.name} onPress={() => void deleteGroup(group)} />
              </View>
            ))}
          </Card>
        )}
      </View>

      {/* Dedicated Folder -> Account Routing Rules */}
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
      {editingGroup ? (
        <ProjectGroupModal
          theme={theme}
          initial={editingGroup === "new" ? null : editingGroup}
          recentPaths={recentPaths}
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
  recentPaths,
  store,
  onClose,
}: {
  theme: Theme;
  initial: ProjectGroup | null;
  recentPaths: readonly string[];
  store: AccountsStore;
  onClose(): void;
}) {
  const text = useText(theme);
  const { t } = useTranslation(messages);
  const toast = useToast();
  const [name, setName] = useState(initial?.name ?? "");
  const [pathsText, setPathsText] = useState(initial?.projectPaths.join("\n") ?? "");
  const [saving, setSaving] = useState(false);

  const appendPath = (p: string) => {
    const existing = pathsText
      .split(/[\n,]/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (existing.includes(p)) return;
    setPathsText([...existing, p].join("\n"));
  };

  const save = async () => {
    const projectPaths = pathsText
      .split(/[\n,]/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (!name.trim() || projectPaths.length === 0) return;
    setSaving(true);
    try {
      await store.rpc(upsertProjectGroup, {
        ...(initial ? { id: initial.id } : {}),
        name: name.trim(),
        projectPaths,
      });
      toast.show(`Saved group "${name.trim()}"`, { variant: "success" });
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
    <Modal title={initial ? t("editGroupTitle") : t("newGroupTitle")} open onOpenChange={(open) => !open && onClose()}>
      <Modal.Content>
        <View style={{ gap: 12 }}>
          <Text style={text.small}>{t("groupNameLabel")}</Text>
          <TextInput
            value={name}
            onChangeText={setName}
            placeholder={t("groupNamePlaceholder")}
            placeholderTextColor={theme.colors.foregroundMuted}
            style={inputStyle}
          />
          <Text style={text.small}>{t("groupPathsLabel")}</Text>
          <TextInput
            value={pathsText}
            onChangeText={setPathsText}
            multiline
            numberOfLines={4}
            placeholder={"~/work/project-api\n~/work/project-web"}
            placeholderTextColor={theme.colors.foregroundMuted}
            style={[inputStyle, { minHeight: 88, textAlignVertical: "top" }]}
          />
          {recentPaths.length > 0 ? (
            <View style={{ gap: 6 }}>
              <Text style={text.small}>{t("recentPathsLabel")}</Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {recentPaths.slice(0, 8).map((p) => (
                  <Button key={p} theme={theme} size="small" icon="Plus" label={folderName(p)} onPress={() => appendPath(p)} />
                ))}
              </View>
            </View>
          ) : null}
          <ModalFooter>
            <Button theme={theme} label={t("cancel")} disabled={saving} onPress={onClose} />
            <Button
              theme={theme}
              tone="primary"
              busy={saving}
              label={saving ? t("saving") : t("saveGroup")}
              disabled={!name.trim() || !pathsText.trim()}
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
            {accounts.map((account) => (
              <Pressable
                key={account.id}
                onPress={() => setSelectedId(account.id)}
                style={{
                  padding: 10,
                  borderRadius: 8,
                  borderWidth: 1,
                  borderColor: selectedId === account.id ? theme.colors.accent : theme.colors.border,
                  backgroundColor: theme.colors.surface0,
                  flexDirection: "row",
                  justifyContent: "space-between",
                }}
              >
                <Text style={text.strong}>{account.label}</Text>
                <Text style={text.small}>{FAMILY_LABEL[account.family]}</Text>
              </Pressable>
            ))}
          </View>
          <ModalFooter>
            <Button theme={theme} label={t("cancel")} disabled={saving} onPress={onClose} />
            <Button
              theme={theme}
              tone="primary"
              busy={saving}
              label={saving ? t("saving") : t("saveRule")}
              disabled={!path.trim()}
              onPress={() => void save()}
            />
          </ModalFooter>
        </View>
      </Modal.Content>
    </Modal>
  );
}
