#!/usr/bin/env node
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { DEFAULT_LOCAL_PORT, startLocalDashboardServer } from "./local-server";
import { LocalTelemetryScanner } from "./scanner";

export const CLI_VERSION = "0.1.0";

export interface CliOptions {
  port?: number;
  allowFallbackPort: boolean;
  openBrowser: boolean;
  lookbackDays: number;
  opencodexUrl?: string;
  opencodexApiKey?: string;
  disableGateway: boolean;
  help: boolean;
  version: boolean;
}

export function parseCliArgs(argv: readonly string[]): CliOptions {
  const opts: CliOptions = {
    allowFallbackPort: true,
    openBrowser: true,
    lookbackDays: 35,
    disableGateway: false,
    help: false,
    version: false,
  };

  const nextValue = (idx: number, flag: string): string => {
    const val = argv[idx + 1];
    if (!val || val.startsWith("-")) {
      throw new Error(`Missing value for ${flag}`);
    }
    return val;
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "-h" || arg === "--help") {
      opts.help = true;
    } else if (arg === "-v" || arg === "--version") {
      opts.version = true;
    } else if (arg === "--no-open") {
      opts.openBrowser = false;
    } else if (arg === "--no-gateway") {
      opts.disableGateway = true;
    } else if (arg === "-p" || arg === "--port") {
      const raw = nextValue(i, arg);
      i += 1;
      const parsed = Number(raw);
      if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
        throw new Error(`Invalid port: ${raw}`);
      }
      opts.port = parsed;
      opts.allowFallbackPort = parsed === 0;
    } else if (arg === "--lookback") {
      const raw = nextValue(i, arg);
      i += 1;
      const parsed = Number(raw);
      if (!Number.isFinite(parsed) || parsed < 1 || parsed > 365) {
        throw new Error(`Invalid --lookback days: ${raw}`);
      }
      opts.lookbackDays = Math.round(parsed);
    } else if (arg === "--opencodex-url") {
      opts.opencodexUrl = nextValue(i, arg);
      i += 1;
    } else if (arg === "--opencodex-key") {
      opts.opencodexApiKey = nextValue(i, arg);
      i += 1;
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  return opts;
}

function printHelp(): void {
  console.log(`Pulse AI Local Web Dashboard v${CLI_VERSION}

Usage:
  npx @moft82/pulse-local [options]

Options:
  -p, --port <port>         Local HTTP port (default: ${DEFAULT_LOCAL_PORT}, use 0 for ephemeral)
      --no-open             Do not open the browser automatically
      --lookback <days>     Days of local history to scan (default: 35)
      --opencodex-url <url> OpenCodex gateway URL (default: http://127.0.0.1:10100)
      --opencodex-key <key> OpenCodex gateway API key
      --no-gateway          Skip probing the local OpenCodex gateway
  -v, --version             Show version number
  -h, --help                Show help
`);
}

function resolveWebAssets(): { webDir: string; fallbackIconPath?: string } {
  const baseDir = typeof __dirname === "string" ? __dirname : process.cwd();
  const candidates = [join(baseDir, "web"), resolve(baseDir, "../dist/web")];
  for (const dir of candidates) {
    if (existsSync(join(dir, "index.html"))) {
      return { webDir: dir };
    }
  }
  return {
    webDir: resolve(baseDir, "../../site/analyzer"),
    fallbackIconPath: resolve(baseDir, "../../site/images/icon.png"),
  };
}

function openUrlInBrowser(url: string): void {
  try {
    if (process.platform === "darwin") {
      execFile("open", [url], () => undefined);
    } else if (process.platform === "win32") {
      execFile("cmd.exe", ["/c", "start", "", url], () => undefined);
    } else {
      execFile("xdg-open", [url], () => undefined);
    }
  } catch {
    // Non-fatal: URL is still printed to stdout
  }
}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<void> {
  const opts = parseCliArgs(argv);
  if (opts.help) {
    printHelp();
    return;
  }
  if (opts.version) {
    console.log(CLI_VERSION);
    return;
  }

  const assets = resolveWebAssets();
  const scanner = new LocalTelemetryScanner({
    origin: "cli",
    version: CLI_VERSION,
    lookbackDays: opts.lookbackDays,
    opencodexUrl: opts.opencodexUrl,
    opencodexApiKey: opts.opencodexApiKey,
    disableGateway: opts.disableGateway,
    gatewayExplicit: Boolean(opts.opencodexUrl),
  });

  const handle = await startLocalDashboardServer({
    origin: "cli",
    version: CLI_VERSION,
    webDir: assets.webDir,
    fallbackIconPath: assets.fallbackIconPath,
    port: opts.port ?? DEFAULT_LOCAL_PORT,
    allowFallbackPort: opts.allowFallbackPort,
    getSnapshot: () => scanner.scan(),
  });

  const initial = await scanner.scan();

  console.log("");
  console.log(`  Pulse AI Local Web Dashboard  v${CLI_VERSION}`);
  console.log(`  URL:      ${handle.url}`);
  console.log(
    `  Scanned:  ${initial.records.length} turns · ${initial.sources.claudeFiles} Claude files · ${initial.sources.codexFiles} Codex files · ${initial.sources.opencodexEntries} ocx entries`,
  );
  if (initial.openCodex.gatewayConnected && initial.openCodex.gatewayUrl) {
    console.log(
      `  OpenCodex: ${initial.openCodex.gatewayUrl} (${initial.openCodex.models.length} models)`,
    );
  }
  console.log("  Security: Bound strictly to 127.0.0.1 · 0 telemetry uploaded · Press Ctrl+C to stop");
  console.log("");

  if (opts.openBrowser) {
    openUrlInBrowser(handle.url);
  }

  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    await handle.close().catch(() => undefined);
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}

if (!process.env.VITEST) {
  void main().catch((err) => {
    console.error(`Pulse AI CLI error: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
