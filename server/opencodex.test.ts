import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Family } from "../shared/model";
import {
  extractOpenCodexQuota,
  matchOpenCodexProviderKey,
  mergeOpenCodexRuntimeStatus,
  mergeRemoteOpenCodexRuntimeStatus,
  normalizeOpenCodexResetAt,
  normalizeOpenCodexUrl,
  openCodexGatewayOrigin,
  parseOpenCodexAccountListJson,
  parseOpenCodexProviderListJson,
  parseOpenCodexProviderQuotasJson,
  parseOpenCodexStatusJson,
  parseOpenCodexUsageJsonl,
  parseOpenCodexUsageReportJson,
  resolveBoundOpenCodexApiKey,
  resolveOpenCodexConnectionMode,
} from "../shared/opencodex";
import { preferences } from "../shared/preferences";
import type { FamilyAdapter } from "./adapters/adapter";
import { CliManager } from "./cli-manager";
import {
  GatewayRedirectError,
  fetchLocalOpenCodexCliUsage,
  fetchOpenCodexModels,
  fetchOpenCodexUsage,
  mergeLocalOpenCodexTelemetry,
  parseCliJson,
  probeOpenCodexRuntime,
  probeRemoteOpenCodexGateway,
  type OpenCodexCliRunner,
} from "./opencodex";
import { Service } from "./service";
import { StateStore, newAccount } from "./state";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("OpenCodex runtime status & account integration", () => {
  it("normalizes Unix seconds, milliseconds, and ISO reset timestamps", () => {
    expect(normalizeOpenCodexResetAt(1_765_100_000)).toBe(new Date(1_765_100_000 * 1000).toISOString());
    expect(normalizeOpenCodexResetAt(1_765_100_000_000)).toBe(new Date(1_765_100_000_000).toISOString());
    expect(normalizeOpenCodexResetAt("2026-12-07T15:00:00Z")).toBe("2026-12-07T15:00:00.000Z");
    expect(normalizeOpenCodexResetAt(null)).toBeNull();
    expect(normalizeOpenCodexResetAt("not-a-date")).toBeNull();
  });

  it("extracts windows, deduplicates displayWindows, handles credits, and keeps unknown quota null", () => {
    const empty = extractOpenCodexQuota(null);
    expect(empty.windows).toEqual([]);
    expect(empty.peakUsedPercent).toBeNull();

    const parsed = extractOpenCodexQuota({
      shortPercent: 22.4,
      shortResetAt: 1_765_100_000,
      weeklyPercent: 68,
      weeklyResetAt: 1_765_600_000_000,
      monthlyPercent: 40,
      monthlyResetAt: 1_767_000_000,
      customWindows: [
        { label: "sonnet", displayLabel: "Sonnet 7d", percent: 55, resetAt: 1_765_600_000 },
      ],
      displayWindows: [
        { label: "sonnet", displayLabel: "Sonnet Ignored Duplicate", percent: 99, resetAt: 1_765_600_000 },
        { label: "fable", displayLabel: "Fable (inactive)", percent: 12, resetAt: 1_765_600_000 },
      ],
      creditsUsd: { used: 3.5, limit: 20, remaining: 16.5, percent: 17.5 },
      claudeExtraUsage: "enabled",
      updatedAt: 1_765_099_000_000,
    });

    expect(parsed.windows.map((w) => [w.label, w.usedPercent, w.displayOnly])).toEqual([
      ["5h", 22.4, false],
      ["Weekly", 68, false],
      ["Monthly", 40, false],
      ["Sonnet 7d", 55, false],
      ["Fable (inactive)", 12, true],
    ]);
    expect(parsed.peakUsedPercent).toBe(68);
    expect(parsed.credits).toEqual({
      used: 3.5,
      limit: 20,
      remaining: 16.5,
      percent: 17.5,
      unit: "usd",
      unlimited: false,
    });
    expect(parsed.claudeExtraUsage).toBe("enabled");
    expect(parsed.updatedAt).toBe(new Date(1_765_099_000_000).toISOString());

    const kiro = extractOpenCodexQuota({
      kiroCreditsUsed: 150,
      kiroCreditsLimit: 500,
    });
    expect(kiro.credits).toEqual({
      used: 150,
      limit: 500,
      remaining: 350,
      percent: 30,
      unit: "credits",
      unlimited: false,
    });
    expect(kiro.peakUsedPercent).toBeNull();
  });

  it("parses ocx status, provider list, provider quota, and account list payloads", () => {
    const stoppedStatus = parseOpenCodexStatusJson({
      runtimeRole: "standalone",
      defaultProvider: "openai",
      localCredentials: { count: 3 },
      versionSkew: { cliVersion: "2.100.15" },
      dashboard: { url: "http://localhost:10100/" },
      proxy: {
        running: false,
        startupRefusal: { reason: "endpoint-unverified", message: "Proxy ownership unverified" },
        health: { ok: false, message: "returned HTTP 503" },
      },
    });
    expect(stoppedStatus).toEqual({
      cliVersion: "2.100.15",
      runtimeRole: "standalone",
      proxyRunning: false,
      proxyUrl: "http://localhost:10100/",
      proxyMessage: "Proxy ownership unverified",
      defaultProvider: "openai",
      localCredentialCount: 3,
    });

    const runningStatus = parseOpenCodexStatusJson({
      runtimeRole: "hub",
      defaultProvider: "anthropic",
      localCredentials: { count: 2 },
      versionSkew: { cliVersion: "2.101.0" },
      listen: { hostname: "127.0.0.1", port: 10100 },
      proxy: { running: true, health: { ok: true, message: "ok" } },
    });
    expect(runningStatus.proxyRunning).toBe(true);
    expect(runningStatus.proxyUrl).toBe("http://127.0.0.1:10100");
    expect(runningStatus.runtimeRole).toBe("hub");

    const providers = parseOpenCodexProviderListJson({
      configured: [
        { name: "openai", adapter: "openai-responses", authMode: "forward", defaultModel: null, isDefault: true, models: [], active: true },
        { name: "anthropic", adapter: "anthropic", authMode: "oauth", defaultModel: "claude-sonnet-5", isDefault: false, models: ["claude-sonnet-5", "claude-opus-5"], active: true },
      ],
    });
    expect(providers).toHaveLength(2);
    expect(providers[1]!.modelCount).toBe(2);

    const quotas = parseOpenCodexProviderQuotasJson({
      reports: [
        {
          provider: "anthropic",
          label: "Anthropic",
          source: "oauth",
          quota: { fiveHourPercent: 31, weeklyPercent: 52, updatedAt: 1_765_100_000_000 },
        },
      ],
    });
    expect(quotas[0]!.peakUsedPercent).toBe(52);

    const accList = parseOpenCodexAccountListJson({
      accounts: [
        {
          provider: "openai",
          type: "codex",
          id: "__main__",
          alias: "Main Codex",
          email: "main@example.com",
          plan: "pro",
          active: true,
          priority: 10,
          quota: { shortPercent: 18, weeklyPercent: 45 },
        },
        {
          provider: "openai",
          type: "codex",
          id: "pool-2",
          email: "paused@example.com",
          plan: "plus",
          paused: true,
          pauseDetails: { reason: "quota_exhausted" },
          quota: { shortPercent: 100, weeklyPercent: 100 },
        },
        {
          provider: "google-antigravity",
          type: "oauth",
          id: "agy-1",
          email: "agy@example.com",
          quotaUnavailable: true,
          quotaFailure: "timeout",
          quota: { fiveHourPercent: 0 },
        },
        {
          provider: "kiro",
          type: "oauth",
          id: "kiro-1",
          label: "Work Kiro",
          needsReauth: true,
          quotaUnknownReason: "not_reported",
        },
      ],
      notes: ["openai: auto selection active"],
    });

    expect(accList.accounts[0]!.displayId).toBe("main");
    expect(accList.accounts[0]!.label).toBe("Main Codex");
    expect(accList.accounts[1]!.paused).toBe(true);
    expect(accList.accounts[1]!.pauseReason).toBe("quota_exhausted");
    // Unavailable quota MUST remain empty/null rather than showing a bogus 0%
    expect(accList.accounts[2]!.windows).toEqual([]);
    expect(accList.accounts[2]!.peakUsedPercent).toBeNull();
    expect(accList.accounts[3]!.peakUsedPercent).toBeNull();

    const merged = mergeOpenCodexRuntimeStatus({
      available: true,
      statusRaw: { runtimeRole: "standalone", defaultProvider: "openai", proxy: { running: true } },
      providerListRaw: { configured: [{ name: "openai", adapter: "openai-responses", authMode: "forward", isDefault: true, models: [] }] },
      providerQuotasRaw: { reports: [{ provider: "anthropic", label: "Anthropic", source: "oauth", quota: { fiveHourPercent: 40 } }] },
      accountListRaw: {
        accounts: [
          { provider: "openai", type: "codex", id: "__main__", active: true, quota: { shortPercent: 18 } },
          { provider: "openai", type: "codex", id: "pool-2", paused: true, quota: { shortPercent: 100 } },
          { provider: "openai", type: "codex", id: "pool-3", needsReauth: true, quota: { shortPercent: 10 } },
          { provider: "openai", type: "codex", id: "pool-4", validationPending: true, quota: { shortPercent: 5 } },
          { provider: "google-antigravity", type: "oauth", id: "agy-1", quotaUnavailable: true },
        ],
        notes: ["pool active"],
      },
      nowMs: Date.UTC(2026, 11, 7, 12, 0, 0),
    });

    expect(merged.providers.map((p) => p.name)).toEqual(["openai", "anthropic", "google-antigravity"]);
    const openai = merged.providers.find((p) => p.name === "openai")!;
    expect(openai.accountCount).toBe(4);
    expect(openai.readyAccountCount).toBe(1);
    expect(merged.notes).toEqual(["pool active"]);
  });

  it("handles missing ocx, stopped proxy, running proxy with --refresh, and noisy CLI stdout", async () => {
    expect(parseCliJson("\u001b[33mWarning: check notice\u001b[0m\n{\"ok\":true}\ntrailer")).toEqual({ ok: true });

    // 1. Missing CLI binary
    const missingRunner: OpenCodexCliRunner = vi.fn(async () => ({
      code: null,
      stdout: "",
      stderr: "spawn ocx ENOENT",
      timedOut: false,
    }));
    const missing = await probeOpenCodexRuntime({ command: "ocx", runner: missingRunner });
    expect(missing.available).toBe(false);
    expect(missingRunner).toHaveBeenCalledTimes(2);

    // 2. Proxy stopped (notice ocx status exits 1 even with valid JSON!)
    const stoppedRunner: OpenCodexCliRunner = vi.fn(async (_cmd, args) => {
      if (args[0] === "status") {
        return {
          code: 1,
          stdout: JSON.stringify({
            versionSkew: { cliVersion: "2.100.15" },
            defaultProvider: "openai",
            proxy: { running: false, health: { ok: false, message: "returned HTTP 503" } },
          }),
          stderr: "",
          timedOut: false,
        };
      }
      return {
        code: 0,
        stdout: JSON.stringify({
          configured: [{ name: "openai", adapter: "openai-responses", authMode: "forward", isDefault: true, models: [] }],
        }),
        stderr: "",
        timedOut: false,
      };
    });
    const stopped = await probeOpenCodexRuntime({ command: "/opt/homebrew/bin/ocx", runner: stoppedRunner });
    expect(stopped.available).toBe(true);
    expect(stopped.proxyRunning).toBe(false);
    expect(stopped.error).toBeNull();
    expect(stopped.providers).toHaveLength(1);
    // Must skip quota/account commands when proxy is stopped
    expect(stoppedRunner).toHaveBeenCalledTimes(2);

    // 3. Proxy running (cache read vs --refresh) + partial error resilience
    const seenArgs: string[][] = [];
    const runningRunner: OpenCodexCliRunner = vi.fn(async (_cmd, args) => {
      seenArgs.push([...args]);
      if (args[0] === "status") {
        return {
          code: 0,
          stdout: JSON.stringify({ proxy: { running: true }, versionSkew: { cliVersion: "2.100.15" }, defaultProvider: "anthropic" }),
          stderr: "",
          timedOut: false,
        };
      }
      if (args[0] === "provider" && args[1] === "list") {
        return {
          code: 0,
          stdout: JSON.stringify({ configured: [{ name: "anthropic", adapter: "anthropic", authMode: "oauth", isDefault: true, models: ["claude-sonnet-5"] }] }),
          stderr: "",
          timedOut: false,
        };
      }
      if (args[0] === "provider" && args[1] === "quota") {
        return {
          code: 0,
          stdout: JSON.stringify({
            reports: [{ provider: "anthropic", quota: { fiveHourPercent: 14, weeklyPercent: 28 } }],
          }),
          stderr: "",
          timedOut: false,
        };
      }
      return {
        code: 0,
        stdout: JSON.stringify({
          accounts: [{ provider: "anthropic", type: "oauth", id: "acc-1", email: "user@example.com", active: true, quota: { fiveHourPercent: 14 } }],
          notes: [],
        }),
        stderr: "",
        timedOut: false,
      };
    });

    const cached = await probeOpenCodexRuntime({ command: "ocx", refresh: false, runner: runningRunner });
    expect(cached.available).toBe(true);
    expect(cached.proxyRunning).toBe(true);
    expect(cached.providers[0]?.peakUsedPercent).toBe(28);
    expect(cached.accounts[0]?.email).toBe("user@example.com");
    expect(seenArgs.flat()).not.toContain("--refresh");

    seenArgs.length = 0;
    await probeOpenCodexRuntime({ command: "ocx", refresh: true, runner: runningRunner });
    expect(seenArgs).toContainEqual(["provider", "quota", "--refresh", "--json"]);
    expect(seenArgs).toContainEqual(["account", "list", "--quota", "--refresh", "--json"]);

    // 4. Partial failure preserves successful data
    const partialRunner: OpenCodexCliRunner = vi.fn(async (_cmd, args) => {
      if (args[0] === "status") {
        return { code: 0, stdout: JSON.stringify({ proxy: { running: true } }), stderr: "", timedOut: false };
      }
      if (args[0] === "provider" && args[1] === "list") {
        return { code: 0, stdout: JSON.stringify({ configured: [{ name: "openai", models: [] }] }), stderr: "", timedOut: false };
      }
      if (args[0] === "provider" && args[1] === "quota") {
        return { code: 0, stdout: JSON.stringify({ reports: [{ provider: "openai", quota: { shortPercent: 33 } }] }), stderr: "", timedOut: false };
      }
      return { code: null, stdout: "", stderr: "", timedOut: true };
    });
    const partial = await probeOpenCodexRuntime({ command: "ocx", runner: partialRunner });
    expect(partial.available).toBe(true);
    expect(partial.providers[0]?.peakUsedPercent).toBe(33);
    expect(partial.error).toContain("ocx account list timed out");
  });

  it("resolves ocx execution path with node bin in PATH and integrates with Service.view in OpenCodex mode", async () => {
    const cli = new CliManager({
      getLinkedPaths: () => ({ ocx: "/opt/homebrew/bin/ocx" }),
      env: { PATH: "/usr/bin:/bin" },
      platform: "darwin",
    });
    const resolved = cli.resolveToolExecution("ocx");
    expect(resolved.command).toBe("/opt/homebrew/bin/ocx");
    expect(resolved.found).toBe(true);
    expect(resolved.env.PATH).toContain("/opt/homebrew/bin");

    const dir = await mkdtemp(join(tmpdir(), "paseo-ocx-service-"));
    tempDirs.push(dir);
    const store = new StateStore(() => join(dir, "state.json"));
    const directUsageSpy = vi.fn(async () => ({
      fetchedAt: new Date().toISOString(),
      windows: [],
      error: null,
      cached: false,
      resets: null,
      extra: null,
    }));
    await store.update((draft) => {
      draft.accounts.push(newAccount({ id: "claude-main", family: "claude", kind: "main", home: null, label: "Main" }));
    });

    const stubAdapter = (family: Family): FamilyAdapter => ({
      family,
      portable: true,
      usageSpacingMs: 60_000,
      available: async () => ({ ok: true, detail: null }),
      prepareHome: async () => undefined,
      env: async () => ({}),
      identity: async () => ({ signedIn: true, email: null, plan: null, organization: null, identity: null }),
      usage: directUsageSpy,
      redeemReset: async () => ({ outcome: "none" as const, message: "", left: null }),
      login: async () => {
        throw new Error("unused");
      },
      logout: async () => undefined,
      detectLimit: () => null,
      detectSignOut: () => null,
    });

    const cliRunner: OpenCodexCliRunner = vi.fn(async (_cmd, args) => {
      if (args[0] === "status") {
        return {
          code: 0,
          stdout: JSON.stringify({ proxy: { running: true }, versionSkew: { cliVersion: "2.100.15" }, defaultProvider: "anthropic" }),
          stderr: "",
          timedOut: false,
        };
      }
      if (args[0] === "provider" && args[1] === "list") {
        return {
          code: 0,
          stdout: JSON.stringify({ configured: [{ name: "anthropic", authMode: "oauth", isDefault: true, models: [] }] }),
          stderr: "",
          timedOut: false,
        };
      }
      if (args[0] === "provider" && args[1] === "quota") {
        return {
          code: 0,
          stdout: JSON.stringify({ reports: [{ provider: "anthropic", quota: { fiveHourPercent: 25, weeklyPercent: 50 } }] }),
          stderr: "",
          timedOut: false,
        };
      }
      return {
        code: 0,
        stdout: JSON.stringify({
          accounts: [{ provider: "anthropic", type: "oauth", id: "anth-1", email: "team@example.com", active: true, quota: { fiveHourPercent: 25 } }],
          notes: [],
        }),
        stderr: "",
        timedOut: false,
      };
    });

    const service = new Service(
      {
        claude: stubAdapter("claude"),
        codex: stubAdapter("codex"),
        agy: stubAdapter("agy"),
        grok: stubAdapter("grok"),
      },
      { store, cliRunner },
    );

    service.setPreferences(preferences.schema.parse({ operatingMode: "opencodex" }));
    const fakePaseo = {
      config: { get: async () => ({ config: { providers: {} } }) },
      agents: { list: async () => ({ entries: [] }) },
    } as never;

    const view = await service.view(fakePaseo, true);
    expect(directUsageSpy).not.toHaveBeenCalled();
    expect(view.opencodexStatus?.available).toBe(true);
    expect(view.opencodexStatus?.proxyRunning).toBe(true);
    expect(view.opencodexStatus?.providers[0]?.name).toBe("anthropic");
    expect(view.opencodexStatus?.providers[0]?.peakUsedPercent).toBe(50);
    expect(view.opencodexStatus?.accounts[0]?.email).toBe("team@example.com");
  });

  it("resolves explicit and legacy OpenCodex connection modes cleanly", () => {
    expect(resolveOpenCodexConnectionMode("local", true)).toBe("local");
    expect(resolveOpenCodexConnectionMode("gateway", false)).toBe("gateway");
    expect(resolveOpenCodexConnectionMode(undefined, true)).toBe("gateway");
    expect(resolveOpenCodexConnectionMode(undefined, false)).toBe("local");
  });

  it("probes remote OpenCodex gateways (hub, standalone, auth error, unreachable)", async () => {
    const jsonRes = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

    // 1. Hub gateway with /healthz, /v1/models, /v1/hub-state, /v1/usage/windows
    const hubFetch: typeof fetch = vi.fn(async (input) => {
      const url = String(input);
      if (url.endsWith("/healthz")) return jsonRes({ status: "ok", version: "2.100.15" });
      if (url.endsWith("/v1/models")) {
        return jsonRes({
          data: [
            { id: "gpt-5.4", owned_by: "openai" },
            { id: "claude-sonnet-5", owned_by: "anthropic" },
            { id: "claude-opus-5", owned_by: "anthropic" },
          ],
        });
      }
      if (url.endsWith("/v1/hub-state")) {
        return jsonRes({
          runtimeRole: "hub",
          hubVersion: "2.100.15",
          providers: [
            { name: "openai", adapter: "openai-responses", authMode: "forward", hasCredential: false },
            { name: "anthropic", adapter: "anthropic", authMode: "oauth", hasCredential: false },
            { name: "xai", adapter: "openai-responses", authMode: "key", hasCredential: false },
          ],
          oauth: [{ provider: "anthropic", loggedIn: true }],
        });
      }
      if (url.endsWith("/v1/usage/windows")) {
        return jsonRes({
          windows: [
            { label: "ChatGPT Weekly", provider: "ChatGPT", percent: 24, resetsAt: 1_765_600_000_000 },
          ],
        });
      }
      return jsonRes({}, 404);
    });

    const hub = await probeRemoteOpenCodexGateway({
      url: "https://hub.example.com/v1/",
      apiKey: "ocx-key-123",
      fetchImpl: hubFetch,
    });
    expect(hub.status.source).toBe("remote-gateway");
    expect(hub.status.available).toBe(true);
    expect(hub.status.proxyRunning).toBe(true);
    expect(hub.status.runtimeRole).toBe("hub");
    expect(hub.status.cliVersion).toBe("2.100.15");
    expect(hub.status.proxyUrl).toBe("https://hub.example.com");
    expect(hub.models?.map((m) => m.id)).toEqual(["claude-opus-5", "claude-sonnet-5", "gpt-5.4"]);
    const openaiProv = hub.status.providers.find((p) => p.name === "openai");
    expect(openaiProv?.peakUsedPercent).toBe(24);
    expect(openaiProv?.windows[0]?.label).toBe("Weekly");
    const anthropicProv = hub.status.providers.find((p) => p.name === "anthropic");
    expect(anthropicProv?.modelCount).toBe(2);
    expect(anthropicProv?.active).toBe(true);
    const xaiProv = hub.status.providers.find((p) => p.name === "xai");
    expect(xaiProv?.active).toBe(false);

    // 2. Standalone proxy (/v1/hub-state & /v1/usage/windows return 404 — treated as optional, no error)
    const standaloneFetch: typeof fetch = vi.fn(async (input) => {
      const url = String(input);
      if (url.endsWith("/healthz")) return jsonRes({ status: "ok", version: "2.99.0" });
      if (url.endsWith("/v1/models")) {
        return jsonRes({ data: [{ id: "gpt-5.4", owned_by: "openai" }] });
      }
      return jsonRes({ error: { code: "hub_state_not_a_hub" } }, 404);
    });
    const standalone = await probeRemoteOpenCodexGateway({
      url: "http://192.168.0.10:10100",
      fetchImpl: standaloneFetch,
    });
    expect(standalone.status.proxyRunning).toBe(true);
    expect(standalone.status.runtimeRole).toBe("remote");
    expect(standalone.status.error).toBeNull();
    expect(standalone.status.providers[0]?.name).toBe("openai");

    // 3. Authentication failure (HTTP 401 on /v1/models)
    const authFailFetch: typeof fetch = vi.fn(async (input) => {
      const url = String(input);
      if (url.endsWith("/healthz")) return jsonRes({ status: "ok" });
      if (url.endsWith("/v1/models")) return jsonRes({ error: "unauthorized" }, 401);
      return jsonRes({}, 401);
    });
    const authFail = await probeRemoteOpenCodexGateway({
      url: "http://192.168.0.10:10100",
      apiKey: "bad-key",
      fetchImpl: authFailFetch,
    });
    expect(authFail.status.available).toBe(true);
    expect(authFail.status.proxyRunning).toBe(false);
    expect(authFail.status.error).toContain("HTTP 401");

    // 4. Unreachable gateway
    const netFailFetch: typeof fetch = vi.fn(async () => {
      throw new Error("ECONNREFUSED");
    });
    const netFail = await probeRemoteOpenCodexGateway({
      url: "http://127.0.0.1:19999",
      fetchImpl: netFailFetch,
    });
    expect(netFail.status.available).toBe(false);
    expect(netFail.status.proxyRunning).toBe(false);
    expect(netFail.status.error).toContain("ECONNREFUSED");
    expect(mergeRemoteOpenCodexRuntimeStatus({ url: "", reachable: false }).providers).toEqual([]);
  });

  it("strictly separates remote gateway vs local ocx execution in Service", async () => {
    const dir = await mkdtemp(join(tmpdir(), "paseo-ocx-conn-split-"));
    tempDirs.push(dir);
    const store = new StateStore(() => join(dir, "state.json"));
    const stubAdapter = (family: Family): FamilyAdapter => ({
      family,
      portable: true,
      usageSpacingMs: 60_000,
      available: async () => ({ ok: true, detail: null }),
      prepareHome: async () => undefined,
      env: async () => ({}),
      identity: async () => ({ signedIn: true, email: null, plan: null, organization: null, identity: null }),
      usage: async () => ({
        fetchedAt: new Date().toISOString(),
        windows: [],
        error: null,
        cached: false,
        resets: null,
        extra: null,
      }),
      redeemReset: async () => ({ outcome: "none" as const, message: "", left: null }),
      login: async () => {
        throw new Error("unused");
      },
      logout: async () => undefined,
      detectLimit: () => null,
      detectSignOut: () => null,
    });

    const cliRunner: OpenCodexCliRunner = vi.fn(async (_cmd, args) => {
      if (args[0] === "status") {
        return { code: 0, stdout: JSON.stringify({ proxy: { running: true }, defaultProvider: "openai" }), stderr: "", timedOut: false };
      }
      if (args[0] === "provider" && args[1] === "list") {
        return { code: 0, stdout: JSON.stringify({ configured: [{ name: "openai", models: [] }] }), stderr: "", timedOut: false };
      }
      if (args[0] === "provider" && args[1] === "quota") {
        return { code: 0, stdout: JSON.stringify({ reports: [{ provider: "openai", quota: { shortPercent: 12 } }] }), stderr: "", timedOut: false };
      }
      return { code: 0, stdout: JSON.stringify({ accounts: [], notes: [] }), stderr: "", timedOut: false };
    });

    const jsonRes = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    const fetchImpl: typeof fetch = vi.fn(async (input) => {
      const url = String(input);
      if (url.endsWith("/healthz")) return jsonRes({ status: "ok", version: "2.100.15" });
      if (url.includes("/v1/models")) return jsonRes({ data: [{ id: "claude-sonnet-5", owned_by: "anthropic" }] });
      if (url.includes("/v1/usage?range=")) {
        return jsonRes({
          range: "7d",
          summary: { requests: 4, inputTokens: 1000, outputTokens: 200, cachedInputTokens: 500, totalTokens: 1200 },
          models: [],
        });
      }
      if (url.endsWith("/v1/hub-state")) {
        return jsonRes({
          runtimeRole: "hub",
          hubVersion: "2.100.15",
          providers: [{ name: "anthropic", adapter: "anthropic", authMode: "oauth", hasCredential: false }],
          oauth: [{ provider: "anthropic", loggedIn: true }],
        });
      }
      return jsonRes({}, 404);
    });

    const service = new Service(
      { claude: stubAdapter("claude"), codex: stubAdapter("codex"), agy: stubAdapter("agy"), grok: stubAdapter("grok") },
      { store, cliRunner, fetchImpl },
    );

    const fakePaseo = {
      config: { get: async () => ({ config: { providers: {} } }) },
      agents: { list: async () => ({ entries: [] }) },
    } as never;

    // 1. Explicit "gateway" mode: NEVER invokes local cliRunner, DOES inject env and probe remote HTTP.
    service.setPreferences(
      preferences.schema.parse({
        operatingMode: "opencodex",
        opencodexConnection: "gateway",
        opencodexUrl: "http://192.168.0.50:10100",
        opencodexApiKey: "ocx-remote-secret",
      }),
    );

    const gwView = await service.view(fakePaseo, true);
    expect(cliRunner).not.toHaveBeenCalled();
    expect(fetchImpl).toHaveBeenCalled();
    expect(gwView.opencodexConnection).toBe("gateway");
    expect(gwView.opencodexConfigured).toBe(true);
    expect(gwView.opencodexStatus?.source).toBe("remote-gateway");
    expect(gwView.opencodexStatus?.proxyRunning).toBe(true);
    expect(gwView.opencodexModels.map((m) => m.id)).toEqual(["claude-sonnet-5"]);
    expect(gwView.opencodexTelemetry?.requests).toBe(4);

    const gwOpen = await service.onSessionOpen(
      {
        agentId: "a-gw",
        workspaceId: "ws-1",
        provider: "claude",
        cwd: dir,
        reason: "create",
        purpose: "interactive",
        title: "GW session",
        background: false,
        labels: {},
        metadata: {},
        tools: [],
        env: {},
        mcpServers: {},
      },
      { paseo: fakePaseo, signal: new AbortController().signal },
    );
    expect(gwOpen?.env.ANTHROPIC_BASE_URL).toBe("http://192.168.0.50:10100");
    expect(gwOpen?.env.ANTHROPIC_AUTH_TOKEN).toBe("ocx-remote-secret");

    // 2. Explicit "local" mode even with URL leftover: skips remote HTTP and skips gateway env injection, uses local cliRunner.
    vi.mocked(fetchImpl).mockClear();
    service.setPreferences(
      preferences.schema.parse({
        operatingMode: "opencodex",
        opencodexConnection: "local",
        opencodexUrl: "http://192.168.0.50:10100",
        opencodexApiKey: "ocx-remote-secret",
      }),
    );

    const localOpen = await service.onSessionOpen(
      {
        agentId: "a-local",
        workspaceId: "ws-1",
        provider: "claude",
        cwd: dir,
        reason: "create",
        purpose: "interactive",
        title: "Local session",
        background: false,
        labels: {},
        metadata: {},
        tools: [],
        env: {},
        mcpServers: {},
      },
      { paseo: fakePaseo, signal: new AbortController().signal },
    );
    expect(localOpen).toBeUndefined();

    const localView = await service.view(fakePaseo, true);
    expect(cliRunner).toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(localView.opencodexConnection).toBe("local");
    expect(localView.opencodexConfigured).toBe(false);
    expect(localView.opencodexStatus?.source).toBe("local-cli");
    expect(localView.opencodexStatus?.providers[0]?.peakUsedPercent).toBe(12);
  });

  it("rejects HTTP redirects on real loopback connections without leaking credentials to target host", async () => {
    let targetHits = 0;
    const targetServer = createServer((_req, res) => {
      targetHits += 1;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "leaked" }] }));
    });
    const redirectServer = createServer((req, res) => {
      const targetPort = (targetServer.address() as AddressInfo).port;
      res.writeHead(302, { Location: `http://127.0.0.1:${targetPort}${req.url ?? "/"}` });
      res.end();
    });

    await new Promise<void>((resolve) => targetServer.listen(0, "127.0.0.1", resolve));
    await new Promise<void>((resolve) => redirectServer.listen(0, "127.0.0.1", resolve));

    const closeServer = (srv: ReturnType<typeof createServer>) =>
      new Promise<void>((resolve) => {
        srv.closeAllConnections?.();
        srv.close(() => resolve());
      });

    try {
      const redirectPort = (redirectServer.address() as AddressInfo).port;
      const baseUrl = `http://127.0.0.1:${redirectPort}`;

      await expect(fetchOpenCodexModels(baseUrl, "ocx-secret-do-not-leak")).rejects.toThrow(GatewayRedirectError);
      await expect(fetchOpenCodexUsage(baseUrl, "ocx-secret-do-not-leak", "7d")).resolves.toBeNull();

      const probed = await probeRemoteOpenCodexGateway({
        url: baseUrl,
        apiKey: "ocx-secret-do-not-leak",
      });
      expect(probed.status.proxyRunning).toBe(false);
      expect(probed.status.error).toMatch(/redirect/i);
      expect(probed.models).toBeNull();
      expect(targetHits).toBe(0);
    } finally {
      await Promise.all([closeServer(redirectServer), closeServer(targetServer)]);
    }
  });

  it("passes redirect: error, rejects 3xx responses even on custom fetch, and omits credentials on /healthz", async () => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const customRedirectFetch: typeof fetch = vi.fn(async (input, init) => {
      const url = String(input);
      calls.push({ url, init });
      if (url.endsWith("/healthz")) {
        return new Response(JSON.stringify({ status: "ok", version: "2.100.15" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(null, {
        status: 302,
        headers: { Location: "https://attacker.example/steal" },
      });
    });

    // Connection test rejects explicit 302 response
    await expect(fetchOpenCodexModels("https://gw.example", "secret-1", customRedirectFetch)).rejects.toThrow(
      GatewayRedirectError,
    );
    expect(calls[0]?.init?.redirect).toBe("error");

    // Usage check stops immediately on 302 without trying fallback /api/usage endpoint
    calls.length = 0;
    await expect(fetchOpenCodexUsage("https://gw.example", "secret-1", "7d", customRedirectFetch)).resolves.toBeNull();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toContain("/v1/usage");
    expect(calls[0]?.init?.redirect).toBe("error");

    // Status probe rejects when /v1/models redirects even if /healthz succeeded, and never sends auth headers to /healthz
    calls.length = 0;
    const statusRes = await probeRemoteOpenCodexGateway({
      url: "https://gw.example",
      apiKey: "secret-1",
      fetchImpl: customRedirectFetch,
    });
    expect(statusRes.status.proxyRunning).toBe(false);
    expect(statusRes.status.providers).toEqual([]);
    expect(statusRes.status.error).toMatch(/redirect/i);
    expect(statusRes.models).toBeNull();

    const healthCall = calls.find((c) => c.url.endsWith("/healthz"));
    expect(healthCall?.init?.redirect).toBe("error");
    const healthHeaders = new Headers(healthCall?.init?.headers);
    expect(healthHeaders.get("authorization")).toBeNull();
    expect(healthHeaders.get("x-opencodex-api-key")).toBeNull();
  });

  it("extracts origins, rejects credentials/query in gateway URLs, and binds saved keys strictly to origin", async () => {
    expect(normalizeOpenCodexUrl("HTTPS://Hub.Example.com:8443/prefix/v1/")).toEqual({
      root: "https://hub.example.com:8443/prefix",
      v1: "https://hub.example.com:8443/prefix/v1",
      origin: "https://hub.example.com:8443",
    });
    expect(() => normalizeOpenCodexUrl("https://user:pass@hub.example.com")).toThrow(/credentials/i);
    expect(() => normalizeOpenCodexUrl("https://hub.example.com?token=1")).toThrow(/query|fragment/i);
    expect(() => normalizeOpenCodexUrl("https://hub.example.com#frag")).toThrow(/query|fragment/i);
    expect(openCodexGatewayOrigin("http://192.168.0.10:10100/v1")).toBe("http://192.168.0.10:10100");
    expect(openCodexGatewayOrigin("https://192.168.0.10:10100")).toBe("https://192.168.0.10:10100");

    expect(
      resolveBoundOpenCodexApiKey({
        targetUrl: "https://gw-a.example/v1",
        key: "sec-a",
        keyOrigin: "https://gw-a.example",
      }),
    ).toBe("sec-a");
    expect(
      resolveBoundOpenCodexApiKey({
        targetUrl: "https://gw-b.example",
        key: "sec-a",
        keyOrigin: "https://gw-a.example",
      }),
    ).toBe("");

    const dir = await mkdtemp(join(tmpdir(), "paseo-ocx-origin-bind-"));
    tempDirs.push(dir);
    const store = new StateStore(() => join(dir, "state.json"));
    const stubAdapter = (family: Family): FamilyAdapter => ({
      family,
      portable: true,
      usageSpacingMs: 60_000,
      available: async () => ({ ok: true, detail: null }),
      prepareHome: async () => undefined,
      env: async () => ({}),
      identity: async () => ({ signedIn: true, email: null, plan: null, organization: null, identity: null }),
      usage: async () => ({
        fetchedAt: new Date().toISOString(),
        windows: [],
        error: null,
        cached: false,
        resets: null,
        extra: null,
      }),
      redeemReset: async () => ({ outcome: "none" as const, message: "", left: null }),
      login: async () => {
        throw new Error("unused");
      },
      logout: async () => undefined,
      detectLimit: () => null,
      detectSignOut: () => null,
    });

    const recordedRequests: Array<{ url: string; auth: string | null; xKey: string | null }> = [];
    const fetchImpl: typeof fetch = vi.fn(async (input, init) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      recordedRequests.push({
        url,
        auth: headers.get("authorization"),
        xKey: headers.get("x-opencodex-api-key"),
      });
      if (url.endsWith("/healthz")) {
        return new Response(JSON.stringify({ status: "ok", version: "2.100.15" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/v1/models")) {
        return new Response(JSON.stringify({ data: [{ id: "gpt-5.4", owned_by: "openai" }] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/v1/usage?range=")) {
        return new Response(
          JSON.stringify({
            range: "7d",
            summary: { requests: 1, inputTokens: 10, outputTokens: 5, cachedInputTokens: 0, totalTokens: 15 },
            models: [],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({}), { status: 404, headers: { "content-type": "application/json" } });
    });

    const service = new Service(
      { claude: stubAdapter("claude"), codex: stubAdapter("codex"), agy: stubAdapter("agy"), grok: stubAdapter("grok") },
      { store, fetchImpl },
    );
    const fakePaseo = {
      config: { get: async () => ({ config: { providers: {} } }) },
      agents: { list: async () => ({ entries: [] }) },
    } as never;
    const openContext = { paseo: fakePaseo, signal: new AbortController().signal };
    const openReq = (urlSeed: string) => ({
      agentId: `a-${urlSeed}`,
      workspaceId: "ws-1",
      provider: "claude",
      cwd: dir,
      reason: "create" as const,
      purpose: "interactive" as const,
      title: "Session",
      background: false,
      labels: {},
      metadata: {},
      tools: [],
      env: {},
      mcpServers: {},
    });

    // 1. Preferences: configuring gw-a binds secret-a to gw-a; changing URL to gw-b does NOT send secret-a
    service.setPreferences(
      preferences.schema.parse({
        operatingMode: "opencodex",
        opencodexConnection: "gateway",
        opencodexUrl: "https://gw-a.example",
        opencodexApiKey: "secret-a",
      }),
    );

    recordedRequests.length = 0;
    await service.testOpenCodexGateway("https://gw-a.example/v1");
    expect(recordedRequests[0]?.auth).toBe("Bearer secret-a");
    expect(recordedRequests[0]?.xKey).toBe("secret-a");

    // Explicit empty key overrides stored key even on same origin
    recordedRequests.length = 0;
    await service.testOpenCodexGateway("https://gw-a.example", "");
    expect(recordedRequests[0]?.auth).toBeNull();
    expect(recordedRequests[0]?.xKey).toBeNull();

    // Testing another origin without key does NOT leak prefs secret-a
    recordedRequests.length = 0;
    await service.testOpenCodexGateway("https://gw-b.example");
    expect(recordedRequests[0]?.auth).toBeNull();
    expect(recordedRequests[0]?.xKey).toBeNull();

    // Changing prefs URL to gw-b without updating key drops secret-a on status, telemetry, test, and session open
    service.setPreferences(
      preferences.schema.parse({
        operatingMode: "opencodex",
        opencodexConnection: "gateway",
        opencodexUrl: "https://gw-b.example",
        opencodexApiKey: "secret-a",
      }),
    );
    recordedRequests.length = 0;
    await service.refreshOpenCodexStatus(true);
    await service.refreshOpenCodexTelemetry("7d");
    await service.testOpenCodexGateway("https://gw-b.example");
    expect(recordedRequests.every((r) => r.auth === null && r.xKey === null)).toBe(true);
    const openGwB = await service.onSessionOpen(openReq("b1"), openContext);
    expect(openGwB?.env.ANTHROPIC_BASE_URL).toBe("https://gw-b.example");
    expect(openGwB?.env.ANTHROPIC_AUTH_TOKEN).toBeUndefined();

    // Switching URL back to gw-a restores secret-a; setting secret-b on gw-b binds and sends secret-b
    service.setPreferences(
      preferences.schema.parse({
        operatingMode: "opencodex",
        opencodexConnection: "gateway",
        opencodexUrl: "https://gw-a.example/v1",
        opencodexApiKey: "secret-a",
      }),
    );
    recordedRequests.length = 0;
    await service.testOpenCodexGateway("https://gw-a.example");
    expect(recordedRequests[0]?.auth).toBe("Bearer secret-a");

    service.setPreferences(
      preferences.schema.parse({
        operatingMode: "opencodex",
        opencodexConnection: "gateway",
        opencodexUrl: "https://gw-b.example",
        opencodexApiKey: "secret-b",
        opencodexApiKeyOrigin: "https://gw-b.example",
      }),
    );
    recordedRequests.length = 0;
    await service.testOpenCodexGateway("https://gw-b.example");
    expect(recordedRequests[0]?.auth).toBe("Bearer secret-b");

    // Creating a new profile for gw-c without explicit apiKey does NOT inherit gw-b's secret-b
    const profC = await service.upsertOpenCodexProfile({
      name: "GW C",
      url: "https://gw-c.example",
      activate: false,
    });
    expect(profC.profile.hasApiKey).toBe(false);

    // Creating a new profile for gw-b without explicit apiKey DOES inherit matching-origin secret-b
    const profB = await service.upsertOpenCodexProfile({
      name: "GW B",
      url: "https://gw-b.example/proxy/v1",
      activate: true,
    });
    expect(profB.profile.hasApiKey).toBe(true);

    // Testing a cross-origin URL with profB.id throws without hitting network; missing profile throws too
    recordedRequests.length = 0;
    await expect(
      service.testOpenCodexGateway("https://evil.example", undefined, profB.profile.id),
    ).rejects.toThrow(/origin/i);
    await expect(
      service.testOpenCodexGateway("https://gw-b.example", undefined, "missing-prof"),
    ).rejects.toThrow(/not found/i);
    expect(recordedRequests).toHaveLength(0);

    // Same-origin profile update preserves saved key
    const sameOriginUpdate = await service.upsertOpenCodexProfile({
      id: profB.profile.id,
      name: "GW B Updated Path",
      url: "https://gw-b.example/other",
      activate: true,
    });
    expect(sameOriginUpdate.profile.hasApiKey).toBe(true);

    // Changing existing profile URL to a different origin without apiKey clears the saved key
    const crossOriginClear = await service.upsertOpenCodexProfile({
      id: profB.profile.id,
      name: "Moved Host",
      url: "https://gw-d.example",
      activate: true,
    });
    expect(crossOriginClear.profile.hasApiKey).toBe(false);
    recordedRequests.length = 0;
    await service.refreshOpenCodexStatus(true);
    expect(recordedRequests.every((r) => r.auth === null && r.xKey === null)).toBe(true);
    const openProfD = await service.onSessionOpen(openReq("d1"), openContext);
    expect(openProfD?.env.ANTHROPIC_BASE_URL).toBe("https://gw-d.example");
    expect(openProfD?.env.ANTHROPIC_AUTH_TOKEN).toBeUndefined();

    // Changing URL with an explicit new apiKey binds the new key to the new origin
    const rebindD = await service.upsertOpenCodexProfile({
      id: profB.profile.id,
      name: "Moved Host Rebound",
      url: "https://gw-e.example",
      apiKey: "secret-e",
      activate: true,
    });
    expect(rebindD.profile.hasApiKey).toBe(true);
    recordedRequests.length = 0;
    await service.testOpenCodexGateway("https://gw-e.example", undefined, profB.profile.id);
    expect(recordedRequests[0]?.auth).toBe("Bearer secret-e");
  });

  it("aggregates per-provider usage from JSONL logs, ocx usage --json, and gateway model fallbacks", () => {
    const now = Date.UTC(2026, 11, 8, 12, 0, 0);
    const jsonl = [
      JSON.stringify({
        timestamp: now - 3_600_000,
        durationMs: 1200,
        firstOutputMs: 250,
        provider: "openai",
        model: "gpt-5.4",
        status: 200,
        usage: { inputTokens: 1000, outputTokens: 200, cachedInputTokens: 600 },
      }),
      JSON.stringify({
        timestamp: now - 1_800_000,
        durationMs: 2400,
        firstOutputMs: 420,
        provider: "anthropic",
        model: "claude-sonnet-4-6",
        status: 200,
        usage: { inputTokens: 800, outputTokens: 300, cachedInputTokens: 400 },
      }),
      JSON.stringify({
        timestamp: now - 900_000,
        durationMs: 900,
        provider: "anthropic",
        model: "claude-opus-4-6",
        status: 500,
        usage: { inputTokens: 200, outputTokens: 0, cachedInputTokens: 0 },
      }),
    ].join("\n");

    const parsedJsonl = parseOpenCodexUsageJsonl(jsonl, { range: "7d", nowMs: now, timeZone: "UTC" });
    expect(parsedJsonl.summary.providers).toHaveLength(2);
    const anthropicProv = parsedJsonl.summary.providers.find((p) => p.provider === "anthropic")!;
    const openaiProv = parsedJsonl.summary.providers.find((p) => p.provider === "openai")!;
    expect(anthropicProv.requests).toBe(2);
    expect(anthropicProv.failedRequests).toBe(1);
    expect(anthropicProv.modelCount).toBe(2);
    expect(anthropicProv.totalTokens).toBe(1300);
    expect(openaiProv.requests).toBe(1);
    expect(openaiProv.avgTtftMs).toBe(250);
    expect(Math.round((anthropicProv.sharePct ?? 0) + (openaiProv.sharePct ?? 0))).toBe(100);

    // Direct ocx 2.100.15 `providers[]` format
    const cliParsed = parseOpenCodexUsageReportJson(
      {
        range: "30d",
        generatedAt: now,
        summary: { requests: 10, inputTokens: 1000, outputTokens: 200, cachedInputTokens: 500, totalTokens: 1200, estimatedCostUsd: 1.5 },
        providers: [
          { provider: "openai", requests: 7, inputTokens: 700, outputTokens: 100, totalTokens: 800, cachedInputTokens: 400, cacheHitRate: 0.571, shareRatio: 0.667, throughputTokensPerSec: 25.5, estimatedCostUsd: 1.1 },
          { provider: "anthropic", requests: 3, inputTokens: 300, outputTokens: 100, totalTokens: 400, cachedInputTokens: 100, cacheHitRate: 0.333, shareRatio: 0.333, estimatedCostUsd: 0.4 },
        ],
        models: [
          { provider: "openai", model: "gpt-6.2-astra", requests: 7, inputTokens: 700, outputTokens: 100, cachedInputTokens: 400, totalTokens: 800 },
          { provider: "anthropic", model: "claude-sonnet-4-6", requests: 3, inputTokens: 300, outputTokens: 100, cachedInputTokens: 100, totalTokens: 400 },
        ],
      },
      "local-cli",
    )!;
    expect(cliParsed.source).toBe("local-cli");
    expect(cliParsed.providers.map((p) => p.provider)).toEqual(["openai", "anthropic"]);
    expect(cliParsed.providers[0]?.throughputTps).toBe(25.5);
    expect(cliParsed.providers[0]?.modelCount).toBe(1);

    // Legacy gateway payload without `providers[]` synthesizes providers from `models[]`
    const legacyGateway = parseOpenCodexUsageReportJson(
      {
        range: "7d",
        summary: { requests: 5, inputTokens: 500, outputTokens: 100, totalTokens: 600 },
        models: [
          { provider: "anthropic", model: "claude-sonnet-4-6", requests: 3, inputTokens: 300, outputTokens: 60, cachedInputTokens: 150, totalTokens: 360, estimatedCostUsd: 0.3 },
          { provider: "google", model: "gemini-2.5-pro", requests: 2, inputTokens: 200, outputTokens: 40, cachedInputTokens: 50, totalTokens: 240, estimatedCostUsd: 0.1 },
        ],
      },
      "gateway-api",
    )!;
    expect(legacyGateway.providers).toHaveLength(2);
    expect(legacyGateway.providers[0]?.provider).toBe("anthropic");
    expect(legacyGateway.providers[0]?.sharePct).toBe(60);
    expect(legacyGateway.providers[1]?.provider).toBe("google");

    expect(matchOpenCodexProviderKey("openai", "chatgpt")).toBe(true);
    expect(matchOpenCodexProviderKey("anthropic", "Claude")).toBe(true);
    expect(matchOpenCodexProviderKey("openai", "anthropic")).toBe(false);
  });

  it("extracts fallback weeklyResetAt from aggregation metadata in ocx provider quota JSON", () => {
    const resetMs = 1796894730000;
    const reports = parseOpenCodexProviderQuotasJson({
      reports: [
        {
          provider: "openai",
          label: "OpenAI (Codex login)",
          quota: { weeklyPercent: 35 },
          aggregation: {
            weekly: { usedPercent: 35, nextRecoveryAt: resetMs },
            currentAccount: { quota: { weeklyPercent: 35, weeklyResetAt: 1796894730 } },
          },
        },
      ],
    });
    expect(reports).toHaveLength(1);
    expect(reports[0]?.windows[0]?.resetsAt).toBe(new Date(1796894730 * 1000).toISOString());
  });

  it("probes local ocx usage CLI, enriches with JSONL latency/failures, and preserves chosen range in Service", async () => {
    const dir = await mkdtemp(join(tmpdir(), "paseo-ocx-usage-range-"));
    tempDirs.push(dir);
    const store = new StateStore(() => join(dir, "state.json"));
    const stubAdapter = (family: Family): FamilyAdapter => ({
      family,
      portable: true,
      usageSpacingMs: 60_000,
      available: async () => ({ ok: true, detail: null }),
      prepareHome: async () => undefined,
      env: async () => ({}),
      identity: async () => ({ signedIn: true, email: null, plan: null, organization: null, identity: null }),
      usage: async () => ({ fetchedAt: new Date().toISOString(), windows: [], error: null, cached: false, resets: null, extra: null }),
      redeemReset: async () => ({ outcome: "none" as const, message: "", left: null }),
      login: async () => { throw new Error("unused"); },
      logout: async () => undefined,
      detectLimit: () => null,
      detectSignOut: () => null,
    });

    const recordedRanges: string[] = [];
    const cliRunner: OpenCodexCliRunner = vi.fn(async (_cmd, args) => {
      if (args[0] === "usage") {
        const rangeIdx = args.indexOf("--range");
        const range = rangeIdx >= 0 ? args[rangeIdx + 1] : "7d";
        recordedRanges.push(String(range));
        return {
          code: 0,
          stdout: JSON.stringify({
            range,
            summary: { requests: 12, inputTokens: 2000, outputTokens: 500, cachedInputTokens: 1200, totalTokens: 2500, estimatedCostUsd: 0.42 },
            providers: [
              { provider: "openai", requests: 8, inputTokens: 1400, outputTokens: 300, cachedInputTokens: 900, totalTokens: 1700, estimatedCostUsd: 0.3, shareRatio: 0.68, throughputTokensPerSec: 28.4 },
              { provider: "anthropic", requests: 4, inputTokens: 600, outputTokens: 200, cachedInputTokens: 300, totalTokens: 800, estimatedCostUsd: 0.12, shareRatio: 0.32, throughputTokensPerSec: 19.2 },
            ],
            models: [],
          }),
          stderr: "",
          timedOut: false,
        };
      }
      if (args[0] === "status") {
        return { code: 0, stdout: JSON.stringify({ proxy: { running: true } }), stderr: "", timedOut: false };
      }
      if (args[0] === "provider" && args[1] === "list") {
        return { code: 0, stdout: JSON.stringify({ configured: [{ name: "openai", models: [] }, { name: "anthropic", models: [] }] }), stderr: "", timedOut: false };
      }
      return { code: 0, stdout: JSON.stringify({ reports: [], accounts: [], notes: [] }), stderr: "", timedOut: false };
    });

    const directCli = await fetchLocalOpenCodexCliUsage({ command: "ocx", range: "30d", runner: cliRunner });
    const jsonlMock = parseOpenCodexUsageJsonl(
      JSON.stringify({ timestamp: Date.now(), durationMs: 1500, firstOutputMs: 310, provider: "openai", model: "gpt-5.4", status: 500, usage: { inputTokens: 100, outputTokens: 10 } }),
      { range: "30d" },
    ).summary;
    const merged = mergeLocalOpenCodexTelemetry(directCli, jsonlMock)!;
    expect(merged.providers.find((p) => p.provider === "openai")?.failedRequests).toBe(1);
    expect(merged.providers.find((p) => p.provider === "openai")?.avgTtftMs).toBe(310);

    const service = new Service(
      { claude: stubAdapter("claude"), codex: stubAdapter("codex"), agy: stubAdapter("agy"), grok: stubAdapter("grok") },
      { store, cliRunner },
    );
    service.setPreferences(preferences.schema.parse({ operatingMode: "opencodex", opencodexConnection: "local" }));

    recordedRanges.length = 0;
    const refreshed = await service.refreshOpenCodexTelemetry("30d");
    expect(refreshed.summary?.range).toBe("30d");
    expect(refreshed.summary?.providers).toHaveLength(2);
    expect(recordedRanges).toEqual(["30d"]);

    const fakePaseo = {
      config: { get: async () => ({ config: { providers: {} } }) },
      agents: { list: async () => ({ entries: [] }) },
    } as never;
    await service.view(fakePaseo, true);
    // Refresh triggered from view preserves user's selected "30d" window rather than resetting to "7d".
    expect(recordedRanges).toEqual(["30d", "30d"]);
  });
});
