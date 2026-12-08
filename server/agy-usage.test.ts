import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseAgyUsageJson } from "../shared/agy";
import type { Family } from "../shared/model";
import { preferences } from "../shared/preferences";
import { MAIN_ACCOUNT_ID, StateStore } from "./state";
import type { FamilyAdapter } from "./adapters/adapter";
import { AGY_AUTO_REFRESH_MS, Service } from "./service";

const tempDirs: string[] = [];

afterEach(async () => {
  vi.useRealTimers();
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function stubAdapter(family: Family): FamilyAdapter {
  return {
    family,
    portable: true,
    usageSpacingMs: 60_000,
    available: async () => ({ ok: true, detail: null }),
    prepareHome: async () => undefined,
    env: async () => ({}),
    identity: async () => ({
      signedIn: true,
      email: null,
      plan: null,
      organization: null,
      identity: `${family}-official`,
    }),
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
  };
}

describe("Antigravity (agy) quota parsing and OpenCodex manual query", () => {
  it("parses live agy 1.5.26 two-group / four-bucket /usage JSON and ignores epoch-zero reset timestamps", () => {
    const rawWithNoise = `WARNING: banner line\n${JSON.stringify({
      conversation_id: "",
      status: "SUCCESS",
      command: {
        name: "usage",
        data: {
          groups: [
            {
              name: "Gemini Models",
              buckets: [
                {
                  id: "gemini-weekly",
                  name: "Weekly Limit Remaining",
                  window: "weekly",
                  remaining_fraction: 0.36687496304512024,
                  reset_time: "2026-12-13T01:41:24Z",
                },
                {
                  id: "gemini-5h",
                  name: "Five Hour Limit Remaining",
                  window: "5h",
                  remaining_fraction: 0.6996805667877197,
                  reset_time: "2026-12-08T10:50:35Z",
                },
              ],
            },
            {
              name: "Claude and GPT models",
              buckets: [
                {
                  id: "3p-weekly",
                  name: "Weekly Limit Remaining",
                  window: "weekly",
                  remaining_fraction: 0.39096105098724365,
                  reset_time: "2026-12-08T11:06:39Z",
                },
                {
                  id: "3p-5h",
                  name: "Five Hour Limit Remaining",
                  window: "5h",
                  remaining_fraction: 1,
                  reset_time: "1970-01-01T00:00:00Z",
                },
              ],
            },
          ],
        },
      },
    })}\nTrailing debug output`;

    const parsed = parseAgyUsageJson(rawWithNoise);
    expect(parsed.error).toBeNull();
    expect(parsed.windows).toHaveLength(4);
    expect(parsed.windows[0]).toEqual({
      id: "gemini-weekly",
      label: "Gemini · Weekly",
      usedPercent: 63.3,
      resetsAt: "2026-12-13T01:41:24.000Z",
    });
    expect(parsed.windows[1]).toEqual({
      id: "gemini-5h",
      label: "Gemini · 5-hour",
      usedPercent: 30,
      resetsAt: "2026-12-08T10:50:35.000Z",
    });
    expect(parsed.windows[2]?.label).toBe("Claude and GPT · Weekly");
    expect(parsed.windows[2]?.usedPercent).toBe(60.9);
    // 100% remaining => 0% used and epoch-zero reset_time is normalized to null.
    expect(parsed.windows[3]).toEqual({
      id: "3p-5h",
      label: "Claude and GPT · 5-hour",
      usedPercent: 0,
      resetsAt: null,
    });

    const apiKeyErr = parseAgyUsageJson(
      JSON.stringify({ status: "ERROR", error: "GEMINI_API_KEY is active" }),
    );
    expect(apiKeyErr.apiKeyMode).toBe(true);
    expect(apiKeyErr.windows).toEqual([]);

    const fallback = parseAgyUsageJson(
      JSON.stringify({
        windows: [{ id: "w1", label: "5-hour", usedPercent: 25, resetsAt: "2026-12-08T15:00:00Z" }],
      }),
    );
    expect(fallback.error).toBeNull();
    expect(fallback.windows[0]?.usedPercent).toBe(25);
  });

  it("allows explicit manual agy usage refresh in OpenCodex mode while never polling automatically", async () => {
    const dir = await mkdtemp(join(tmpdir(), "paseo-agy-ocx-"));
    tempDirs.push(dir);
    const store = new StateStore(() => join(dir, "state.json"));

    const agyUsageCalls: Array<{ manual?: boolean; renewLogin?: boolean }> = [];
    const agyAdapter: FamilyAdapter = {
      ...stubAdapter("agy"),
      usage: async (_home, options = {}) => {
        agyUsageCalls.push({ manual: options.manual, renewLogin: options.renewLogin });
        if (!options.manual) {
          return { fetchedAt: new Date().toISOString(), windows: [], error: "Manual only", cached: true, resets: null, extra: null };
        }
        return {
          fetchedAt: new Date().toISOString(),
          windows: [
            { id: "gemini-weekly", label: "Gemini · Weekly", usedPercent: 63.3, resetsAt: "2026-12-13T01:41:24.000Z" },
            { id: "3p-weekly", label: "Claude and GPT · Weekly", usedPercent: 60.9, resetsAt: "2026-12-08T11:06:39.000Z" },
          ],
          error: null,
          cached: false,
          resets: null,
          extra: null,
        };
      },
    };

    const service = new Service(
      { claude: stubAdapter("claude"), codex: stubAdapter("codex"), agy: agyAdapter, grok: stubAdapter("grok") },
      { store, cliRunner: vi.fn(async () => ({ code: 1, stdout: "", stderr: "", timedOut: false })) },
    );
    service.setPreferences(preferences.schema.parse({ operatingMode: "opencodex", opencodexConnection: "local" }));

    const fakePaseo = {
      config: { get: async () => ({ config: { providers: {} } }) },
      agents: { list: async () => ({ entries: [] }) },
    } as never;

    // 1. Generic view(refreshUsage=true) in OpenCodex mode MUST NOT poll agy automatically.
    await service.view(fakePaseo, true);
    expect(agyUsageCalls).toHaveLength(0);

    // 2. Explicit manual refreshUsageExplicit({ family: "agy" }) auto-ensures agy-main and queries agy quota.
    const res1 = await service.refreshUsageExplicit({ family: "agy" });
    expect(res1.refreshed).toBe(1);
    expect(agyUsageCalls).toEqual([{ manual: true, renewLogin: true }]);

    const afterView = await service.view(fakePaseo);
    const agyAcc = afterView.accounts.find((a) => a.id === MAIN_ACCOUNT_ID.agy);
    expect(agyAcc?.usage?.windows).toHaveLength(2);
    expect(agyAcc?.usage?.windows[0]?.usedPercent).toBe(63.3);

    // 3. Immediate second explicit call is skipped due to 60s cooldown.
    const res2 = await service.refreshUsageExplicit({ family: "agy" });
    expect(res2.refreshed).toBe(0);
    expect(res2.skipped[0]).toMatch(/cooldown/i);
  });

  it("supports opt-in 30-minute auto-refresh alongside manual refresh without blocking manual or spamming", async () => {
    vi.useFakeTimers();
    const base = Date.UTC(2026, 11, 8, 9, 0, 0);
    vi.setSystemTime(base);

    const dir = await mkdtemp(join(tmpdir(), "paseo-agy-auto-30m-"));
    tempDirs.push(dir);
    const store = new StateStore(() => join(dir, "state.json"));

    let usageCalls = 0;
    const agyAdapter: FamilyAdapter = {
      ...stubAdapter("agy"),
      usage: async (_home, options = {}) => {
        if (!options.manual) {
          return { fetchedAt: new Date().toISOString(), windows: [], error: "Manual only", cached: true, resets: null, extra: null };
        }
        usageCalls += 1;
        return {
          fetchedAt: new Date().toISOString(),
          windows: [{ id: "gemini-5h", label: "Gemini · 5-hour", usedPercent: 18, resetsAt: null }],
          error: null,
          cached: false,
          resets: null,
          extra: null,
        };
      },
    };

    const service = new Service(
      { claude: stubAdapter("claude"), codex: stubAdapter("codex"), agy: agyAdapter, grok: stubAdapter("grok") },
      { store, cliRunner: vi.fn(async () => ({ code: 1, stdout: "", stderr: "", timedOut: false })) },
    );

    // 1. Default opt-out: agyAutoRefresh === false never triggers automatic queries.
    service.setPreferences(preferences.schema.parse({ operatingMode: "opencodex", opencodexConnection: "local", agyAutoRefresh: false }));
    expect(await service.maybeAutoRefreshAgy(base)).toBe(false);
    expect(usageCalls).toBe(0);

    // 2. Enable agyAutoRefresh: runs immediately on first due window.
    service.setPreferences(preferences.schema.parse({ operatingMode: "opencodex", opencodexConnection: "local", agyAutoRefresh: true }));
    await vi.waitFor(() => expect(usageCalls).toBe(1));

    // 3. 10 minutes later: throttled below 30-minute window.
    vi.setSystemTime(base + 10 * 60_000);
    expect(await service.maybeAutoRefreshAgy()).toBe(false);
    expect(usageCalls).toBe(1);

    // 4. At 30 minutes: triggers second automatic refresh.
    vi.setSystemTime(base + AGY_AUTO_REFRESH_MS);
    expect(await service.maybeAutoRefreshAgy()).toBe(true);
    expect(usageCalls).toBe(2);

    // 5. Manual refresh 2 minutes later (outside 60s cooldown) succeeds and resets the 30m clock.
    vi.setSystemTime(base + AGY_AUTO_REFRESH_MS + 2 * 60_000);
    const manualRes = await service.refreshUsageExplicit({ family: "agy" });
    expect(manualRes.refreshed).toBe(1);
    expect(usageCalls).toBe(3);

    // 6. Auto-refresh 20 minutes after that manual refresh skips cleanly (only 20m < 30m elapsed).
    vi.setSystemTime(base + AGY_AUTO_REFRESH_MS + 22 * 60_000);
    expect(await service.maybeAutoRefreshAgy()).toBe(false);
    expect(usageCalls).toBe(3);
  });
});
