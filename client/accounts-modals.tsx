import { openExternalUrl, useTranslation } from "@getpaseo/plugin/client";
import { Modal, TextInput, copyText, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { FAMILY_LABEL, type AccountView, type Family, type StateView } from "../shared/model";
import { policyOf } from "../shared/policy";
import { resolveProviderIconId } from "../shared/provider-icons";
import { cancelLogin, removeAccount, renameAccount, signOutAccount, startLogin, submitLoginCode } from "../shared/rpc";
import { ProviderIcon } from "./provider-icon";
import { describe, type AccountsStore } from "./store";
import { messages } from "./translations";
import { Button, Card, ModalFooter, useText, type Theme } from "./ui";

export function RenameModal({
  theme,
  account,
  store,
  onClose,
}: {
  theme: Theme;
  account: AccountView;
  store: AccountsStore;
  onClose(): void;
}) {
  const { t } = useTranslation(messages);
  const toast = useToast();
  const iconId = resolveProviderIconId(account.family);
  const [label, setLabel] = useState(account.label);
  const [saving, setSaving] = useState(false);

  const save = async () => {
    if (!label.trim()) return;
    setSaving(true);
    try {
      await store.rpc(renameAccount, { accountId: account.id, label: label.trim() });
      toast.show(t("renamedToast").replace("{label}", label.trim()), { variant: "success" });
      onClose();
    } catch (error) {
      toast.error(describe(error));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      title={t("renameTitle")}
      icon={iconId ? <ProviderIcon id={iconId} size={18} theme={theme} /> : undefined}
      open
      onOpenChange={(open) => !open && onClose()}
    >
      <Modal.Content>
        <View style={{ gap: 12 }}>
          <TextInput
            value={label}
            onChangeText={setLabel}
            maxLength={40}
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
          <ModalFooter>
            <Button theme={theme} label={t("cancel")} disabled={saving} onPress={onClose} />
            <Button theme={theme} tone="primary" busy={saving} label={t("save")} disabled={!label.trim()} onPress={() => void save()} />
          </ModalFooter>
        </View>
      </Modal.Content>
    </Modal>
  );
}

export function ConfirmAccountModal({
  theme,
  account,
  action,
  store,
  onClose,
}: {
  theme: Theme;
  account: AccountView;
  action: "remove" | "signout";
  store: AccountsStore;
  onClose(): void;
}) {
  const text = useText(theme);
  const { t } = useTranslation(messages);
  const toast = useToast();
  const iconId = resolveProviderIconId(account.family);
  const [busy, setBusy] = useState(false);

  const run = async () => {
    setBusy(true);
    try {
      if (action === "remove") {
        await store.rpc(removeAccount, { accountId: account.id });
        toast.show(t("removedToast").replace("{label}", account.label), { variant: "success" });
      } else {
        await store.rpc(signOutAccount, { accountId: account.id });
        toast.show(t("signedOutToast").replace("{label}", account.label), { variant: "success" });
      }
      onClose();
    } catch (error) {
      toast.error(describe(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={action === "remove" ? t("confirmRemoveTitle") : t("confirmSignOutTitle")}
      icon={iconId ? <ProviderIcon id={iconId} size={18} theme={theme} /> : undefined}
      open
      onOpenChange={(open) => !open && onClose()}
    >
      <Modal.Content>
        <View style={{ gap: 12 }}>
          <Text style={text.body}>
            {(action === "remove" ? t("confirmRemoveBody") : t("confirmSignOutBody"))
              .replace("{label}", account.label)
              .replace("{provider}", FAMILY_LABEL[account.family])}
          </Text>
          <ModalFooter>
            <Button theme={theme} label={t("cancel")} disabled={busy} onPress={onClose} />
            <Button theme={theme} tone="danger" busy={busy} label={t("confirmAction")} onPress={() => void run()} />
          </ModalFooter>
        </View>
      </Modal.Content>
    </Modal>
  );
}

export function AddAccountModal({
  theme,
  family,
  accountId,
  accountLabel,
  state,
  store,
  onClose,
}: {
  theme: Theme;
  family: Family;
  accountId?: string;
  accountLabel?: string;
  state: StateView;
  store: AccountsStore;
  onClose(): void;
}) {
  const text = useText(theme);
  const { t } = useTranslation(messages);
  const toast = useToast();
  const iconId = resolveProviderIconId(family);
  const [loginId, setLoginId] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);

  const login = state.logins.find((l) => l.id === loginId) ?? null;

  useEffect(() => {
    if (!loginId) return;
    return store.watchClosely();
  }, [loginId, store]);

  useEffect(() => {
    if (login?.step === "done") {
      toast.show(t("connectedToast").replace("{label}", accountLabel ?? FAMILY_LABEL[family]), { variant: "success" });
      onClose();
    }
  }, [login?.step, accountLabel, family, onClose, t, toast]);

  const begin = async (method: "browser" | "code") => {
    setBusy(true);
    try {
      const started = await store.rpc(startLogin, { family, method, ...(accountId ? { accountId } : {}) });
      setLoginId(started.id);
    } catch (error) {
      toast.error(describe(error));
    } finally {
      setBusy(false);
    }
  };

  const sendCode = async () => {
    if (!loginId || !code.trim()) return;
    setBusy(true);
    try {
      await store.rpc(submitLoginCode, { loginId, code: code.trim() });
      setCode("");
    } catch (error) {
      toast.error(describe(error));
    } finally {
      setBusy(false);
    }
  };

  const cancel = async () => {
    if (loginId) await store.rpc(cancelLogin, { loginId }).catch(() => undefined);
    onClose();
  };

  const activeUrl = login?.codeUrl ?? login?.url ?? null;

  return (
    <Modal
      title={
        accountLabel
          ? t("signInAccountTitle")
              .replace("{label}", accountLabel)
              .replace("{provider}", FAMILY_LABEL[family])
          : t("addAccountTitle").replace("{provider}", FAMILY_LABEL[family])
      }
      icon={iconId ? <ProviderIcon id={iconId} size={18} theme={theme} /> : undefined}
      open
      onOpenChange={(open) => !open && void cancel()}
    >
      <Modal.Content>
        {!login ? (
          <View style={{ gap: 12 }}>
            <Text style={text.body}>
              {t("addAccountHint").replace("{provider}", FAMILY_LABEL[family])}
            </Text>
            {policyOf(family).policyNote ? <Text style={text.small}>{policyOf(family).policyNote}</Text> : null}
            <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
              {state.browserSignIn ? (
                <Button theme={theme} tone="primary" label={t("browserSignInBtn")} disabled={busy} onPress={() => void begin("browser")} />
              ) : null}
              <Button theme={theme} tone={state.browserSignIn ? "secondary" : "primary"} label={t("deviceSignInBtn")} disabled={busy} onPress={() => void begin("code")} />
            </View>
          </View>
        ) : (
          <View style={{ gap: 12 }}>
            <Text style={text.strong}>{t("loginStatusLabel").replace("{step}", login.step)}</Text>
            {login.message ? <Text style={text.muted}>{login.message}</Text> : null}
            {login.userCode ? (
              <Card theme={theme} padding={10}>
                <Text style={text.small}>{t("deviceCodeLabel")}</Text>
                <Text style={[text.title, { letterSpacing: 2 }]}>{login.userCode}</Text>
                <Button
                  theme={theme}
                  size="small"
                  label={t("copyCodeBtn")}
                  onPress={() => void copyText(login.userCode!).then(() => toast.show(t("copiedCodeToast"), { variant: "success" }))}
                />
              </Card>
            ) : null}
            {activeUrl ? (
              <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
                <Button theme={theme} tone="primary" label={t("openSignInLinkBtn")} onPress={() => void openExternalUrl(activeUrl)} />
                <Button
                  theme={theme}
                  label={t("copyLinkBtn")}
                  onPress={() => void copyText(activeUrl).then(() => toast.show(t("copiedLinkToast"), { variant: "success" }))}
                />
              </View>
            ) : null}
            {login.codeUrl ? (
              <View style={{ gap: 8 }}>
                <TextInput
                  value={code}
                  onChangeText={setCode}
                  placeholder={t("pasteAuthCodePlaceholder")}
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
                <Button theme={theme} tone="primary" label={t("submitCodeBtn")} disabled={busy || !code.trim()} onPress={() => void sendCode()} />
              </View>
            ) : null}
            <Pressable onPress={() => void cancel()}>
              <Text style={text.muted}>{t("cancelSignInLink")}</Text>
            </Pressable>
          </View>
        )}
      </Modal.Content>
    </Modal>
  );
}
