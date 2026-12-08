import { access } from "node:fs/promises";
import type { LoginMethod } from "../../shared/model";
import { parseAgyUsageJson } from "../../shared/agy";
import { providerCommand } from "../binaries";
import { detectAgyLimit, detectAgySignOut } from "../limits";
import { mainAgyHome } from "../paths";
import { run } from "../process";
import {
  unsupportedRedeem,
  type EnvPatch,
  type FamilyAdapter,
  type Identity,
  type LoginHandle,
  type UsageOptions,
  type UsageRead,
} from "./adapter";

export { parseAgyUsageJson };

/**
 * Policy-compliant Google Antigravity (`agy`) adapter:
 * - Single official login only (never creates isolated credential homes or extracts OAuth tokens).
 * - Manual usage refresh only (`options.manual === true`) with a 60-second cooldown, following
 *   Google Antigravity CLI maintainers' policy against background `/usage` polling.
 * - Cross-provider fork (e.g. to Claude/Codex) is handled at the service layer when a limit hits.
 */
export class AgyAdapter implements FamilyAdapter {
  readonly family = "agy" as const;
  readonly portable = true;
  readonly usageSpacingMs = 60_000;

  async env(_home: string | null): Promise<EnvPatch> {
    // Never mutate ANTIGRAVITY_HOME or inject credentials; let the official CLI use its single login.
    return {};
  }

  async available(): Promise<{ ok: boolean; detail: string | null }> {
    const { command, prefix } = await providerCommand("agy");
    const result = await run(command, [...prefix, "--version"], { timeoutMs: 20_000 });
    if (result.code === 0) return { ok: true, detail: null };
    return { ok: false, detail: (result.stderr || result.stdout).trim().split("\n")[0] || `${command} not found` };
  }

  async prepareHome(_home: string): Promise<void> {
    throw new Error("Antigravity supports only the single official CLI login (Google Antigravity policy).");
  }

  async identity(_home: string | null): Promise<Identity> {
    const hasHome = await access(mainAgyHome())
      .then(() => true)
      .catch(() => false);
    return {
      signedIn: hasHome,
      email: null,
      plan: null,
      organization: null,
      identity: "agy-official",
    };
  }

  async usage(_home: string | null, options: UsageOptions = {}): Promise<UsageRead> {
    const fetchedAt = new Date().toISOString();
    // Enforce Google CLI manual-only policy: background upkeep polls never invoke `agy -p /usage`.
    if (!options.manual) {
      return {
        fetchedAt,
        windows: [],
        error: "Manual refresh required (click Refresh to query agy /usage).",
        cached: true,
        resets: null,
        extra: null,
      };
    }

    const { command, prefix } = await providerCommand("agy");
    // Strip trailing `acp` if the Paseo config command includes it.
    const cleanPrefix = prefix.filter((arg) => arg !== "acp");
    const result = await run(command, [...cleanPrefix, "-p", "/usage", "--output-format", "json"], {
      timeoutMs: 18_000,
    });
    if (result.timedOut) {
      return { fetchedAt, windows: [], error: "agy /usage timed out after 18s.", cached: false, resets: null, extra: null };
    }
    const parsed = parseAgyUsageJson(result.stdout || result.stderr);
    return {
      fetchedAt,
      windows: parsed.windows,
      error: parsed.error,
      cached: false,
      resets: null,
      extra: null,
    };
  }

  redeemReset = unsupportedRedeem;

  async login(_home: string | null, _method: LoginMethod): Promise<LoginHandle> {
    throw new Error("Antigravity does not allow multi-account sign-in inside the plugin. Sign in directly using the official `agy` CLI.");
  }

  async logout(_home: string | null): Promise<void> {
    throw new Error("Sign out of Antigravity directly using the official `agy` CLI.");
  }

  detectLimit = detectAgyLimit;
  detectSignOut = detectAgySignOut;
}
