import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { Family, Usage, UsageWindow } from "../../../shared/model";
import { policyOf } from "../../../shared/policy";
import { mainAgyHome, mainClaudeDir, mainCodexHome, mainGrokHome } from "./paths";
import { run as runCommand } from "./process";
import type { PulseAccount } from "./state";

const AGY_MANUAL_COOLDOWN_MS = 60_000;
const agyLastQueryAt = new Map<string, number>();

const CLI_BINARIES: Record<Family, string> = {
  claude: "claude",
  codex: "codex",
  agy: "agy",
  grok: "grok",
};

export async function detectInstalledFamilies(): Promise<Family[]> {
  const out: Family[] = [];
  const cmd = process.platform === "win32" ? "where" : "which";
  await Promise.all(
    (["claude", "codex", "agy", "grok"] as const).map(async (family) => {
      try {
        const res = await runCommand(cmd, [CLI_BINARIES[family]], { timeoutMs: 2_500 });
        if (res.code === 0 && res.stdout.trim()) out.push(family);
      } catch {
        // Not installed
      }
    }),
  );
  return out;
}

/** Returns environment variable overrides for launching a CLI with a specific account. */
export function envForAccount(account: PulseAccount): Record<string, string | null> {
  switch (account.family) {
    case "claude":
      return { CLAUDE_CONFIG_DIR: account.home };
    case "codex":
      return { CODEX_HOME: account.home };
    case "grok":
      return { GROK_HOME: account.home };
    case "agy":
      // Policy guardrail: Antigravity always uses single official CLI login.
      return {};
  }
}

export function effectiveHomeForAccount(account: PulseAccount): string {
  if (account.home) return resolve(account.home);
  switch (account.family) {
    case "claude":
      return mainClaudeDir();
    case "codex":
      return mainCodexHome();
    case "agy":
      return mainAgyHome();
    case "grok":
      return mainGrokHome();
  }
}

async function readClaudeAccessToken(configDir: string | null): Promise<string | null> {
  const dir = configDir ? resolve(configDir) : mainClaudeDir();

  // 1. Plain credentials file (Linux / Windows / some setups)
  try {
    const raw = await readFile(join(dir, ".credentials.json"), "utf8");
    const parsed = JSON.parse(raw) as { claudeAiOauth?: { accessToken?: string } };
    if (parsed.claudeAiOauth?.accessToken) return parsed.claudeAiOauth.accessToken;
  } catch {
    // Fall through to macOS Keychain
  }

  // 2. macOS Keychain (keyed by sha256 prefix of CLAUDE_CONFIG_DIR when non-default)
  if (process.platform === "darwin") {
    const services = configDir
      ? [`Claude Code-credentials-${createHash("sha256").update(dir).digest("hex").slice(0, 8)}`, "Claude Code-credentials"]
      : ["Claude Code-credentials"];
    for (const service of services) {
      try {
        const res = await runCommand("security", ["find-generic-password", "-s", service, "-w"], { timeoutMs: 3_000 });
        if (res.code === 0 && res.stdout.trim()) {
          const parsed = JSON.parse(res.stdout.trim()) as { claudeAiOauth?: { accessToken?: string } };
          if (parsed.claudeAiOauth?.accessToken) return parsed.claudeAiOauth.accessToken;
        }
      } catch {
        // Try next service
      }
    }
  }
  return null;
}

async function fetchClaudeUsage(account: PulseAccount): Promise<Usage> {
  const fetchedAt = new Date().toISOString();
  const token = await readClaudeAccessToken(account.home);
  if (!token) {
    return { fetchedAt, windows: [], error: "Not signed in or Keychain unavailable.", cached: false, resets: null, extra: null };
  }
  try {
    const res = await fetch("https://api.anthropic.com/api/oauth/usage", {
      headers: {
        Authorization: `Bearer ${token}`,
        "anthropic-beta": "oauth-2025-04-20",
        "User-Agent": "pulse-vscode/0.2.0",
      },
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) {
      return { fetchedAt, windows: [], error: `Claude usage HTTP ${res.status}`, cached: false, resets: null, extra: null };
    }
    const data = (await res.json()) as Record<string, { utilization?: number; resets_at?: string | null } | undefined>;
    const windows: UsageWindow[] = [];
    const mapping: Array<[string, string]> = [
      ["five_hour", "5-hour session"],
      ["seven_day", "7-day all models"],
      ["seven_day_sonnet", "7-day Sonnet"],
      ["seven_day_opus", "7-day Opus"],
    ];
    for (const [key, label] of mapping) {
      const w = data[key];
      if (w && typeof w.utilization === "number") {
        windows.push({
          id: key,
          label,
          usedPercent: Math.round(Math.min(100, Math.max(0, w.utilization)) * 10) / 10,
          resetsAt: w.resets_at ?? null,
        });
      }
    }
    return { fetchedAt, windows, error: null, cached: false, resets: null, extra: null };
  } catch (error) {
    return {
      fetchedAt,
      windows: [],
      error: error instanceof Error ? error.message : String(error),
      cached: false,
      resets: null,
      extra: null,
    };
  }
}

async function fetchCodexUsage(account: PulseAccount): Promise<Usage> {
  const fetchedAt = new Date().toISOString();
  const home = effectiveHomeForAccount(account);
  let token: string | null = null;
  let accountIdHeader: string | null = null;
  try {
    const raw = await readFile(join(home, "auth.json"), "utf8");
    const parsed = JSON.parse(raw) as {
      tokens?: { access_token?: string; account_id?: string };
      OPENAI_API_KEY?: string;
    };
    token = parsed.tokens?.access_token ?? null;
    accountIdHeader = parsed.tokens?.account_id ?? null;
  } catch {
    return { fetchedAt, windows: [], error: "Codex auth.json not found.", cached: false, resets: null, extra: null };
  }
  if (!token) {
    return { fetchedAt, windows: [], error: "No ChatGPT OAuth session in auth.json.", cached: false, resets: null, extra: null };
  }
  try {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${token}`,
      "User-Agent": "pulse-vscode/0.1.0",
    };
    if (accountIdHeader) headers["ChatGPT-Account-Id"] = accountIdHeader;
    const res = await fetch("https://chatgpt.com/backend-api/wham/usage", {
      headers,
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) {
      return { fetchedAt, windows: [], error: `Codex usage HTTP ${res.status}`, cached: false, resets: null, extra: null };
    }
    const data = (await res.json()) as {
      rate_limit?: {
        primary_window?: { used_percent?: number; reset_at?: number };
        secondary_window?: { used_percent?: number; reset_at?: number };
      };
    };
    const windows: UsageWindow[] = [];
    const primary = data.rate_limit?.primary_window;
    if (primary && typeof primary.used_percent === "number") {
      windows.push({
        id: "primary",
        label: "5-hour window",
        usedPercent: Math.round(Math.min(100, Math.max(0, primary.used_percent)) * 10) / 10,
        resetsAt: typeof primary.reset_at === "number" ? new Date(primary.reset_at * 1000).toISOString() : null,
      });
    }
    const secondary = data.rate_limit?.secondary_window;
    if (secondary && typeof secondary.used_percent === "number") {
      windows.push({
        id: "secondary",
        label: "Weekly window",
        usedPercent: Math.round(Math.min(100, Math.max(0, secondary.used_percent)) * 10) / 10,
        resetsAt: typeof secondary.reset_at === "number" ? new Date(secondary.reset_at * 1000).toISOString() : null,
      });
    }
    return { fetchedAt, windows, error: null, cached: false, resets: null, extra: null };
  } catch (error) {
    return {
      fetchedAt,
      windows: [],
      error: error instanceof Error ? error.message : String(error),
      cached: false,
      resets: null,
      extra: null,
    };
  }
}

async function fetchAgyUsageManual(account: PulseAccount): Promise<Usage> {
  const fetchedAt = new Date().toISOString();
  const last = agyLastQueryAt.get(account.id) ?? 0;
  if (Date.now() - last < AGY_MANUAL_COOLDOWN_MS) {
    return {
      fetchedAt,
      windows: [],
      error: "Manual refresh cooldown active (60s). Please wait before querying Antigravity again.",
      cached: true,
      resets: null,
      extra: null,
    };
  }
  agyLastQueryAt.set(account.id, Date.now());
  try {
    const res = await runCommand("agy", ["usage", "--json"], { timeoutMs: 10_000 });
    if (res.code === 0 && res.stdout.trim().startsWith("{")) {
      const parsed = JSON.parse(res.stdout.trim()) as { windows?: Array<{ id?: string; label?: string; usedPercent?: number; resetsAt?: string | null }> };
      const windows: UsageWindow[] = (parsed.windows ?? [])
        .filter((w) => typeof w.usedPercent === "number")
        .map((w, idx) => ({
          id: w.id ?? `win-${idx}`,
          label: w.label ?? `Quota ${idx + 1}`,
          usedPercent: Math.round(Math.min(100, Math.max(0, w.usedPercent!)) * 10) / 10,
          resetsAt: w.resetsAt ?? null,
        }));
      return { fetchedAt, windows, error: null, cached: false, resets: null, extra: null };
    }
    return { fetchedAt, windows: [], error: res.stderr.trim() || "Could not query agy usage.", cached: false, resets: null, extra: null };
  } catch (error) {
    return {
      fetchedAt,
      windows: [],
      error: error instanceof Error ? error.message : String(error),
      cached: false,
      resets: null,
      extra: null,
    };
  }
}

async function fetchGrokUsage(account: PulseAccount): Promise<Usage> {
  const fetchedAt = new Date().toISOString();
  const home = effectiveHomeForAccount(account);
  let apiKey: string | null = process.env.XAI_API_KEY?.trim() || null;
  if (!apiKey) {
    try {
      const raw = await readFile(join(home, "config.json"), "utf8");
      const parsed = JSON.parse(raw) as { apiKey?: string; api_key?: string };
      apiKey = parsed.apiKey ?? parsed.api_key ?? null;
    } catch {
      // No config
    }
  }
  if (!apiKey) {
    return { fetchedAt, windows: [], error: "No Grok API key configured in GROK_HOME.", cached: false, resets: null, extra: null };
  }
  return { fetchedAt, windows: [], error: null, cached: false, resets: null, extra: null };
}

/**
 * Policy-safe quota refresh. Automatic polls skip manual-only providers (Antigravity).
 */
export async function fetchQuotaForAccount(account: PulseAccount, options: { manual?: boolean } = {}): Promise<Usage | null> {
  const policy = policyOf(account.family);
  if (policy.refreshPolicy === "manual" && !options.manual) return null;

  switch (account.family) {
    case "claude":
      return fetchClaudeUsage(account);
    case "codex":
      return fetchCodexUsage(account);
    case "agy":
      return fetchAgyUsageManual(account);
    case "grok":
      return fetchGrokUsage(account);
  }
}
