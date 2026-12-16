import { homedir } from "node:os";
import { join, resolve } from "node:path";

export function paseoHome(): string {
  const configured = process.env.PASEO_HOME?.trim();
  return configured ? resolve(configured) : join(homedir(), ".paseo");
}

/** Root directory for all plugin state, isolated homes, time ledgers, and exports. */
export function dataDir(): string {
  return join(paseoHome(), "paseo-pulse");
}

export function statePath(): string {
  return join(dataDir(), "state.json");
}

export function homesDir(): string {
  return join(dataDir(), "homes");
}

export function timeLedgerDir(): string {
  return join(dataDir(), "time-ledger");
}

export function inflightTurnsPath(): string {
  return join(dataDir(), "inflight-turns.json");
}

export function exportsDir(): string {
  return join(dataDir(), "exports");
}

export function syncDevicePath(): string {
  return join(dataDir(), "sync-device.json");
}

export function syncCachePath(): string {
  return join(dataDir(), "sync-remote.json");
}

export function mainClaudeDir(): string {
  const configured = process.env.CLAUDE_CONFIG_DIR?.trim();
  return configured ? resolve(configured) : join(homedir(), ".claude");
}

export function mainClaudeGlobalConfig(): string {
  const configured = process.env.CLAUDE_CONFIG_DIR?.trim();
  return configured ? join(resolve(configured), ".claude.json") : join(homedir(), ".claude.json");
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

export function quotaAttributionPath(): string {
  return join(dataDir(), "quota-attribution.json");
}
