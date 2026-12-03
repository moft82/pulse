import { randomUUID } from "node:crypto";
import * as vscode from "vscode";
import type { Family } from "../../../shared/model";
import { resolveProject } from "../core/project-normalizer";
import { envForAccount } from "../core/quota-client";
import { resolveActiveAccount, type PulseState } from "../core/state";
import type { LocalTurnLedger } from "../core/time-engine";

interface RunningExec {
  family: Family;
  startedAtMs: number;
  cwd: string | null;
}

/** Detects CLI invocations (agy, grok) in VS Code integrated terminals for time tracking. */
function detectCliFamily(commandLine: string): Family | null {
  const firstToken = commandLine.trim().split(/\s+/)[0]?.replace(/^.*\//, "").toLowerCase();
  if (firstToken === "agy" || firstToken === "antigravity") return "agy";
  if (firstToken === "grok") return "grok";
  // Claude & Codex turns are already captured with exact model/turn boundaries from their JSONL transcripts.
  return null;
}

/**
 * Syncs the active Claude / Codex / Grok account environment variables into VS Code's
 * `environmentVariableCollection` so every new integrated terminal automatically runs
 * with the selected isolated credential home.
 */
export function syncTerminalEnvironment(
  context: vscode.ExtensionContext,
  state: PulseState,
  workspacePath: string | null,
  operatingMode: "direct" | "opencodex" = "direct",
  opencodex: { url?: string; apiKey?: string } = {},
): void {
  const env = context.environmentVariableCollection;
  env.clear();

  if (operatingMode === "opencodex") {
    const rawUrl = (opencodex.url ?? "").trim().replace(/\/+$/, "");
    if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) return;
    const root = rawUrl.endsWith("/v1") ? rawUrl.slice(0, -3) : rawUrl;
    const v1 = `${root}/v1`;
    const key = (opencodex.apiKey ?? "").trim();

    env.description = new vscode.MarkdownString(
      `Pulse AI injects OpenCodex gateway environment variables (\`${root}\`) into integrated terminals.`,
    );
    env.replace("ANTHROPIC_BASE_URL", root);
    env.replace("OPENAI_BASE_URL", v1);
    if (key) {
      env.replace("ANTHROPIC_AUTH_TOKEN", key);
      env.replace("ANTHROPIC_API_KEY", key);
      env.replace("OPENAI_API_KEY", key);
      env.replace("XAI_API_KEY", key);
    }
    return;
  }

  env.description = new vscode.MarkdownString(
    "Pulse AI injects isolated credential home variables (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `GROK_HOME`) for the active account.",
  );

  for (const family of ["claude", "codex", "grok"] as const) {
    const active = resolveActiveAccount(state, family, workspacePath);
    if (!active) continue;
    const vars = envForAccount(active);
    for (const [key, value] of Object.entries(vars)) {
      if (value) {
        env.replace(key, value);
      } else {
        env.delete(key);
      }
    }
  }
}

/**
 * Listens to VS Code Terminal Shell Execution events to record `agy` and `grok` CLI sessions
 * into the local JSONL turn ledger automatically.
 */
export function registerTerminalTimeTracker(
  ledger: LocalTurnLedger,
  getState: () => PulseState | null,
  onRecorded: () => void,
): vscode.Disposable[] {
  const running = new Map<vscode.TerminalShellExecution, RunningExec>();
  const disposables: vscode.Disposable[] = [];

  if (typeof vscode.window.onDidStartTerminalShellExecution === "function") {
    disposables.push(
      vscode.window.onDidStartTerminalShellExecution((event) => {
        const cmd = event.execution.commandLine.value;
        const family = detectCliFamily(cmd);
        if (!family) return;
        const cwd = event.execution.cwd?.fsPath ?? vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? null;
        running.set(event.execution, { family, startedAtMs: Date.now(), cwd });
      }),
    );
  }

  if (typeof vscode.window.onDidEndTerminalShellExecution === "function") {
    disposables.push(
      vscode.window.onDidEndTerminalShellExecution(async (event) => {
        const tracked = running.get(event.execution);
        if (!tracked) return;
        running.delete(event.execution);
        const endedAtMs = Date.now();
        const durationMs = endedAtMs - tracked.startedAtMs;
        if (durationMs < 1_000) return;

        const proj = await resolveProject(tracked.cwd);
        const state = getState();
        const active = state ? resolveActiveAccount(state, tracked.family, tracked.cwd) : undefined;

        await ledger.append({
          id: `term-${randomUUID().slice(0, 12)}`,
          projectId: proj.projectId,
          projectName: proj.projectName,
          projectRoot: proj.projectRoot,
          workspaceId: null,
          agentId: `terminal:${tracked.family}`,
          provider: tracked.family,
          family: tracked.family,
          model: null,
          accountId: active?.id ?? `${tracked.family}-main`,
          accountLabel: active?.label ?? tracked.family,
          startedAtMs: tracked.startedAtMs,
          endedAtMs,
          durationMs,
          outcome: event.exitCode === 0 || event.exitCode === undefined ? "completed" : "failed",
          background: false,
        });
        onRecorded();
      }),
    );
  }

  return disposables;
}
