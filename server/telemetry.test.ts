import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PluginHandlerContext, PluginHookAgent } from "@getpaseo/plugin/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Family } from "../shared/model";
import { preferences } from "../shared/preferences";
import {
  buildTelemetryLogsResponse,
  computeTelemetrySummary,
  formatPrometheusMetrics,
  normalizeOtelEndpoint,
  parseOtelHeaders,
  resolveBoundOtelHeaders,
  toOtlpTracesPayload,
} from "../shared/telemetry";
import type { TurnRecord } from "../shared/time-model";
import type { FamilyAdapter } from "./adapters/adapter";
import { OtelExporter, OtelRedirectError } from "./otel-exporter";
import { ProjectResolver } from "./project-resolver";
import { Service } from "./service";
import { StateStore } from "./state";
import { TimeTracker } from "./time-tracker";

type PaseoApi = PluginHandlerContext["paseo"];

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "paseo-otel-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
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
  };
}

function makeTurn(overrides: Partial<TurnRecord> = {}): TurnRecord {
  return {
    id: "turn-1",
    projectId: "proj-api",
    projectName: "billing-api",
    projectRoot: "/Users/dev/secret/billing-api",
    workspaceId: "ws-1",
    agentId: "agent-1",
    provider: "claude",
    family: "claude",
    model: "claude-sonnet-4-6",
    accountId: "claude-main",
    accountLabel: "Work",
    deviceLabel: "MacBook Pro",
    startedAtMs: 1_700_000_000_000,
    endedAtMs: 1_700_000_010_000,
    durationMs: 10_000,
    outcome: "completed",
    background: false,
    inputTokens: 1_000,
    outputTokens: 500,
    cacheReadTokens: 9_000,
    cacheWriteTokens: 0,
    reasoningTokens: 0,
    totalTokens: 10_500,
    estimatedCostUsd: 0.015,
    cacheSavingsUsd: 0.025,
    ...overrides,
  };
}

describe("LiteLLM-style telemetry helpers, OTLP exporter, Prometheus, and Turn Logs", () => {
  it("normalizes OTLP endpoints, parses auth headers safely, and binds headers by origin", () => {
    expect(normalizeOtelEndpoint("http://127.0.0.1:4318")).toEqual({
      endpoint: "http://127.0.0.1:4318/v1/traces",
      origin: "http://127.0.0.1:4318",
      isLocalOrPrivate: true,
    });
    expect(normalizeOtelEndpoint("https://otlp.grafana.net/otlp/v1/traces/").endpoint).toBe(
      "https://otlp.grafana.net/otlp/v1/traces",
    );
    expect(() => normalizeOtelEndpoint("http://collector.public.example/v1/traces")).toThrow(/https:\/\//i);
    expect(() => normalizeOtelEndpoint("https://collector.example.com/v1/traces?token=1")).toThrow(/query/i);

    expect(
      parseOtelHeaders("Authorization=Bearer abc==, X-Org=acme\nHost: evil.com\nContent-Type: text/plain\nX-Trace: v2"),
    ).toEqual({
      Authorization: "Bearer abc==",
      "X-Org": "acme",
      "X-Trace": "v2",
    });
    expect(() => parseOtelHeaders("Bad Header=1")).toThrow(/header name/i);

    expect(
      resolveBoundOtelHeaders({
        targetEndpoint: "https://ingest.signoz.io/v1/traces",
        headers: "signoz-access-token=secret",
        headersOrigin: "https://ingest.signoz.io",
      }),
    ).toBe("signoz-access-token=secret");
    expect(
      resolveBoundOtelHeaders({
        targetEndpoint: "https://evil.example.com/v1/traces",
        headers: "signoz-access-token=secret",
        headersOrigin: "https://ingest.signoz.io",
      }),
    ).toBe("");
  });

  it("computes latency percentiles, error rate, cache hit rate, throughput, and paginates filtered logs", () => {
    const turns: TurnRecord[] = [
      makeTurn({ id: "t-1", durationMs: 2_000, startedAtMs: 1_000, endedAtMs: 3_000, outputTokens: 200 }),
      makeTurn({ id: "t-2", durationMs: 4_000, startedAtMs: 4_000, endedAtMs: 8_000, outputTokens: 400 }),
      makeTurn({
        id: "t-3",
        durationMs: 8_000,
        startedAtMs: 10_000,
        endedAtMs: 18_000,
        outcome: "failed",
        errorMessage: "HTTP 429 rate_limit_exceeded",
        model: "gpt-5.4",
        family: "codex",
        provider: "codex",
        inputTokens: 1_000,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 0,
        totalTokens: 1_000,
      }),
      makeTurn({ id: "t-4", durationMs: 20_000, startedAtMs: 20_000, endedAtMs: 40_000, outputTokens: 1_000 }),
    ];

    const summary = computeTelemetrySummary(turns);
    expect(summary.totalCount).toBe(4);
    expect(summary.completedCount).toBe(3);
    expect(summary.failedCount).toBe(1);
    expect(summary.errorRatePct).toBe(25);
    expect(summary.p50DurationMs).toBe(4_000);
    expect(summary.p95DurationMs).toBe(20_000);
    expect(summary.p99DurationMs).toBe(20_000);
    expect(summary.maxDurationMs).toBe(20_000);
    // cacheRead = 27_000, input = 4_000 => 27000 / 31000 = 87.1%
    expect(summary.cacheHitRatePct).toBe(87.1);
    // throughput output = 1600 tok over 26s (2+4+20s, excluding 0-output failed turn) => 61.5 tok/s
    expect(summary.avgTokensPerSec).toBe(61.5);

    const page1 = buildTelemetryLogsResponse(turns, {
      query: { limit: 2, offset: 0 },
      groupNameOf: () => "Core Platform",
    });
    expect(page1.totalMatched).toBe(4);
    expect(page1.hasMore).toBe(true);
    expect(page1.entries.map((e) => e.id)).toEqual(["t-4", "t-3"]);
    expect(page1.entries[0]!.groupName).toBe("Core Platform");
    expect(page1.availableModels).toEqual(["claude-sonnet-4-6", "gpt-5.4"]);

    const failedOnly = buildTelemetryLogsResponse(turns, {
      query: { outcome: "failed", search: "429", limit: 10, offset: 0 },
    });
    expect(failedOnly.totalMatched).toBe(1);
    expect(failedOnly.entries[0]!.errorMessage).toContain("rate_limit_exceeded");
  });

  it("serializes OTLP GenAI spans without leaking local paths and formats Prometheus metrics", () => {
    const failedTurn = makeTurn({
      id: "t-err",
      projectRoot: "/Users/alice/private-repo",
      outcome: "failed",
      errorMessage: "upstream gateway timeout",
    });
    const otlp = toOtlpTracesPayload([failedTurn], {
      serviceName: "pulse-team",
      serviceVersion: "0.3.0",
      hostName: "mac-studio",
      hostPlatform: "darwin",
      projectGroupNameOf: () => "Fintech",
    });
    const serialized = JSON.stringify(otlp);
    expect(serialized).not.toContain("/Users/alice/private-repo");
    const span = otlp.resourceSpans[0]!.scopeSpans[0]!.spans[0]!;
    expect(span.traceId).toMatch(/^[0-9a-f]{32}$/);
    expect(span.spanId).toMatch(/^[0-9a-f]{16}$/);
    expect(span.startTimeUnixNano).toBe("1700000000000000000");
    expect(span.endTimeUnixNano).toBe("1700000010000000000");
    expect(span.status).toEqual({ code: 2, message: "upstream gateway timeout" });
    expect(span.attributes).toContainEqual({ key: "gen_ai.system", value: { stringValue: "anthropic" } });
    expect(span.attributes).toContainEqual({ key: "gen_ai.usage.input_tokens", value: { intValue: "1000" } });
    expect(span.attributes).toContainEqual({ key: "pulse.project.group", value: { stringValue: "Fintech" } });

    const prom = formatPrometheusMetrics({
      records: [failedTurn],
      hostName: 'dev-"01"',
      version: "0.3.0",
      inFlightCount: 2,
      openCodex: {
        source: "gateway-api",
        range: "7d",
        updatedAt: "2026-12-11T00:00:00Z",
        requests: 3,
        failedRequests: 0,
        totalTokens: 5000,
        inputTokens: 1000,
        outputTokens: 500,
        cachedInputTokens: 3500,
        reasoningOutputTokens: 0,
        estimatedCostUsd: 0.02,
        cacheHitRatePct: 77.8,
        avgTtftMs: 420,
        avgDurationMs: 1950,
        providers: [],
        models: [],
      },
    });
    expect(prom).toContain('pulse_build_info{version="0.3.0",host="dev-\\"01\\""} 1');
    expect(prom).toContain("pulse_in_flight_turns 2");
    expect(prom).toContain('pulse_turns_total{family="claude",model="claude-sonnet-4-6",outcome="failed",project="billing-api"} 1');
    expect(prom).toContain('pulse_turn_duration_seconds_bucket{family="claude",model="claude-sonnet-4-6",project="billing-api",le="15"} 1');
    expect(prom).toContain('pulse_tokens_total{family="claude",model="claude-sonnet-4-6",type="cache_read"} 9000');
    expect(prom).toContain("pulse_opencodex_ttft_avg_ms 420");
    expect(prom).toContain("pulse_opencodex_cache_hit_ratio 0.778");
  });

  it("exports turns to OTLP, rejects redirects, and integrates end-to-end with Service hooks and RPCs", async () => {
    const requests: Array<{ url: string; headers: Record<string, string>; body: unknown }> = [];
    const fetchMock: typeof fetch = vi.fn(async (input, init) => {
      const url = String(input);
      if (url.includes("redirect")) {
        return new Response("", { status: 302, headers: { Location: "https://evil.example" } });
      }
      requests.push({
        url,
        headers: (init?.headers ?? {}) as Record<string, string>,
        body: init?.body ? JSON.parse(String(init.body)) : null,
      });
      return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
    });

    const exporter = new OtelExporter({ fetchImpl: fetchMock, appVersion: "0.3.0" });
    await expect(
      exporter.exportTurns([makeTurn()], {
        endpoint: "https://redirect.example.com/v1/traces",
        headers: "Authorization=Bearer top-secret",
        serviceName: "pulse-test",
      }),
    ).rejects.toBeInstanceOf(OtelRedirectError);
    expect(exporter.currentStatus({ enabled: true, endpoint: "https://redirect.example.com", serviceName: "pulse-test" }).failedCount).toBe(1);

    const testRes = await exporter.testConnection({
      endpoint: "http://127.0.0.1:4318",
      headers: "X-Key=abc",
      serviceName: "pulse-test",
    });
    expect(testRes.ok).toBe(true);
    expect(testRes.endpoint).toBe("http://127.0.0.1:4318/v1/traces");

    const dir = await makeTempDir();
    const store = new StateStore(() => join(dir, "state.json"));
    const tracker = new TimeTracker({
      resolver: new ProjectResolver(),
      ledgerDir: () => join(dir, "ledger"),
      inflightPath: () => join(dir, "inflight.json"),
    });
    const service = new Service(
      { claude: stubAdapter("claude"), codex: stubAdapter("codex"), agy: stubAdapter("agy"), grok: stubAdapter("grok") },
      { store, timeTracker: tracker, otelExporter: exporter },
    );

    service.setPreferences(
      preferences.schema.parse({
        otelEnabled: true,
        otelEndpoint: "http://127.0.0.1:4318",
        otelHeaders: "Authorization=Bearer secret-token",
        otelHeadersOrigin: "http://127.0.0.1:4318",
        otelServiceName: "pulse-team-mac",
      }),
    );

    const fakePaseo = {
      config: { get: async () => ({ config: { providers: {} } }) },
      workspaces: { list: async () => ({ entries: [] }) },
      projects: { list: async () => ({ entries: [] }) },
      agents: {
        list: async () => ({ entries: [] }),
        ref: () => ({
          refresh: async () => ({ agent: { model: "claude-sonnet-4-6" } }),
          timeline: { refetch: async () => ({ entries: [] }) },
        }),
      },
    } as unknown as PaseoApi;

    await service.upsertProjectGroup({ name: "Payments", projectPaths: ["/work/payments-api"] });
    await service.setWorkspaceCollection({
      path: "/work/private-repo",
      workspaceId: "ws-off",
      collectUsage: false,
      label: "Private",
    });

    const hookCtx = { paseo: fakePaseo, signal: new AbortController().signal };

    // 1. Disabled workspace turn: must NOT be recorded or exported to OTLP
    const disabledAgent: PluginHookAgent = {
      id: "agent-off",
      workspaceId: "ws-off",
      parentAgentId: null,
      provider: "claude",
      cwd: "/work/private-repo",
      title: "Hidden",
      background: false,
      metadata: {},
    };
    await service.onTurnStarted(disabledAgent, "t-off", hookCtx);
    await service.onTurnEnded(disabledAgent, "t-off", { kind: "completed" }, hookCtx);

    // 2. Enabled workspace failed turn: records errorMessage and detached-exports to OTLP
    const enabledAgent: PluginHookAgent = {
      id: "agent-on",
      workspaceId: "ws-on",
      parentAgentId: null,
      provider: "claude",
      cwd: "/work/payments-api",
      title: "Fix bug",
      background: false,
      metadata: {},
    };
    await service.onTurnStarted(enabledAgent, "t-on", hookCtx);
    await service.onTurnEnded(
      enabledAgent,
      "t-on",
      { kind: "failed", error: { message: "Tool execution timed out", code: "TIMEOUT" } },
      hookCtx,
    );

    await vi.waitFor(() => {
      const tracePosts = requests.filter((r) => {
        const body = r.body as { resourceSpans?: Array<{ scopeSpans?: Array<{ spans?: unknown[] }> }> };
        return (body?.resourceSpans?.[0]?.scopeSpans?.[0]?.spans?.length ?? 0) > 0;
      });
      expect(tracePosts).toHaveLength(1);
    });

    const exportedCall = requests[requests.length - 1]!;
    expect(exportedCall.headers.Authorization).toBe("Bearer secret-token");
    const body = exportedCall.body as {
      resourceSpans: Array<{ scopeSpans: Array<{ spans: Array<{ status: { code: number; message?: string } }> }> }>;
    };
    const span = body.resourceSpans[0]!.scopeSpans[0]!.spans[0]!;
    expect(span.status.code).toBe(2);
    expect(span.status.message).toBe("[TIMEOUT] Tool execution timed out");

    const logs = await service.telemetryLogs({ preset: "all", limit: 20, offset: 0 });
    expect(logs.totalMatched).toBe(1);
    expect(logs.entries[0]!.groupName).toBe("Payments");
    expect(logs.entries[0]!.errorMessage).toBe("[TIMEOUT] Tool execution timed out");
  });
});
