import { describe, expect, it } from "vitest";
import { FAMILY_POLICY } from "../shared/policy";
import { AgyAdapter, parseAgyUsageJson } from "./adapters/agy";
import { extractGrokTokenFromAuth, parseGrokBilling } from "./adapters/grok";
import { FailoverGuard } from "./failover";
import { chooseAccount } from "./routing";
import { emptyState, newAccount } from "./state";

describe("Policy guardrails (agy & grok vs claude & codex)", () => {
  it("enforces vendor policy flags strictly", () => {
    expect(FAMILY_POLICY.claude.supportsMultiAccount).toBe(true);
    expect(FAMILY_POLICY.claude.supportsSameFamilyFailover).toBe(true);

    expect(FAMILY_POLICY.codex.supportsMultiAccount).toBe(true);
    expect(FAMILY_POLICY.codex.supportsSameFamilyFailover).toBe(true);

    expect(FAMILY_POLICY.agy.supportsMultiAccount).toBe(false);
    expect(FAMILY_POLICY.agy.supportsSameFamilyFailover).toBe(false);
    expect(FAMILY_POLICY.agy.refreshPolicy).toBe("manual");

    expect(FAMILY_POLICY.grok.supportsMultiAccount).toBe(true);
    expect(FAMILY_POLICY.grok.supportsBalancing).toBe(false);
    expect(FAMILY_POLICY.grok.supportsSameFamilyFailover).toBe(false);
    expect(FAMILY_POLICY.grok.supportsFolderPinning).toBe(true);
  });

  it("never auto-rotates Grok accounts on limit, while honoring explicit folder separation", () => {
    const state = emptyState();
    const now = Date.UTC(2026, 11, 1, 10, 0, 0);
    const personal = newAccount({ id: "grok-main", family: "grok", kind: "main", home: null, label: "Personal Grok" });
    personal.limitedUntil = new Date(now + 3_600_000).toISOString();
    const work = newAccount({ id: "grok-work", family: "grok", kind: "managed", home: "/tmp/grok-work", label: "Client Grok" });
    state.accounts.push(personal, work);
    state.folders.push({ path: "/work/client-a", accountId: work.id });

    // Outside client folder: personal is limited, but Grok MUST NOT auto-failover to work!
    const decisionOutside = chooseAccount(state, {
      agentId: "ag-1",
      family: "grok",
      cwd: "/personal/hobby",
      reason: "create",
      now,
      autoSwitch: true,
      balanceNewAgents: true,
      portable: true,
      usageOf: () => undefined,
    });
    expect(decisionOutside?.account.id).toBe("grok-main");
    expect(decisionOutside?.skipped).toBeNull();

    // Inside client folder: explicit folder context isolation routes cleanly to work profile.
    const decisionWork = chooseAccount(state, {
      agentId: "ag-2",
      family: "grok",
      cwd: "/work/client-a/subpkg",
      reason: "create",
      now,
      autoSwitch: true,
      balanceNewAgents: true,
      portable: true,
      usageOf: () => undefined,
    });
    expect(decisionWork?.account.id).toBe("grok-work");
  });

  it("automatically routes Claude around a limited account onto the roomiest backup", () => {
    const state = emptyState();
    const now = Date.UTC(2026, 11, 1, 10, 0, 0);
    const primary = newAccount({ id: "claude-main", family: "claude", kind: "main", home: null, label: "Primary" });
    primary.limitedUntil = new Date(now + 3_600_000).toISOString();
    const backup = newAccount({ id: "claude-2", family: "claude", kind: "managed", home: "/tmp/c2", label: "Backup" });
    state.accounts.push(primary, backup);

    const decision = chooseAccount(state, {
      agentId: "ag-claude",
      family: "claude",
      cwd: "/work/app",
      reason: "create",
      now,
      autoSwitch: true,
      balanceNewAgents: false,
      portable: true,
      usageOf: () => undefined,
    });
    expect(decision?.account.id).toBe("claude-2");
    expect(decision?.skipped?.account.id).toBe("claude-main");
    expect(decision?.skipped?.why).toBe("limited");
  });

  it("blocks AgyAdapter background polling and multi-account login by policy", async () => {
    const agy = new AgyAdapter();
    const bgRead = await agy.usage(null, { manual: false });
    expect(bgRead.cached).toBe(true);
    expect(bgRead.windows).toHaveLength(0);
    await expect(agy.prepareHome("/tmp/agy-2")).rejects.toThrow(/single official CLI login/i);
    await expect(agy.login("/tmp/agy-2", "browser")).rejects.toThrow(/does not allow multi-account/i);
  });
});

describe("Provider parsers (agy & grok)", () => {
  it("parses agy -p /usage --output-format json output accurately", () => {
    const raw = JSON.stringify({
      status: "SUCCESS",
      command: {
        name: "usage",
        data: {
          groups: [
            {
              name: "Gemini Models",
              buckets: [
                { id: "g-5h", name: "5h Limit Remaining", window: "5h", remaining_fraction: 0.72, reset_time: "2026-12-01T15:00:00Z" },
                { id: "g-wk", name: "Weekly Limit Remaining", window: "weekly", remaining_fraction: 1, reset_time: "1970-01-01T00:00:00Z" },
                { id: "g-dis", name: "Disabled", window: "weekly", remaining_fraction: 0.5, disabled: true },
              ],
            },
          ],
        },
      },
    });
    const parsed = parseAgyUsageJson(raw);
    expect(parsed.error).toBeNull();
    expect(parsed.windows).toHaveLength(2);
    expect(parsed.windows[0]).toEqual({
      id: "g-5h",
      label: "5-hour",
      usedPercent: 28,
      resetsAt: "2026-12-01T15:00:00.000Z",
    });
    expect(parsed.windows[1]!.resetsAt).toBeNull(); // epoch 0 treated as unused window
  });

  it("extracts Grok tokens and parses billing credits", () => {
    expect(extractGrokTokenFromAuth({ access_token: "tok-flat" })).toBe("tok-flat");
    expect(extractGrokTokenFromAuth({ "https://auth.x.ai::user": { key: "tok-nested" } })).toBe("tok-nested");

    const billing = parseGrokBilling({
      config: {
        creditUsagePercent: 64.5,
        currentPeriod: { type: "USAGE_PERIOD_TYPE_WEEKLY", end: "2026-12-07T00:00:00Z" },
      },
    });
    expect(billing.error).toBeNull();
    expect(billing.windows).toEqual([
      {
        id: "weekly",
        label: "Weekly",
        usedPercent: 64.5,
        resetsAt: "2026-12-07T00:00:00.000Z",
      },
    ]);
  });
});

describe("FailoverGuard", () => {
  it("prevents switch loops within the rolling window and blocks bouncing back to a recently left account", () => {
    const guard = new FailoverGuard(3, 60 * 60_000);
    const t0 = 1_000_000;

    expect(guard.claim("a1")).toBe(true);
    expect(guard.claim("a1")).toBe(false); // concurrent claim blocked
    guard.release("a1");

    expect(guard.allows("a1", "acc-2", "turn-1", t0)).toBe(true);
    guard.note("a1", "acc-1", "turn-1", t0);

    // Same turn cannot trigger a second automatic switch
    expect(guard.allows("a1", "acc-3", "turn-1", t0 + 1_000)).toBe(false);
    // Cannot bounce back to acc-1 within the rolling hour
    expect(guard.allows("a1", "acc-1", "turn-2", t0 + 60_000)).toBe(false);
    // Moving forward to acc-3 on a new turn is allowed
    expect(guard.allows("a1", "acc-3", "turn-2", t0 + 60_000)).toBe(true);
  });
});
