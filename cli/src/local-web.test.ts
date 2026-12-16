import { execFile } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseCliArgs } from "./cli";
import {
  DEFAULT_LOCAL_PORT,
  injectLocalBootstrap,
  isAllowedLocalHost,
  isAllowedLocalOrigin,
  sanitizeProjectRoot,
  startLocalDashboardServer,
  type LocalDashboardServerHandle,
} from "./local-server";
import { LocalTelemetryScanner } from "./scanner";

const tempDirs: string[] = [];
const handles: LocalDashboardServerHandle[] = [];

afterEach(async () => {
  while (handles.length > 0) {
    await handles.pop()!.close().catch(() => undefined);
  }
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function execGit(cwd: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile("git", args, { cwd, timeout: 5_000 }, (err, _stdout, stderr) => {
      if (err) reject(new Error(`git ${args.join(" ")} failed: ${stderr || err.message}`));
      else resolve();
    });
  });
}

describe("Pulse AI local web server & CLI scanner", () => {
  it("validates pure helpers and CLI argument parsing", () => {
    expect(isAllowedLocalHost("127.0.0.1:4290", 4290)).toBe(true);
    expect(isAllowedLocalHost("localhost:4290", 4290)).toBe(true);
    expect(isAllowedLocalHost("[::1]:4290", 4290)).toBe(true);
    expect(isAllowedLocalHost("evil.com:4290", 4290)).toBe(false);
    expect(isAllowedLocalHost("127.0.0.1:9999", 4290)).toBe(false);

    expect(isAllowedLocalOrigin(undefined, 4290)).toBe(true);
    expect(isAllowedLocalOrigin("http://127.0.0.1:4290", 4290)).toBe(true);
    expect(isAllowedLocalOrigin("https://evil.example", 4290)).toBe(false);

    expect(sanitizeProjectRoot(`${homedir()}/Desktop/app`)).toBe("~/Desktop/app");
    expect(sanitizeProjectRoot("/opt/work/app", "/Users/alice")).toBe("/opt/work/app");

    const htmlOut = injectLocalBootstrap("<html><head><title>x</title></head><body></body></html>", "cli");
    expect(htmlOut).toContain('<meta name="pulse-local-api" content="cli" />');
    expect(injectLocalBootstrap("<head></head>", "vscode")).toContain('content="vscode"');

    const parsed = parseCliArgs([
      "--port",
      "4200",
      "--no-open",
      "--lookback",
      "14",
      "--opencodex-url",
      "http://127.0.0.1:10100",
      "--no-gateway",
    ]);
    expect(parsed.port).toBe(4200);
    expect(parsed.allowFallbackPort).toBe(false);
    expect(parsed.openBrowser).toBe(false);
    expect(parsed.lookbackDays).toBe(14);
    expect(parsed.opencodexUrl).toBe("http://127.0.0.1:10100");
    expect(parsed.disableGateway).toBe(true);
  });

  it("uses a WHATWG/browser-safe default port that never triggers Fetch bad port", async () => {
    const probe = await fetch(`http://127.0.0.1:${DEFAULT_LOCAL_PORT}/api/health`, {
      signal: AbortSignal.timeout(500),
    }).catch((err: unknown) => err);
    const causeMsg =
      probe && typeof probe === "object" && "cause" in probe && probe.cause instanceof Error
        ? probe.cause.message
        : "";
    expect(causeMsg).not.toContain("bad port");
  });

  it("enforces host/origin/method hardening, blocks traversal, and falls back when port is busy", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pulse-local-web-"));
    tempDirs.push(dir);
    await writeFile(join(dir, "index.html"), "<html><head></head><body>ok</body></html>", "utf8");
    await writeFile(join(dir, "app.js"), "export const ok = true;", "utf8");
    await writeFile(join(dir, "engine.js"), "export const v = 1;", "utf8");

    const srv = await startLocalDashboardServer({
      origin: "cli",
      version: "0.1.0",
      webDir: dir,
      port: 0,
      getSnapshot: async () => ({
        mode: "local-server",
        origin: "cli",
        version: "0.1.0",
        generatedAt: new Date().toISOString(),
        sources: {
          claudeFiles: 0,
          codexFiles: 0,
          ledgerFiles: 0,
          editorFiles: 0,
          opencodexEntries: 0,
          opencodexGatewayUrl: null,
          opencodexGatewayConnected: false,
          paseoHomesDetected: 0,
          vscodeLedgerDetected: false,
        },
        records: [],
        editorRecords: [],
        openCodex: {
          summary: null,
          summariesByRange: { today: null, "7d": null, "30d": null, all: null },
          models: [],
          gatewayUrl: null,
          gatewayConnected: false,
          gatewayError: null,
        },
      }),
    });
    handles.push(srv);

    const htmlRes = await fetch(srv.url);
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.headers.get("access-control-allow-origin")).toBeNull();
    expect(htmlRes.headers.get("x-frame-options")).toBe("DENY");
    expect(await htmlRes.text()).toContain('<meta name="pulse-local-api" content="cli" />');

    const healthRes = await fetch(`${srv.url}/api/health`);
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as { ok: boolean; origin: string; port: number };
    expect(health.ok).toBe(true);
    expect(health.origin).toBe("cli");
    expect(health.port).toBe(srv.port);

    // Cross-origin header rejected
    const corsAttack = await fetch(`${srv.url}/api/snapshot`, {
      headers: { Origin: "https://evil.example" },
    });
    expect(corsAttack.status).toBe(403);

    // Sec-Fetch-Site cross-site rejected
    const secFetchAttack = await fetch(`${srv.url}/api/snapshot`, {
      headers: { "Sec-Fetch-Site": "cross-site" },
    });
    expect(secFetchAttack.status).toBe(403);

    // POST rejected
    const postRes = await fetch(`${srv.url}/api/snapshot`, { method: "POST" });
    expect(postRes.status).toBe(405);
    expect(postRes.headers.get("allow")).toContain("GET");

    // Traversal rejected
    const travRes = await fetch(`${srv.url}/../../etc/passwd`);
    expect(travRes.status).toBe(404);

    // Raw socket Host header spoofing rejected (DNS rebinding guard)
    const net = await import("node:net");
    const spoofStatus = await new Promise<string>((resolve) => {
      const sock = net.createConnection({ host: "127.0.0.1", port: srv.port }, () => {
        sock.write(`GET /api/health HTTP/1.1\r\nHost: evil.com:${srv.port}\r\nConnection: close\r\n\r\n`);
      });
      let chunks = "";
      sock.on("data", (d) => {
        chunks += d.toString("utf8");
      });
      sock.on("end", () => resolve(chunks.split("\r\n")[0] ?? ""));
    });
    expect(spoofStatus).toContain("403");

    // Busy port falls back cleanly when allowFallbackPort is true
    const srv2 = await startLocalDashboardServer({
      origin: "vscode",
      version: "0.1.0",
      webDir: dir,
      port: srv.port,
      allowFallbackPort: true,
      getSnapshot: async () => {
        throw new Error("unused");
      },
    });
    handles.push(srv2);
    expect(srv2.port).not.toBe(srv.port);
    const health2 = (await (await fetch(`${srv2.url}/api/health`)).json()) as { origin: string };
    expect(health2.origin).toBe("vscode");
  });

  it("auto-scans Claude, Codex, Pulse ledger, and OpenCodex fixtures while unifying worktrees and stripping secrets", async () => {
    const root = await mkdtemp(join(tmpdir(), "pulse-scanner-e2e-"));
    tempDirs.push(root);

    const webDir = join(root, "web");
    const repoMain = join(root, "repo-main");
    const repoWt = join(root, "repo-wt");
    const claudeDir = join(root, "claude-projects");
    const codexDir = join(root, "codex-sessions");
    const ledgerDir = join(root, "ledger");
    const ocxUsage = join(root, "usage.jsonl");

    await Promise.all([
      mkdir(webDir, { recursive: true }),
      mkdir(repoMain, { recursive: true }),
      mkdir(join(claudeDir, "proj-a"), { recursive: true }),
      mkdir(join(codexDir, "2026", "12"), { recursive: true }),
      mkdir(ledgerDir, { recursive: true }),
    ]);

    await writeFile(join(webDir, "index.html"), "<html><head></head><body>ok</body></html>", "utf8");
    await execGit(repoMain, ["init"]);
    await execGit(repoMain, ["-c", "user.name=Pulse", "-c", "user.email=pulse@example.com", "commit", "--allow-empty", "-m", "init"]);
    await execGit(repoMain, ["worktree", "add", "--detach", repoWt]);

    const now = Date.now();
    const iso = (ms: number) => new Date(ms).toISOString();

    await writeFile(
      join(claudeDir, "proj-a", "session-1.jsonl"),
      [
        JSON.stringify({
          type: "user",
          timestamp: iso(now - 300_000),
          cwd: repoWt,
          sessionId: "s-claude-1",
          message: { role: "user", content: "TOP_SECRET_PROMPT_DO_NOT_LEAK sk-fake-secret-123" },
        }),
        JSON.stringify({
          type: "assistant",
          timestamp: iso(now - 240_000),
          cwd: repoWt,
          sessionId: "s-claude-1",
          message: { role: "assistant", model: "claude-sonnet-4-5" },
        }),
      ].join("\n"),
      "utf8",
    );

    await writeFile(
      join(codexDir, "2026", "12", "rollout-1.jsonl"),
      [
        JSON.stringify({ type: "session_meta", timestamp: iso(now - 180_000), payload: { id: "s-codex-1", cwd: repoMain } }),
        JSON.stringify({ type: "turn_context", timestamp: iso(now - 179_000), payload: { cwd: repoMain, model: "gpt-5.4" } }),
        JSON.stringify({ type: "event_msg", timestamp: iso(now - 170_000), payload: { type: "task_started" } }),
        JSON.stringify({ type: "event_msg", timestamp: iso(now - 140_000), payload: { type: "task_complete" } }),
      ].join("\n"),
      "utf8",
    );

    await writeFile(
      join(ledgerDir, "2026-12.jsonl"),
      JSON.stringify({
        id: "ledger-agy-1",
        projectId: "proj-ledger",
        projectName: "ledger-app",
        projectRoot: `${homedir()}/work/ledger-app`,
        workspaceId: null,
        agentId: "agy:1",
        provider: "agy",
        family: "agy",
        model: "gemini-3-pro",
        accountId: "agy-main",
        accountLabel: "Antigravity",
        startedAtMs: now - 90_000,
        endedAtMs: now - 60_000,
        durationMs: 30_000,
        outcome: "completed",
        background: false,
      }),
      "utf8",
    );

    // One overlaps Codex turn (-170s..140s), one is distinct Grok turn (-40s..32s)
    await writeFile(
      ocxUsage,
      [
        JSON.stringify({
          requestId: "ocx-overlap",
          client: "codex_cli",
          timestamp: now - 169_000,
          provider: "openai",
          servedModel: "gpt-5.4",
          status: 200,
          durationMs: 28_000,
          firstOutputMs: 1_100,
          totalTokens: 5_000,
          usage: { inputTokens: 4_000, outputTokens: 1_000, cachedInputTokens: 3_000 },
        }),
        JSON.stringify({
          requestId: "ocx-distinct",
          client: "opencode",
          timestamp: now - 40_000,
          provider: "xai",
          servedModel: "grok-code-fast-1",
          status: 200,
          durationMs: 8_000,
          firstOutputMs: 600,
          totalTokens: 2_200,
          usage: { inputTokens: 2_000, outputTokens: 200, cachedInputTokens: 1_000 },
        }),
      ].join("\n"),
      "utf8",
    );

    const scanner = new LocalTelemetryScanner({
      claudeDirs: [claudeDir],
      codexDirs: [codexDir],
      ledgerDirs: [ledgerDir],
      opencodexUsagePath: ocxUsage,
      paseoRoot: join(root, "absent-paseo"),
      pulseVscodeHome: join(root, "absent-vscode"),
      disableGateway: true,
    });

    const srv = await startLocalDashboardServer({
      origin: "cli",
      version: "0.1.0",
      webDir,
      port: 0,
      getSnapshot: () => scanner.scan(),
    });
    handles.push(srv);

    const snapRes = await fetch(`${srv.url}/api/snapshot`);
    expect(snapRes.status).toBe(200);
    const snapText = await snapRes.text();
    expect(snapText).not.toContain("TOP_SECRET_PROMPT_DO_NOT_LEAK");
    expect(snapText).not.toContain("sk-fake-secret-123");

    const snap = JSON.parse(snapText) as Awaited<ReturnType<LocalTelemetryScanner["scan"]>>;
    expect(snap.sources.claudeFiles).toBe(1);
    expect(snap.sources.codexFiles).toBe(1);
    expect(snap.sources.ledgerFiles).toBe(1);
    expect(snap.sources.opencodexEntries).toBe(2);

    // 4 turns total: Claude (wt), Codex (main), Ledger (agy), OpenCodex (grok); overlapping Codex ocx entry skipped!
    expect(snap.records).toHaveLength(4);
    const claudeRec = snap.records.find((r) => r.family === "claude")!;
    const codexRec = snap.records.find((r) => r.family === "codex")!;
    // Both repo-wt and repo-main resolved to unified repo-main project!
    expect(claudeRec.projectId).toBe(codexRec.projectId);
    expect(claudeRec.projectName).toBe("repo-main");

    const ledgerRec = snap.records.find((r) => r.id === "ledger-agy-1")!;
    expect(ledgerRec.projectRoot).toBe("~/work/ledger-app");

    expect(snap.openCodex.summariesByRange["7d"]?.totalTokens).toBe(7_200);
    expect(snap.openCodex.summariesByRange["7d"]?.cacheHitRatePct).toBeCloseTo(66.7, 1);
  });

  it("scans privacy-safe editor-activity JSONL heartbeats from ~/.pulse-vscode/editor-activity", async () => {
    const root = await mkdtemp(join(tmpdir(), "pulse-editor-scan-"));
    tempDirs.push(root);
    const vscodeHome = join(root, "pulse-vscode");
    const edDir = join(vscodeHome, "editor-activity");
    await mkdir(edDir, { recursive: true });

    const nowMs = Date.now();
    await writeFile(
      join(edDir, "2026-12.jsonl"),
      [
        JSON.stringify({
          id: "ed-scan-1",
          projectId: "proj-pulse",
          projectName: "pulse",
          projectRoot: join(homedir(), "work", "pulse"),
          editor: "cursor",
          language: "typescript",
          startedAtMs: nowMs - 180_000,
          endedAtMs: nowMs - 60_000,
          durationMs: 120_000,
          eventCount: 42,
        }),
        "{broken jsonl line",
      ].join("\n"),
      "utf8",
    );

    const scanner = new LocalTelemetryScanner({
      claudeDirs: [join(root, "absent-claude")],
      codexDirs: [join(root, "absent-codex")],
      ledgerDirs: [join(root, "absent-ledger")],
      pulseVscodeHome: vscodeHome,
      opencodexUsagePath: join(root, "absent-ocx.jsonl"),
      paseoRoot: join(root, "absent-paseo"),
      disableGateway: true,
    });

    const snap = await scanner.scan();
    expect(snap.sources.editorFiles).toBe(1);
    expect(snap.editorRecords).toHaveLength(1);
    expect(snap.editorRecords[0]?.language).toBe("typescript");
    expect(snap.editorRecords[0]?.editor).toBe("cursor");
    expect(snap.editorRecords[0]?.projectRoot).toBe("~/work/pulse");
    expect(snap.editorRecords[0]?.durationMs).toBe(120_000);
  });

  it("extracts deduplicated Claude tokens (1h vs 5m cache) and Codex delta tokens with API cost estimation", async () => {
    const root = await mkdtemp(join(tmpdir(), "pulse-tokens-test-"));
    tempDirs.push(root);
    const claudeDir = join(root, "claude", "proj");
    const codexDir = join(root, "codex");
    await Promise.all([mkdir(claudeDir, { recursive: true }), mkdir(codexDir, { recursive: true })]);

    const now = Date.now();
    const iso = (ms: number) => new Date(ms).toISOString();

    // Two assistant chunks share message.id "msg_dup" -> must count once!
    // claude-sonnet-4-5: in=$3/M, out=$15/M, cr=$0.30/M, cw5m=$3.75/M, cw1h=$6/M
    await writeFile(
      join(claudeDir, "s1.jsonl"),
      [
        JSON.stringify({ type: "user", timestamp: iso(now - 90_000), cwd: root, sessionId: "s1", message: { role: "user", content: "hi" } }),
        JSON.stringify({
          type: "assistant",
          timestamp: iso(now - 60_000),
          cwd: root,
          sessionId: "s1",
          message: {
            id: "msg_dup",
            role: "assistant",
            model: "claude-sonnet-4-5",
            usage: {
              input_tokens: 1_000,
              output_tokens: 1_000,
              cache_read_input_tokens: 100_000,
              cache_creation_input_tokens: 10_000,
              cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 10_000 },
            },
          },
        }),
        JSON.stringify({
          type: "assistant",
          timestamp: iso(now - 50_000),
          cwd: root,
          sessionId: "s1",
          message: {
            id: "msg_dup",
            role: "assistant",
            model: "claude-sonnet-4-5",
            usage: {
              input_tokens: 1_000,
              output_tokens: 1_000,
              cache_read_input_tokens: 100_000,
              cache_creation_input_tokens: 10_000,
              cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 10_000 },
            },
          },
        }),
      ].join("\n"),
      "utf8",
    );

    // Codex total_token_usage progression across 2 turns (delta math + cached subtraction)
    await writeFile(
      join(codexDir, "rollout.jsonl"),
      [
        JSON.stringify({ type: "session_meta", timestamp: iso(now - 45_000), payload: { id: "cx1", cwd: root } }),
        JSON.stringify({ type: "turn_context", timestamp: iso(now - 44_000), payload: { cwd: root, model: "gpt-5.4" } }),
        JSON.stringify({ type: "event_msg", timestamp: iso(now - 40_000), payload: { type: "task_started" } }),
        JSON.stringify({
          type: "event_msg",
          timestamp: iso(now - 30_000),
          payload: {
            type: "token_count",
            info: { total_token_usage: { input_tokens: 10_000, cached_input_tokens: 8_000, output_tokens: 1_000 } },
          },
        }),
        JSON.stringify({ type: "event_msg", timestamp: iso(now - 28_000), payload: { type: "task_complete" } }),
        JSON.stringify({ type: "event_msg", timestamp: iso(now - 20_000), payload: { type: "task_started" } }),
        JSON.stringify({
          type: "event_msg",
          timestamp: iso(now - 10_000),
          payload: {
            type: "token_count",
            info: { total_token_usage: { input_tokens: 15_000, cached_input_tokens: 12_000, output_tokens: 2_000 } },
          },
        }),
        JSON.stringify({ type: "event_msg", timestamp: iso(now - 8_000), payload: { type: "task_complete" } }),
      ].join("\n"),
      "utf8",
    );

    const scanner = new LocalTelemetryScanner({
      claudeDirs: [claudeDir],
      codexDirs: [codexDir],
      ledgerDirs: [],
      opencodexUsagePath: join(root, "none.jsonl"),
      paseoRoot: join(root, "none-paseo"),
      pulseVscodeHome: join(root, "none-vscode"),
      disableGateway: true,
    });

    const snap = await scanner.scan();
    const claudeRec = snap.records.find((r) => r.family === "claude")!;
    expect(claudeRec.inputTokens).toBe(1_000);
    expect(claudeRec.cacheReadTokens).toBe(100_000);
    expect(claudeRec.cacheWrite1hTokens).toBe(10_000);
    expect(claudeRec.totalTokens).toBe(112_000);
    // 1k*3/1M ($0.003) + 1k*15/1M ($0.015) + 100k*0.30/1M ($0.030) + 10k*6/1M ($0.060) = $0.108
    expect(claudeRec.estimatedCostUsd).toBeCloseTo(0.108, 4);
    expect(claudeRec.cacheSavingsUsd).toBeGreaterThan(0.2);

    const codexTurns = snap.records.filter((r) => r.family === "codex");
    expect(codexTurns).toHaveLength(2);
    expect(codexTurns[0]!.inputTokens).toBe(2_000);
    expect(codexTurns[0]!.cacheReadTokens).toBe(8_000);
    expect(codexTurns[0]!.outputTokens).toBe(1_000);
    expect(codexTurns[1]!.inputTokens).toBe(1_000);
    expect(codexTurns[1]!.cacheReadTokens).toBe(4_000);
    expect(codexTurns[1]!.outputTokens).toBe(1_000);
  });

  it("exposes Prometheus /metrics and filtered sanitized /api/logs endpoints", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pulse-metrics-web-"));
    tempDirs.push(dir);
    await writeFile(join(dir, "index.html"), "<html><head></head><body>ok</body></html>", "utf8");

    const now = Date.now();
    const srv = await startLocalDashboardServer({
      origin: "cli",
      version: "0.3.0",
      webDir: dir,
      port: 0,
      getSnapshot: async () => ({
        mode: "local-server",
        origin: "cli",
        version: "0.3.0",
        generatedAt: new Date(now).toISOString(),
        sources: {
          claudeFiles: 1,
          codexFiles: 0,
          ledgerFiles: 0,
          editorFiles: 0,
          opencodexEntries: 0,
          opencodexGatewayUrl: null,
          opencodexGatewayConnected: false,
          paseoHomesDetected: 0,
          vscodeLedgerDetected: false,
        },
        records: [
          {
            id: "r-ok",
            projectId: "p1",
            projectName: "pulse",
            projectRoot: `${homedir()}/work/pulse`,
            workspaceId: "ws-1",
            agentId: "a1",
            provider: "claude",
            family: "claude",
            model: "claude-sonnet-4-6",
            accountId: null,
            accountLabel: "Work",
            startedAtMs: now - 10_000,
            endedAtMs: now - 2_000,
            durationMs: 8_000,
            outcome: "completed",
            background: false,
            inputTokens: 1_000,
            outputTokens: 400,
            cacheReadTokens: 4_000,
            totalTokens: 5_400,
            estimatedCostUsd: 0.02,
            cacheSavingsUsd: 0.03,
          },
          {
            id: "r-fail",
            projectId: "p2",
            projectName: "payments",
            projectRoot: `${homedir()}/work/payments`,
            workspaceId: "ws-2",
            agentId: "a2",
            provider: "codex",
            family: "codex",
            model: "gpt-5.4",
            accountId: null,
            accountLabel: "Codex",
            startedAtMs: now - 25_000,
            endedAtMs: now - 5_000,
            durationMs: 20_000,
            outcome: "failed",
            background: false,
            errorMessage: "HTTP 503 overloaded",
          },
        ],
        editorRecords: [],
        openCodex: {
          summary: {
            source: "gateway-api",
            range: "7d",
            updatedAt: new Date(now).toISOString(),
            requests: 2,
            failedRequests: 0,
            totalTokens: 2_000,
            inputTokens: 500,
            outputTokens: 300,
            cachedInputTokens: 1_200,
            reasoningOutputTokens: 0,
            estimatedCostUsd: 0.01,
            cacheHitRatePct: 70.6,
            avgTtftMs: 310,
            avgDurationMs: 1400,
            providers: [],
            models: [],
          },
          summariesByRange: { today: null, "7d": null, "30d": null, all: null },
          models: [],
          gatewayUrl: null,
          gatewayConnected: false,
          gatewayError: null,
        },
      }),
    });
    handles.push(srv);

    const metricsRes = await fetch(`${srv.url}/metrics`);
    expect(metricsRes.status).toBe(200);
    expect(metricsRes.headers.get("content-type")).toContain("text/plain; version=0.0.4");
    const prom = await metricsRes.text();
    expect(prom).toContain('pulse_turns_total{family="claude",model="claude-sonnet-4-6",outcome="completed",project="pulse"} 1');
    expect(prom).toContain('pulse_turns_total{family="codex",model="gpt-5.4",outcome="failed",project="payments"} 1');
    expect(prom).toContain("pulse_opencodex_ttft_avg_ms 310");

    const logsRes = await fetch(`${srv.url}/api/logs?outcome=failed&search=503`);
    expect(logsRes.status).toBe(200);
    const logs = (await logsRes.json()) as {
      totalMatched: number;
      summary: { errorRatePct: number; p95DurationMs: number };
      entries: Array<{ id: string; projectRoot: string; errorMessage: string | null }>;
    };
    expect(logs.totalMatched).toBe(1);
    expect(logs.summary.errorRatePct).toBe(100);
    expect(logs.summary.p95DurationMs).toBe(20_000);
    expect(logs.entries[0]!.id).toBe("r-fail");
    expect(logs.entries[0]!.projectRoot).toBe("~/work/payments");
    expect(logs.entries[0]!.errorMessage).toBe("HTTP 503 overloaded");

    const crossSiteLogs = await fetch(`${srv.url}/api/logs`, {
      headers: { "Sec-Fetch-Site": "cross-site" },
    });
    expect(crossSiteLogs.status).toBe(403);
  });
});
