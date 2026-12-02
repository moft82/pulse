import { access } from "node:fs/promises";
import { z } from "zod";
import type { LoginMethod, UsageWindow } from "../../shared/model";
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

const AgyUsageResponseSchema = z.object({
  status: z.string(),
  error: z.string().optional(),
  response: z.string().optional(),
  command: z
    .object({
      name: z.literal("usage"),
      data: z.object({
        groups: z.array(
          z.object({
            name: z.string(),
            buckets: z.array(
              z.object({
                id: z.string().min(1),
                name: z.string(),
                window: z.string(),
                remaining_fraction: z.number().min(0).max(1).nullish(),
                reset_time: z.string().nullish(),
                disabled: z.boolean().optional(),
              }),
            ),
          }),
        ),
      }),
    })
    .optional(),
});

function formatGroupLabel(name: string): string {
  return name
    .trim()
    .replace(/(?:^|\s+)models$/i, "")
    .trim();
}

function formatWindowLabel(name: string, window: string): string {
  if (window.trim().toLowerCase() === "5h") return "5-hour";
  if (window.trim().toLowerCase() === "weekly") return "Weekly";
  return name.trim().replace(/(?:\s+Limit)?\s+Remaining$/i, "");
}

function parseResetTime(value: string | null | undefined): string | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return new Date(parsed).toISOString();
}

/** Parses `agy -p /usage --output-format json` stdout into Paseo usage windows. */
export function parseAgyUsageJson(raw: string): { windows: UsageWindow[]; error: string | null; apiKeyMode?: boolean } {
  const start = raw.indexOf("{");
  if (start < 0) return { windows: [], error: "agy returned non-JSON usage output." };
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw.slice(start));
  } catch {
    return { windows: [], error: "Could not parse agy usage JSON." };
  }
  const parsed = AgyUsageResponseSchema.safeParse(parsedJson);
  if (!parsed.success) return { windows: [], error: "Unexpected agy usage response shape." };
  const data = parsed.data;
  if (data.status !== "SUCCESS") {
    const message = data.error || data.response || `agy usage returned ${data.status}`;
    if (/GEMINI_API_KEY|api[ _-]?key/i.test(message)) {
      return {
        windows: [],
        error: "Antigravity reports quota only for Google sign-in (API key billing has no subscription quota).",
        apiKeyMode: true,
      };
    }
    return { windows: [], error: message };
  }
  if (!data.command) return { windows: [], error: "agy did not return usage data." };

  const groups = data.command.data.groups;
  const includeGroup = groups.length > 1;
  const windows: UsageWindow[] = [];
  for (const group of groups) {
    const groupLabel = formatGroupLabel(group.name);
    for (const bucket of group.buckets) {
      if (bucket.disabled || bucket.remaining_fraction == null) continue;
      const usedPercent = Math.round(Math.min(100, Math.max(0, (1 - bucket.remaining_fraction) * 100)) * 10) / 10;
      const label = [includeGroup ? groupLabel : null, formatWindowLabel(bucket.name, bucket.window)].filter(Boolean).join(" · ");
      windows.push({
        id: bucket.id,
        label,
        usedPercent,
        resetsAt: parseResetTime(bucket.reset_time),
      });
    }
  }
  if (windows.length === 0) return { windows: [], error: "No active Antigravity quota windows reported." };
  return { windows, error: null };
}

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
