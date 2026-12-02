import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import type { LoginMethod, UsageWindow } from "../../shared/model";
import { browserCaptureScript, providerCommand, quietBrowserDir } from "../binaries";
import { prepareGrokHome } from "../homes";
import { detectGrokLimit, detectGrokSignOut } from "../limits";
import { mainGrokHome } from "../paths";
import { firstUrl, run, stripAnsi } from "../process";
import { retryDelayMs } from "../usage";
import {
  ProgressEmitter,
  spawnEnv,
  unsupportedRedeem,
  type EnvPatch,
  type FamilyAdapter,
  type Identity,
  type LoginHandle,
  type UsageOptions,
  type UsageRead,
} from "./adapter";

const ApiNumberSchema = z.coerce.number().finite();
const ApiOptionalStringSchema = z.preprocess((value) => (value == null ? undefined : value), z.coerce.string().optional());

const GrokBillingResponseSchema = z.object({
  config: z
    .object({
      monthlyLimit: z.object({ val: ApiNumberSchema.optional() }).nullish(),
      used: z.object({ val: ApiNumberSchema.optional() }).nullish(),
      creditUsagePercent: ApiNumberSchema.optional(),
      currentPeriod: z
        .object({
          type: ApiOptionalStringSchema,
          end: ApiOptionalStringSchema,
        })
        .nullish(),
    })
    .nullish(),
  usage: z
    .object({
      creditUsage: ApiNumberSchema.optional(),
    })
    .nullish(),
});

/** Extracts the Grok CLI bearer token from `auth.json` (legacy flat or nested `https://auth.x.ai::` shape). */
export function extractGrokTokenFromAuth(auth: unknown): string | null {
  if (auth == null || typeof auth !== "object" || Array.isArray(auth)) return null;
  const record = auth as Record<string, unknown>;
  const topLevel = record["access_token"];
  if (typeof topLevel === "string" && topLevel.length > 0) return topLevel;

  const entries = Object.entries(record);
  const preferred = entries.filter(([key]) => key.startsWith("https://auth.x.ai::"));
  const candidates = preferred.length > 0 ? preferred : entries;
  for (const [, value] of candidates) {
    if (value == null || typeof value !== "object" || Array.isArray(value)) continue;
    const nestedKey = (value as Record<string, unknown>)["key"];
    if (typeof nestedKey === "string" && nestedKey.length > 0) return nestedKey;
  }
  return null;
}

export function parseGrokBilling(raw: unknown): { windows: UsageWindow[]; error: string | null } {
  const parsed = GrokBillingResponseSchema.safeParse(raw);
  if (!parsed.success) return { windows: [], error: "Unexpected Grok billing response shape." };
  const resp = parsed.data;
  const windows: UsageWindow[] = [];

  const periodType = resp.config?.currentPeriod?.type;
  const resetsAt = resp.config?.currentPeriod?.end ? safeIso(resp.config.currentPeriod.end) : null;
  const periodMeta =
    periodType === "USAGE_PERIOD_TYPE_WEEKLY"
      ? { id: "weekly", label: "Weekly" }
      : periodType === "USAGE_PERIOD_TYPE_MONTHLY"
        ? { id: "monthly", label: "Monthly" }
        : { id: "period", label: "Current period" };

  if (typeof resp.config?.creditUsagePercent === "number") {
    windows.push({
      id: periodMeta.id,
      label: periodMeta.label,
      usedPercent: Math.min(100, Math.max(0, resp.config.creditUsagePercent)),
      resetsAt,
    });
  } else {
    const limit = resp.config?.monthlyLimit?.val ?? null;
    const used = resp.config?.used?.val ?? resp.usage?.creditUsage ?? null;
    if (limit !== null && limit > 0 && used !== null) {
      windows.push({
        id: periodMeta.id,
        label: periodMeta.label,
        usedPercent: Math.min(100, Math.max(0, (used / limit) * 100)),
        resetsAt,
      });
    }
  }

  return { windows, error: windows.length === 0 ? "No Grok usage quota reported." : null };
}

function safeIso(value: string): string | null {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

async function readGrokAuthToken(home: string | null): Promise<string | null> {
  const dir = home ?? mainGrokHome();
  try {
    const raw = JSON.parse(await readFile(join(dir, "auth.json"), "utf8")) as unknown;
    return extractGrokTokenFromAuth(raw);
  } catch {
    if (!home) {
      return process.env.GROK_API_KEY?.trim() || process.env.GROK_TOKEN?.trim() || null;
    }
    return null;
  }
}

/**
 * Policy-compliant xAI Grok adapter:
 * - Isolates personal vs. work/client profiles cleanly via `GROK_HOME` (never mutates `$HOME`).
 * - Same-family auto-cycling/auto-failover is strictly blocked by `FAMILY_POLICY.grok`.
 * - Reads billing usage via the official Grok CLI endpoint with >= 5 min spacing and 429 backoff.
 */
export class GrokAdapter implements FamilyAdapter {
  readonly family = "grok" as const;
  readonly portable = true;
  readonly usageSpacingMs = 5 * 60_000;

  async env(home: string | null): Promise<EnvPatch> {
    if (!home) return { GROK_HOME: null };
    const patch: EnvPatch = { GROK_HOME: home };
    if (process.env.GROK_API_KEY) patch.GROK_API_KEY = "";
    if (process.env.GROK_TOKEN) patch.GROK_TOKEN = "";
    return patch;
  }

  async available(): Promise<{ ok: boolean; detail: string | null }> {
    const { command, prefix } = await providerCommand("grok");
    const result = await run(command, [...prefix, "--version"], { timeoutMs: 20_000 });
    if (result.code === 0) return { ok: true, detail: null };
    return { ok: false, detail: (result.stderr || result.stdout).trim().split("\n")[0] || `${command} not found` };
  }

  prepareHome(home: string): Promise<void> {
    return prepareGrokHome(home);
  }

  async identity(home: string | null): Promise<Identity> {
    const token = await readGrokAuthToken(home);
    if (!token) {
      return { signedIn: false, email: null, plan: null, organization: null, identity: null };
    }
    // Non-secret hash for duplicate-profile detection; token itself is never persisted or returned.
    const digest = createHash("sha256").update(token).digest("hex").slice(0, 16);
    return {
      signedIn: true,
      email: null,
      plan: null,
      organization: null,
      identity: `grok|${digest}`,
    };
  }

  async usage(home: string | null, _options: UsageOptions = {}): Promise<UsageRead> {
    const fetchedAt = new Date().toISOString();
    const token = await readGrokAuthToken(home);
    if (!token) {
      return { fetchedAt, windows: [], error: "Not signed in to Grok CLI.", cached: false, resets: null, extra: null, signedOut: true };
    }

    try {
      const response = await fetch("https://cli-chat-proxy.grok.com/v1/billing?format=credits", {
        signal: AbortSignal.timeout(15_000),
        headers: {
          Authorization: `Bearer ${token}`,
          "X-XAI-Token-Auth": "xai-grok-cli",
          Accept: "application/json",
        },
      });

      if (response.status === 401 || response.status === 403) {
        return {
          fetchedAt,
          windows: [],
          error: `Grok sign-in rejected (HTTP ${response.status}). Sign in again.`,
          cached: false,
          resets: null,
          extra: null,
          signedOut: true,
        };
      }
      if (response.status === 429) {
        return {
          fetchedAt,
          windows: [],
          error: "Grok usage API rate-limited; backing off.",
          cached: false,
          resets: null,
          extra: null,
          retryAt: Date.now() + retryDelayMs(response.headers.get("retry-after")),
        };
      }
      if (!response.ok) {
        return { fetchedAt, windows: [], error: `Grok usage API returned HTTP ${response.status}`, cached: false, resets: null, extra: null };
      }
      const parsed = parseGrokBilling(await response.json());
      return { fetchedAt, windows: parsed.windows, error: parsed.error, cached: false, resets: null, extra: null };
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

  redeemReset = unsupportedRedeem;

  async login(home: string | null, _method: LoginMethod): Promise<LoginHandle> {
    const { command, prefix } = await providerCommand("grok");
    const shim = await browserCaptureScript();
    const quiet = await quietBrowserDir();
    const capture = join(tmpdir(), `paseo-pulse-grok-${randomBytes(6).toString("hex")}.url`);
    const env = spawnEnv(await this.env(home));
    if (shim) {
      env.BROWSER = shim;
      env.PASEO_ACCOUNTS_BROWSER_OUT = capture;
    }
    if (quiet) env.PATH = `${quiet}:${env.PATH ?? ""}`;
    return new GrokLogin(command, [...prefix, "login"], env, shim ? capture : null);
  }

  async logout(home: string | null): Promise<void> {
    const { command, prefix } = await providerCommand("grok");
    const result = await run(command, [...prefix, "logout"], { env: spawnEnv(await this.env(home)), timeoutMs: 20_000 });
    if (result.code !== 0 && home) {
      await rm(join(home, "auth.json"), { force: true });
    }
  }

  detectLimit = detectGrokLimit;
  detectSignOut = detectGrokSignOut;
}

class GrokLogin extends ProgressEmitter implements LoginHandle {
  readonly finished: Promise<{ ok: boolean; message: string | null }>;
  private readonly child;
  private output = "";
  private poll: ReturnType<typeof setInterval> | null = null;
  private canceled = false;
  private exited = false;
  private killTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(command: string, args: string[], env: NodeJS.ProcessEnv, private readonly capture: string | null) {
    super();
    this.child = spawn(command, args, { env, stdio: ["pipe", "pipe", "pipe"] });
    this.child.stdin.on("error", () => undefined);
    this.finished = new Promise((resolve) => {
      this.child.on("error", (error) => {
        this.stop();
        resolve({ ok: false, message: `Could not start Grok CLI: ${error.message}` });
      });
      this.child.on("close", (code) => {
        this.exited = true;
        this.stop();
        if (this.canceled) return resolve({ ok: false, message: "Sign-in was canceled." });
        if (code === 0) return resolve({ ok: true, message: null });
        const lastLine = this.output.split("\n").map((l) => l.trim()).filter(Boolean).pop();
        resolve({ ok: false, message: lastLine || "Grok sign-in did not finish." });
      });
    });

    const handleChunk = (chunk: string) => {
      this.output = (this.output + stripAnsi(chunk)).slice(-16_384);
      const url = firstUrl(this.output, /x\.ai|grok\.com/i);
      const codeMatch = this.output.match(/\b([A-Z0-9]{4}-[A-Z0-9]{4})\b/);
      if (url || codeMatch) {
        this.update({
          step: "waiting",
          ...(url ? { url } : {}),
          ...(codeMatch?.[1] ? { userCode: codeMatch[1] } : {}),
        });
      }
    };
    this.child.stdout.setEncoding("utf8");
    this.child.stderr.setEncoding("utf8");
    this.child.stdout.on("data", handleChunk);
    this.child.stderr.on("data", handleChunk);

    if (capture) {
      const startedAt = Date.now();
      this.poll = setInterval(() => {
        void readFile(capture, "utf8")
          .then((value) => {
            const url = value.trim();
            if (url.startsWith("http") && url !== this.progress.url) this.update({ step: "waiting", url });
          })
          .catch(() => undefined);
        if (Date.now() - startedAt > 20_000 && this.poll) clearInterval(this.poll);
      }, 250);
    }
  }

  async submitCode(code: string): Promise<void> {
    const trimmed = code.trim();
    if (!trimmed) throw new Error("Paste the code from the sign-in page.");
    if (this.exited) throw new Error("This sign-in has ended. Start again.");
    this.child.stdin.write(`${trimmed}\n`);
  }

  cancel(): void {
    if (this.exited || this.canceled) return;
    this.canceled = true;
    this.child.kill("SIGTERM");
    this.killTimer = setTimeout(() => {
      if (!this.exited) this.child.kill("SIGKILL");
    }, 3_000);
    this.killTimer.unref();
  }

  private stop(): void {
    clearTimeout(this.killTimer);
    if (this.poll) clearInterval(this.poll);
    if (this.capture) void rm(this.capture, { force: true });
  }
}
