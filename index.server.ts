import type { PluginServerContext, PluginSettingsState } from "@getpaseo/plugin/server";
import type { UsageSourceRegistration } from "@getpaseo/plugin/server/usage";
import { z } from "zod";
import type { Family } from "./shared/model";
import { preferences } from "./shared/preferences";
import {
  assignWorkspaceProject,
  cancelCliInstall,
  cancelLogin,
  clearAccountLimit,
  exportOtelBatch,
  exportTimeReport,
  forkAgent,
  getState,
  getTelemetryLogs,
  getTimeReport,
  linkCliPath,
  redeemReset,
  refreshOpenCodexStatus,
  refreshOpenCodexTelemetry,
  refreshUsage,
  removeAccount,
  removeOpenCodexProfile,
  removeProjectGroup,
  removeWorkspaceRule,
  renameAccount,
  scanCliTools,
  sendTimeReportWebhook,
  setAccountEnabled,
  setAccountFolders,
  setAccountPriority,
  setActiveOpenCodexProfile,
  setAgentAccount,
  setDefaultAccount,
  setWorkspaceCollection,
  signOutAccount,
  startCliInstall,
  startCliUpdate,
  startLogin,
  submitLoginCode,
  syncNow,
  testAlert,
  testOpenCodexGateway,
  testOtelConnection,
  testSyncConnection,
  upsertOpenCodexProfile,
  upsertProjectGroup,
} from "./shared/rpc";
import { AgyAdapter } from "./server/adapters/agy";
import { ClaudeAdapter } from "./server/adapters/claude";
import { CodexAdapter } from "./server/adapters/codex";
import { GrokAdapter } from "./server/adapters/grok";
import { sendAlert } from "./server/alerts";
import { Service, describe } from "./server/service";

type UsageSourceWithRefresh = UsageSourceRegistration & { refresh?: "automatic" | "manual" };

const AUTO_USAGE_FAMILIES: ReadonlySet<Family> = new Set<Family>(["claude", "codex", "grok"]);
const MANUAL_USAGE_FAMILIES: ReadonlySet<Family> = new Set<Family>(["agy"]);

export default function contribute(server: PluginServerContext) {
  const service = new Service(
    {
      claude: new ClaudeAdapter(),
      codex: new CodexAdapter(),
      agy: new AgyAdapter(),
      grok: new GrokAdapter(),
    },
    { notifications: server.notifications },
  );

  const settings = server.registerSettings(preferences);
  const applySettings = (state: PluginSettingsState<typeof preferences.schema>) => {
    if (state.status === "ready") service.setPreferences(state.values);
  };
  void settings.read().then(applySettings, (error: unknown) => {
    console.error("[paseo-pulse] could not read preferences:", describe(error));
  });
  const stopSettings = settings.subscribe(applySettings);

  void service.start().catch((error: unknown) => {
    console.error("[paseo-pulse] startup failed:", describe(error));
  });

  // Never block or break session opening: Paseo aborts waiting hooks at 30s, so bail at 15s and fall back.
  const removeOpenHook = server.addHook("agent.open.before", async ({ request }, context) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => {
        console.error(`[paseo-pulse] routing ${request.agentId} exceeded 15s; using default login`);
        resolve(undefined);
      }, 15_000);
    });
    try {
      return await Promise.race([service.onSessionOpen(request, context), deadline]);
    } catch (error) {
      console.error(`[paseo-pulse] routing ${request.agentId} failed; using default login:`, describe(error));
      return undefined;
    } finally {
      clearTimeout(timer);
    }
  });

  const removeTurnBefore = server.addHook("agent.turn.before", async ({ agent, turnId }, context) => {
    await service.onTurnStarted(agent, turnId, context).catch((error: unknown) => {
      console.error(`[paseo-pulse] turn.before failed for ${agent.id}:`, describe(error));
    });
  });

  const removeTurnAfter = server.addHook("agent.turn.after", async ({ agent, turnId, outcome }, context) => {
    // Run failover/reopen detached so slow reloads never hit hook timeouts; time tracking is fast and awaited inside.
    void service.onTurnEnded(agent, turnId, outcome, context).catch((error: unknown) => {
      console.error(`[paseo-pulse] turn.after failed for ${agent.id}:`, describe(error));
    });
  });

  const removeCloseAfter = server.addHook("agent.close.after", async ({ agent }) => {
    await service.onAgentClosed(agent.id).catch(() => undefined);
  });

  const removeArchiveAfter = server.addHook("agent.archive.after", async ({ agent }) => {
    await service.onAgentArchived(agent.id).catch(() => undefined);
  });

  // Split Usage Sources: automatic for Claude/Codex/Grok, manual-only for Antigravity (agy policy).
  if (typeof server.registerUsageSource === "function") {
    const input = z.object({ accountId: z.string() });
    const autoSource: UsageSourceWithRefresh = {
      id: "paseo-pulse",
      label: "Paseo Pulse",
      providers: ["claude", "codex", "grok"],
      input,
      refresh: "automatic",
      discover: (scope) => service.usageAccounts(scope, AUTO_USAGE_FAMILIES),
      fetch: (raw) => service.usageReportFor(input.parse(raw).accountId, { manualFetch: false }),
    };
    const agySource: UsageSourceWithRefresh = {
      id: "paseo-pulse-agy",
      label: "Paseo Pulse · Antigravity",
      providers: ["antigravity"],
      input,
      refresh: "manual",
      discover: (scope) => service.usageAccounts(scope, MANUAL_USAGE_FAMILIES),
      fetch: (raw) => service.usageReportFor(input.parse(raw).accountId, { manualFetch: true }),
    };
    server.registerUsageSource(autoSource);
    server.registerUsageSource(agySource);
  }

  // Account & routing RPCs
  server.handle(getState, ({ refreshUsage: refresh }, { paseo }) => service.view(paseo, refresh));
  server.handle(refreshUsage, (input) => service.refreshUsageExplicit(input));
  server.handle(startLogin, ({ family, method, accountId }) => service.startLogin(family, method, accountId));
  server.handle(submitLoginCode, async ({ loginId, code }) => {
    await service.submitCode(loginId, code);
    return { ok: true as const };
  });
  server.handle(cancelLogin, async ({ loginId }) => {
    await service.cancelLogin(loginId);
    return { ok: true as const };
  });
  server.handle(renameAccount, async ({ accountId, label }) => {
    await service.rename(accountId, label);
    return { ok: true as const };
  });
  server.handle(removeAccount, ({ accountId }, { paseo }) => service.remove(paseo, accountId));
  server.handle(signOutAccount, ({ accountId }, { paseo }) => service.signOut(paseo, accountId));
  server.handle(clearAccountLimit, async ({ accountId }) => {
    await service.clearLimitState(accountId);
    return { ok: true as const };
  });
  server.handle(redeemReset, ({ accountId, agentId }, { paseo }) => service.redeem(paseo, accountId, agentId));
  server.handle(setDefaultAccount, ({ accountId }, { paseo }) => service.setDefault(paseo, accountId));
  server.handle(setAccountPriority, async ({ accountId, priority }) => {
    await service.setPriority(accountId, priority);
    return { ok: true as const };
  });
  server.handle(upsertProjectGroup, (input) => service.upsertProjectGroup(input));
  server.handle(removeProjectGroup, async ({ groupId }) => {
    await service.removeProjectGroup(groupId);
    return { ok: true as const };
  });
  server.handle(assignWorkspaceProject, async (input) => {
    await service.assignWorkspaceProject(input);
    return { ok: true as const };
  });
  server.handle(setWorkspaceCollection, async (input) => {
    await service.setWorkspaceCollection(input);
    return { ok: true as const };
  });
  server.handle(removeWorkspaceRule, async ({ path }) => {
    await service.removeWorkspaceRule(path);
    return { ok: true as const };
  });
  server.handle(setAccountFolders, ({ accountId, paths }, { paseo }) => service.setFolders(paseo, accountId, paths));
  server.handle(setAccountEnabled, ({ accountId, enabled }, { paseo }) => service.setAccountEnabled(paseo, accountId, enabled));
  server.handle(setAgentAccount, ({ agentId, accountId }, { paseo }) => service.setAgentAccount(paseo, agentId, accountId));
  server.handle(forkAgent, ({ agentId, to }, { paseo }) => service.forkAgent(paseo, agentId, to));
  server.handle(testAlert, async ({ url }) => {
    await sendAlert(url, "Test alert", "Alerts from paseo-pulse arrive here.");
    return { ok: true as const };
  });
  server.handle(testOpenCodexGateway, ({ url, apiKey, profileId }) => service.testOpenCodexGateway(url, apiKey, profileId));
  server.handle(upsertOpenCodexProfile, (input) => service.upsertOpenCodexProfile(input));
  server.handle(removeOpenCodexProfile, async ({ profileId }) => {
    await service.removeOpenCodexProfile(profileId);
    return { ok: true as const };
  });
  server.handle(setActiveOpenCodexProfile, async ({ profileId }) => {
    await service.setActiveOpenCodexProfile(profileId);
    return { ok: true as const };
  });
  server.handle(refreshOpenCodexTelemetry, ({ range }) => service.refreshOpenCodexTelemetry(range));
  server.handle(refreshOpenCodexStatus, ({ forceRefresh }) => service.refreshOpenCodexStatus(forceRefresh));

  // Project time tracking & export RPCs
  server.handle(getTimeReport, (filter) => service.timeReport(filter));
  server.handle(exportTimeReport, (input) => service.exportTime(input));
  server.handle(sendTimeReportWebhook, (input) => service.sendTimeReportWebhook(input));

  // LiteLLM-style Telemetry Logs & OpenTelemetry OTLP RPCs
  server.handle(getTelemetryLogs, (query) => service.telemetryLogs(query));
  server.handle(testOtelConnection, (input) => service.testOtelConnection(input));
  server.handle(exportOtelBatch, (filter) => service.exportOtelBatch(filter));

  // Host CLI doctor, linking & whitelisted install/update RPCs
  server.handle(scanCliTools, () => service.scanCliTools());
  server.handle(linkCliPath, ({ toolId, path }) => service.linkCliPath(toolId, path));
  server.handle(startCliInstall, ({ toolId, method }) => service.startCliInstall(toolId, method));
  server.handle(startCliUpdate, ({ toolId, method }) => service.startCliUpdate(toolId, method));
  server.handle(cancelCliInstall, async ({ jobId }) => {
    service.cancelCliInstall(jobId);
    return { ok: true as const };
  });

  // Opt-in Pulse Sync v1 RPCs
  server.handle(testSyncConnection, ({ url, apiToken }) => service.testSyncConnection(url, apiToken));
  server.handle(syncNow, () => service.syncNow());

  return async () => {
    removeOpenHook();
    removeTurnBefore();
    removeTurnAfter();
    removeCloseAfter();
    removeArchiveAfter();
    stopSettings();
    await service.stop();
  };
}
