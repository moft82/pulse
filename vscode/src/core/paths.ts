import { homedir } from "node:os";
import { join, resolve } from "node:path";

export function pulseHome(): string {
  const configured = process.env.PULSE_HOME?.trim();
  return configured ? resolve(configured) : join(homedir(), ".pulse-vscode");
}

export function statePath(): string {
  return join(pulseHome(), "state.json");
}

export function usageCachePath(): string {
  return join(pulseHome(), "usage.json");
}

export function homesDir(): string {
  return join(pulseHome(), "homes");
}

export function ledgerDir(): string {
  return join(pulseHome(), "time-ledger");
}

export function editorActivityDir(): string {
  return join(pulseHome(), "editor-activity");
}

export function exportsDir(): string {
  return join(pulseHome(), "exports");
}

export function paseoCandidateDirs(): string[] {
  const paseoRoot = process.env.PASEO_HOME?.trim() ? resolve(process.env.PASEO_HOME.trim()) : join(homedir(), ".paseo");
  return [
    join(paseoRoot, "paseo-pulse"),
    join(paseoRoot, "paseo-accounts-pro"),
    join(paseoRoot, "paseo-accounts"),
  ];
}

export function mainClaudeDir(): string {
  const configured = process.env.CLAUDE_CONFIG_DIR?.trim();
  return configured ? resolve(configured) : join(homedir(), ".claude");
}

export function mainCodexHome(): string {
  const configured = process.env.CODEX_HOME?.trim();
  return configured ? resolve(configured) : join(homedir(), ".codex");
}

export function mainAgyHome(): string {
  const configured = process.env.ANTIGRAVITY_HOME?.trim();
  return configured ? resolve(configured) : join(homedir(), ".gemini", "antigravity-cli");
}

export function mainGrokHome(): string {
  const configured = process.env.GROK_HOME?.trim();
  return configured ? resolve(configured) : join(homedir(), ".grok");
}

export function mainOpenCodexHome(): string {
  const configured = process.env.OPENCODEX_HOME?.trim();
  return configured ? resolve(configured) : join(homedir(), ".opencodex");
}

export function openCodexUsageLogPath(): string {
  return join(mainOpenCodexHome(), "usage.jsonl");
}

export function normalizePath(input: string): string {
  const trimmed = input.trim();
  if (trimmed === "~") return homedir();
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return resolve(join(homedir(), trimmed.slice(2)));
  }
  return resolve(trimmed);
}
