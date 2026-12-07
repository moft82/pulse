import { openExternalUrl, useTranslation } from "@getpaseo/plugin/client";
import { Icon, Modal, copyText, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useState } from "react";
import { Text, View } from "react-native";
import type { CliInstallJob, CliInstallOption, CliToolId, CliToolStatus } from "../shared/cli-tools";
import { FAMILIES, type StateView } from "../shared/model";
import { cancelCliInstall, linkCliPath, scanCliTools, startCliInstall, startCliUpdate } from "../shared/rpc";
import { describe, type AccountsStore } from "./store";
import { messages } from "./translations";
import { Badge, Card, Button, Dot, ModalFooter, TABULAR_NUMS, useText, type Theme } from "./ui";

function latestJobForTool(jobs: readonly CliInstallJob[], toolId: CliToolId): CliInstallJob | undefined {
  return jobs.find((j) => j.toolId === toolId);
}

function isCoreProvider(id: CliToolId): boolean {
  return (FAMILIES as readonly string[]).includes(id);
}

function jobBadgeTone(status: CliInstallJob["status"]): "accent" | "ok" | "danger" | "warning" {
  switch (status) {
    case "running":
      return "accent";
    case "succeeded":
      return "ok";
    case "failed":
      return "danger";
    case "canceled":
      return "warning";
  }
}

export function CliDoctorCard({
  theme,
  state,
  store,
  onOpenSetup,
}: {
  theme: Theme;
  state: StateView;
  store: AccountsStore;
  onOpenSetup(toolId: CliToolId, mode: "install" | "update"): void;
}) {
  const text = useText(theme);
  const toast = useToast();
  const { t } = useTranslation(messages);
  const [scanning, setScanning] = useState(false);
  const [linkingId, setLinkingId] = useState<string | null>(null);
  const env = state.cliEnvironment;
  const tools = env.tools ?? [];
  const hasCoreIssue = tools.some((tool) => isCoreProvider(tool.id) && tool.status !== "ready");
  const hasRunningJob = env.jobs.some((j) => j.status === "running");
  const [expanded, setExpanded] = useState(hasCoreIssue || hasRunningJob);

  useEffect(() => {
    if (hasCoreIssue || hasRunningJob) {
      setExpanded(true);
    }
  }, [hasCoreIssue, hasRunningJob]);

  const readyCount = tools.filter((tool) => tool.status === "ready").length;
  const updatesAvailable = tools.filter((tool) => tool.updateAvailable === true).length;
  const pkgTags = [
    env.packageManagers.npm ? "npm" : null,
    env.packageManagers.brew ? "brew" : null,
    env.packageManagers.curl ? "curl" : null,
  ].filter((v): v is string => v !== null);

  const runScan = async () => {
    setScanning(true);
    try {
      const nextEnv = await store.rpc(scanCliTools, {});
      const scannedTools = nextEnv.tools ?? [];
      const ready = scannedTools.filter((tool) => tool.status === "ready").length;
      const upd = scannedTools.filter((tool) => tool.updateAvailable === true).length;
      const coreIssue = scannedTools.some((tool) => isCoreProvider(tool.id) && tool.status !== "ready");
      if (upd > 0 || coreIssue) {
        setExpanded(true);
      }
      const summaryMsg =
        upd > 0
          ? `${t("cliProviderCheckDone")} (${ready}/${scannedTools.length} · ${upd} ${t("cliUpdatesAvailable")})`
          : `${t("cliProviderCheckDone")} (${ready}/${scannedTools.length})`;
      toast.show(summaryMsg, { variant: coreIssue || upd > 0 ? "info" : "success" });
    } catch (err) {
      toast.error(describe(err));
    } finally {
      setScanning(false);
    }
  };

  const handleLink = async (toolId: CliToolId, resolvedPath: string | null) => {
    setLinkingId(toolId);
    try {
      await store.rpc(linkCliPath, { toolId, path: resolvedPath });
      toast.show(resolvedPath ? t("cliPathLinked") : t("cliPathUnlinked"), { variant: "success" });
    } catch (err) {
      toast.error(describe(err));
    } finally {
      setLinkingId(null);
    }
  };

  return (
    <Card theme={theme}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <Icon name="Terminal" size={16} color={theme.colors.accent} />
          <Text style={text.heading}>{t("cliDoctorTitle")}</Text>
          {tools.length > 0 ? (
            <Badge
              theme={theme}
              label={`${readyCount}/${tools.length} ${t("cliDoctorReadySummary")}`}
              tone={hasCoreIssue ? "warning" : "ok"}
            />
          ) : null}
          {updatesAvailable > 0 ? (
            <Badge theme={theme} label={`${updatesAvailable} ${t("cliUpdatesAvailable")}`} tone="accent" />
          ) : null}
          {env.platform !== "unknown" ? (
            <Text style={text.small}>
              {env.platform}/{env.arch}
              {pkgTags.length > 0 ? ` · ${t("cliEnvPkgManagers")}: ${pkgTags.join(", ")}` : ""}
            </Text>
          ) : null}
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <Button
            theme={theme}
            size="small"
            icon="RefreshCw"
            busy={scanning}
            label={scanning ? t("cliCheckingProviders") : t("cliCheckProviders")}
            onPress={() => void runScan()}
          />
          <Button
            theme={theme}
            size="small"
            icon={expanded ? "ChevronUp" : "ChevronDown"}
            label={expanded ? t("cliDoctorHideDetails") : t("cliDoctorShowDetails")}
            onPress={() => setExpanded((cur) => !cur)}
          />
        </View>
      </View>

      {expanded && tools.length > 0 ? (
        <View style={{ gap: 8 }}>
          {tools.map((tool) => {
            const job = latestJobForTool(env.jobs, tool.id);
            const isInstalling = job?.status === "running";
            const dotColor = isInstalling
              ? theme.colors.accent
              : tool.status === "ready"
                ? theme.colors.statusSuccess
                : tool.status === "outside_path"
                  ? theme.colors.statusWarning
                  : theme.colors.foregroundMuted;

            return (
              <View
                key={tool.id}
                style={{
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                  backgroundColor: theme.colors.surface0,
                  borderRadius: 8,
                  padding: 10,
                  gap: 6,
                }}
              >
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap", flex: 1, minWidth: 180 }}>
                    <Dot color={dotColor} size={8} />
                    <Text style={text.strong}>{tool.label}</Text>
                    {isInstalling ? (
                      <Badge
                        theme={theme}
                        label={job?.action === "update" ? t("cliUpdatingBadge") : t("cliInstallingBadge")}
                        tone="accent"
                      />
                    ) : tool.status === "ready" ? (
                      <Badge theme={theme} label={t("cliReadyBadge")} tone="ok" />
                    ) : tool.status === "outside_path" ? (
                      <Badge theme={theme} label={t("cliOutsidePathBadge")} tone="warning" />
                    ) : (
                      <Badge theme={theme} label={t("cliNotFound")} tone="muted" />
                    )}
                    {tool.version ? <Text style={[text.small, TABULAR_NUMS]}>{tool.version}</Text> : null}
                  </View>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                    {tool.status === "outside_path" && tool.resolvedPath ? (
                      <Button
                        theme={theme}
                        size="small"
                        tone="primary"
                        icon="Link"
                        busy={linkingId === tool.id}
                        label={t("cliLinkPath")}
                        onPress={() => void handleLink(tool.id, tool.resolvedPath)}
                      />
                    ) : null}
                    {tool.source === "linked" ? (
                      <Button
                        theme={theme}
                        size="small"
                        icon="Unlink"
                        busy={linkingId === tool.id}
                        label={t("cliUnlinkPath")}
                        onPress={() => void handleLink(tool.id, null)}
                      />
                    ) : null}
                    {tool.updateAvailable === true && tool.updateOptions.length > 0 ? (
                      <Button
                        theme={theme}
                        size="small"
                        tone="primary"
                        icon="ArrowUpCircle"
                        label={tool.latestVersion ? `${t("cliUpdateBtn")} (${tool.latestVersion})` : t("cliUpdateBtn")}
                        onPress={() => onOpenSetup(tool.id, "update")}
                      />
                    ) : tool.updateAvailable === null && tool.status !== "missing" && tool.updateOptions.length > 0 ? (
                      <Button
                        theme={theme}
                        size="small"
                        icon="RefreshCw"
                        label={t("cliCheckUpdateBtn")}
                        onPress={() => onOpenSetup(tool.id, "update")}
                      />
                    ) : null}
                    {tool.status === "missing" || job ? (
                      <Button
                        theme={theme}
                        size="small"
                        tone={tool.status === "missing" ? "primary" : "secondary"}
                        icon={job ? "FileText" : "Download"}
                        label={job ? t("cliViewLog") : t("cliInstallSetup")}
                        onPress={() => onOpenSetup(tool.id, job?.action ?? "install")}
                      />
                    ) : null}
                  </View>
                </View>

                {tool.resolvedPath ? (
                  <Text style={text.small} numberOfLines={1}>
                    {tool.resolvedPath}
                    {tool.source === "linked" ? " (linked)" : tool.source === "config" ? " (paseo config)" : ""}
                  </Text>
                ) : tool.detail ? (
                  <Text style={text.small}>{tool.detail}</Text>
                ) : null}
              </View>
            );
          })}
        </View>
      ) : null}
    </Card>
  );
}

export function CliInstallModal({
  theme,
  tool,
  mode,
  state,
  store,
  onClose,
}: {
  theme: Theme;
  tool: CliToolStatus;
  mode: "install" | "update";
  state: StateView;
  store: AccountsStore;
  onClose(): void;
}) {
  const text = useText(theme);
  const toast = useToast();
  const { t } = useTranslation(messages);
  const isUpdateMode = mode === "update";
  const options = isUpdateMode ? tool.updateOptions : tool.installOptions;
  const [confirmingOpt, setConfirmingOpt] = useState<CliInstallOption | null>(() => {
    if (mode !== "update") return null;
    const existingRunning = state.cliEnvironment.jobs.some((j) => j.toolId === tool.id && j.status === "running");
    if (existingRunning) return null;
    return (
      tool.updateOptions.find((o) => o.executable && o.recommended) ??
      tool.updateOptions.find((o) => o.executable) ??
      null
    );
  });
  const [starting, setStarting] = useState(false);
  const [canceling, setCanceling] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [activeJobId, setActiveJobId] = useState<string | null>(
    () => latestJobForTool(state.cliEnvironment.jobs, tool.id)?.id ?? null,
  );

  const job =
    (activeJobId ? state.cliEnvironment.jobs.find((j) => j.id === activeJobId) : undefined) ??
    latestJobForTool(state.cliEnvironment.jobs, tool.id);
  const isRunning = job?.status === "running";

  useEffect(() => {
    if (!isRunning) return;
    return store.watchClosely();
  }, [isRunning, store]);

  const copyCommand = async (cmd: string) => {
    await copyText(cmd);
    toast.show(t("cliCommandCopied"), { variant: "success" });
  };

  const runConfirmedAction = async (opt: CliInstallOption) => {
    setStarting(true);
    try {
      const started = await store.rpc(isUpdateMode ? startCliUpdate : startCliInstall, {
        toolId: tool.id,
        method: opt.method,
        confirm: true,
      });
      setActiveJobId(started.id);
      setConfirmingOpt(null);
    } catch (err) {
      toast.error(describe(err));
    } finally {
      setStarting(false);
    }
  };

  const handleCancelJob = async () => {
    if (!job) return;
    setCanceling(true);
    try {
      await store.rpc(cancelCliInstall, { jobId: job.id });
    } catch (err) {
      toast.error(describe(err));
    } finally {
      setCanceling(false);
    }
  };

  const handleRescan = async () => {
    setScanning(true);
    try {
      await store.rpc(scanCliTools, {});
      toast.show(t("cliProviderCheckDone"), { variant: "success" });
    } catch (err) {
      toast.error(describe(err));
    } finally {
      setScanning(false);
    }
  };

  const jobStatusLabel = (j: CliInstallJob): string => {
    const isUpd = j.action === "update";
    switch (j.status) {
      case "running":
        return isUpd ? t("cliJobUpdateRunning") : t("cliJobStatusRunning");
      case "succeeded":
        return isUpd ? t("cliJobUpdateSucceeded") : t("cliJobStatusSucceeded");
      case "failed":
        return t("cliJobStatusFailed");
      case "canceled":
        return t("cliJobStatusCanceled");
    }
  };

  return (
    <Modal
      title={`${tool.label} — ${isUpdateMode ? t("cliUpdateModalTitle") : t("cliModalTitle")}`}
      open
      onOpenChange={(open) => !open && onClose()}
    >
      <Modal.Content>
        <View style={{ gap: 12 }}>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
            <Badge
              theme={theme}
              label={
                tool.status === "ready"
                  ? t("cliReadyBadge")
                  : tool.status === "outside_path"
                    ? t("cliOutsidePathBadge")
                    : t("cliNotFound")
              }
              tone={tool.status === "ready" ? "ok" : tool.status === "outside_path" ? "warning" : "muted"}
            />
            {tool.version ? <Text style={[text.small, TABULAR_NUMS]}>{tool.version}</Text> : null}
            <Button
              theme={theme}
              size="small"
              icon="ExternalLink"
              label={t("cliOpenDocs")}
              onPress={() => void openExternalUrl(tool.docsUrl)}
            />
          </View>

          {confirmingOpt ? (
            <Card theme={theme} padding={12}>
              <Text style={text.strong}>{isUpdateMode ? t("cliConfirmUpdateTitle") : t("cliConfirmInstallTitle")}</Text>
              <Text style={text.small}>{isUpdateMode ? t("cliConfirmUpdateHint") : t("cliConfirmInstallHint")}</Text>
              <View
                style={{
                  backgroundColor: theme.colors.surface0,
                  borderColor: theme.colors.border,
                  borderWidth: 1,
                  borderRadius: 6,
                  padding: 8,
                }}
              >
                <Text style={[text.body, TABULAR_NUMS]}>{confirmingOpt.command}</Text>
              </View>
              <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
                <Button
                  theme={theme}
                  size="small"
                  label={t("cancel")}
                  disabled={starting}
                  onPress={() => setConfirmingOpt(null)}
                />
                <Button
                  theme={theme}
                  size="small"
                  tone="primary"
                  icon="Check"
                  busy={starting}
                  label={isUpdateMode ? t("cliConfirmUpdateBtn") : t("cliConfirmInstallBtn")}
                  onPress={() => void runConfirmedAction(confirmingOpt)}
                />
              </View>
            </Card>
          ) : null}

          <View style={{ gap: 8 }}>
            {options.map((opt) => (
              <Card key={`${opt.method}-${opt.command}`} theme={theme} padding={10}>
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                    <Text style={text.strong}>{opt.label}</Text>
                    {opt.recommended ? <Badge theme={theme} label="Recommended" tone="accent" /> : null}
                  </View>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                    <Button
                      theme={theme}
                      size="small"
                      icon="Copy"
                      label={t("cliCopyCommand")}
                      onPress={() => void copyCommand(opt.command)}
                    />
                    {opt.executable ? (
                      <Button
                        theme={theme}
                        size="small"
                        tone="primary"
                        icon={isUpdateMode ? "ArrowUpCircle" : "Download"}
                        disabled={isRunning || starting}
                        label={isUpdateMode ? t("cliUpdateBtn") : t("cliInstallBtn")}
                        onPress={() => setConfirmingOpt(opt)}
                      />
                    ) : null}
                  </View>
                </View>
                <View
                  style={{
                    backgroundColor: theme.colors.surface0,
                    borderColor: theme.colors.border,
                    borderWidth: 1,
                    borderRadius: 6,
                    padding: 8,
                  }}
                >
                  <Text style={[text.small, TABULAR_NUMS]}>{opt.command}</Text>
                </View>
                {opt.note ? <Text style={text.small}>{opt.note}</Text> : null}
              </Card>
            ))}
          </View>

          {job ? (
            <Card theme={theme} padding={10}>
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                <Badge theme={theme} label={jobStatusLabel(job)} tone={jobBadgeTone(job.status)} />
                {job.error ? (
                  <Text style={[text.small, { color: theme.colors.statusDanger }]}>{job.error}</Text>
                ) : null}
              </View>
              <View
                style={{
                  backgroundColor: theme.colors.surface0,
                  borderColor: theme.colors.border,
                  borderWidth: 1,
                  borderRadius: 6,
                  padding: 8,
                  gap: 2,
                  maxHeight: 160,
                }}
              >
                {job.logs.slice(-12).map((line, idx) => (
                  <Text key={idx} style={[text.small, TABULAR_NUMS]} numberOfLines={2}>
                    {line}
                  </Text>
                ))}
              </View>
            </Card>
          ) : null}

          <ModalFooter>
            {isRunning ? (
              <Button
                theme={theme}
                tone="danger"
                busy={canceling}
                label={job?.action === "update" || isUpdateMode ? t("cliCancelUpdateBtn") : t("cliCancelInstallBtn")}
                onPress={() => void handleCancelJob()}
              />
            ) : (
              <Button
                theme={theme}
                icon="RefreshCw"
                busy={scanning}
                label={scanning ? t("cliCheckingProviders") : t("cliCheckProviders")}
                onPress={() => void handleRescan()}
              />
            )}
            <Button theme={theme} label={t("cancel")} onPress={onClose} />
          </ModalFooter>
        </View>
      </Modal.Content>
    </Modal>
  );
}
