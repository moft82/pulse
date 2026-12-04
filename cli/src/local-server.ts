import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import type { OpenCodexModelItem, OpenCodexRange, OpenCodexTelemetrySummary } from "../../shared/opencodex";
import type { EditorActivityRecord, TurnRecord } from "../../shared/time-model";

export const DEFAULT_LOCAL_PORT = 4290;

export type LocalDashboardOrigin = "cli" | "vscode";

export interface LocalDashboardSources {
  claudeFiles: number;
  codexFiles: number;
  ledgerFiles: number;
  editorFiles: number;
  opencodexEntries: number;
  opencodexGatewayUrl: string | null;
  opencodexGatewayConnected: boolean;
  paseoHomesDetected: number;
  vscodeLedgerDetected: boolean;
}

export interface LocalDashboardOpenCodex {
  summary: OpenCodexTelemetrySummary | null;
  summariesByRange: Record<OpenCodexRange, OpenCodexTelemetrySummary | null>;
  models: OpenCodexModelItem[];
  gatewayUrl: string | null;
  gatewayConnected: boolean;
  gatewayError: string | null;
}

export interface LocalDashboardSnapshot {
  mode: "local-server";
  origin: LocalDashboardOrigin;
  version: string;
  generatedAt: string;
  sources: LocalDashboardSources;
  records: TurnRecord[];
  editorRecords: EditorActivityRecord[];
  openCodex: LocalDashboardOpenCodex;
  vscodeInfo?: {
    operatingMode: "direct" | "opencodex";
    workspaceName: string | null;
  };
}

export interface LocalDashboardServerOptions {
  origin: LocalDashboardOrigin;
  version: string;
  webDir: string;
  fallbackIconPath?: string;
  port?: number;
  allowFallbackPort?: boolean;
  getSnapshot: () => Promise<LocalDashboardSnapshot>;
}

export interface LocalDashboardServerHandle {
  port: number;
  url: string;
  close: () => Promise<void>;
}

const SECURITY_HEADERS: Record<string, string> = {
  "Cache-Control": "no-store",
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
};

/** Blocks DNS rebinding by permitting only exact loopback Host headers matching the bound port. */
export function isAllowedLocalHost(hostHeader: string | undefined, port: number): boolean {
  if (!hostHeader) return false;
  const normalized = hostHeader.trim().toLowerCase();
  return (
    normalized === `127.0.0.1:${port}` ||
    normalized === `localhost:${port}` ||
    normalized === `[::1]:${port}`
  );
}

/** Blocks cross-origin browser requests by rejecting non-loopback Origin headers. */
export function isAllowedLocalOrigin(originHeader: string | undefined, port: number): boolean {
  if (!originHeader) return true;
  const normalized = originHeader.trim().toLowerCase();
  return (
    normalized === `http://127.0.0.1:${port}` ||
    normalized === `http://localhost:${port}` ||
    normalized === `http://[::1]:${port}`
  );
}

/** Injects local-server metadata into the served analyzer HTML so static GitHub Pages builds make zero network calls. */
export function injectLocalBootstrap(html: string, origin: LocalDashboardOrigin): string {
  const safeOrigin = origin === "vscode" ? "vscode" : "cli";
  const tag = `<meta name="pulse-local-api" content="${safeOrigin}" />`;
  const headCloseIdx = html.search(/<\/head>/i);
  if (headCloseIdx >= 0) {
    return `${html.slice(0, headCloseIdx)}  ${tag}\n${html.slice(headCloseIdx)}`;
  }
  return `${tag}\n${html}`;
}

/** Replaces a leading user home directory with `~` before sending project paths over HTTP. */
export function sanitizeProjectRoot(projectRoot: string, homeDir: string = homedir()): string {
  const trimmed = projectRoot.trim();
  if (!trimmed || !homeDir) return trimmed;
  const cleanHome = homeDir.replace(/[\\/]+$/, "");
  if (!cleanHome) return trimmed;
  if (trimmed === cleanHome) return "~";
  if (trimmed.startsWith(`${cleanHome}/`) || trimmed.startsWith(`${cleanHome}\\`)) {
    return `~${trimmed.slice(cleanHome.length).replace(/\\/g, "/")}`;
  }
  return trimmed;
}

function sendJson(res: ServerResponse, status: number, payload: unknown, method: string | undefined): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body, "utf8"),
  });
  res.end(method === "HEAD" ? undefined : body);
}

function sendText(res: ServerResponse, status: number, text: string, method: string | undefined): void {
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    "Content-Type": "text/plain; charset=utf-8",
    "Content-Length": Buffer.byteLength(text, "utf8"),
  });
  res.end(method === "HEAD" ? undefined : text);
}

async function readFirstAvailable(paths: readonly (string | undefined)[]): Promise<Buffer | null> {
  for (const p of paths) {
    if (!p) continue;
    try {
      return await readFile(p);
    } catch {
      // Try fallback location
    }
  }
  return null;
}

function listenOnce(
  createSrv: () => ReturnType<typeof createServer>,
  port: number,
): Promise<{ server: ReturnType<typeof createServer>; port: number }> {
  return new Promise((resolve, reject) => {
    const server = createSrv();
    const onError = (err: NodeJS.ErrnoException) => {
      server.removeListener("listening", onListening);
      reject(err);
    };
    const onListening = () => {
      server.removeListener("error", onError);
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        server.close(() => reject(new Error("Failed to determine bound server port")));
        return;
      }
      resolve({ server, port: addr.port });
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, "127.0.0.1");
  });
}

/**
 * Starts a read-only, loopback-only HTTP server exposing the local Pulse AI web dashboard
 * and aggregated telemetry API without third-party dependencies or cross-origin exposure.
 */
export async function startLocalDashboardServer(
  options: LocalDashboardServerOptions,
): Promise<LocalDashboardServerHandle> {
  const requestedPort = options.port ?? DEFAULT_LOCAL_PORT;
  const allowFallback = options.allowFallbackPort !== false;
  let boundPort = requestedPort;
  let inFlightSnapshot: Promise<LocalDashboardSnapshot> | null = null;

  const handleRequest = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const method = req.method ?? "GET";
    if (!isAllowedLocalHost(req.headers.host, boundPort)) {
      sendText(res, 403, "Forbidden: invalid Host header", method);
      return;
    }

    const originHeader = typeof req.headers.origin === "string" ? req.headers.origin : undefined;
    if (!isAllowedLocalOrigin(originHeader, boundPort)) {
      sendText(res, 403, "Forbidden: cross-origin requests are not allowed", method);
      return;
    }

    if (method !== "GET" && method !== "HEAD") {
      res.setHeader("Allow", "GET, HEAD");
      sendText(res, 405, "Method Not Allowed", method);
      return;
    }

    let pathname = "/";
    try {
      const parsed = new URL(req.url ?? "/", `http://127.0.0.1:${boundPort}`);
      pathname = parsed.pathname;
    } catch {
      sendText(res, 400, "Bad Request", method);
      return;
    }

    if (pathname === "/analyzer" || pathname === "/analyzer/") {
      res.writeHead(302, { ...SECURITY_HEADERS, Location: "/" });
      res.end();
      return;
    }

    if (pathname === "/api/health") {
      sendJson(
        res,
        200,
        {
          ok: true,
          mode: "local-server",
          origin: options.origin,
          version: options.version,
          port: boundPort,
        },
        method,
      );
      return;
    }

    if (pathname === "/api/snapshot") {
      const secFetchSite = typeof req.headers["sec-fetch-site"] === "string" ? req.headers["sec-fetch-site"].toLowerCase() : "";
      if (secFetchSite === "cross-site") {
        sendText(res, 403, "Forbidden: cross-site API access denied", method);
        return;
      }
      try {
        if (!inFlightSnapshot) {
          inFlightSnapshot = options.getSnapshot().finally(() => {
            inFlightSnapshot = null;
          });
        }
        const snapshot = await inFlightSnapshot;
        sendJson(res, 200, snapshot, method);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        sendJson(res, 500, { error: message }, method);
      }
      return;
    }

    if (pathname === "/" || pathname === "/index.html") {
      const rawHtml = await readFirstAvailable([join(options.webDir, "index.html")]);
      if (!rawHtml) {
        sendText(res, 404, "Dashboard HTML asset not found", method);
        return;
      }
      const html = injectLocalBootstrap(rawHtml.toString("utf8"), options.origin);
      res.writeHead(200, {
        ...SECURITY_HEADERS,
        "Content-Type": "text/html; charset=utf-8",
        "Content-Length": Buffer.byteLength(html, "utf8"),
      });
      res.end(method === "HEAD" ? undefined : html);
      return;
    }

    if (pathname === "/app.js" || pathname === "/engine.js") {
      const filename = pathname.slice(1);
      const buf = await readFirstAvailable([join(options.webDir, filename)]);
      if (!buf) {
        sendText(res, 404, `Asset not found: ${filename}`, method);
        return;
      }
      res.writeHead(200, {
        ...SECURITY_HEADERS,
        "Content-Type": "text/javascript; charset=utf-8",
        "Content-Length": buf.byteLength,
      });
      res.end(method === "HEAD" ? undefined : buf);
      return;
    }

    if (pathname === "/images/icon.png" || pathname === "/icon.png") {
      const buf = await readFirstAvailable([join(options.webDir, "icon.png"), options.fallbackIconPath]);
      if (!buf) {
        sendText(res, 404, "Icon not found", method);
        return;
      }
      res.writeHead(200, {
        ...SECURITY_HEADERS,
        "Content-Type": "image/png",
        "Content-Length": buf.byteLength,
      });
      res.end(method === "HEAD" ? undefined : buf);
      return;
    }

    sendText(res, 404, "Not Found", method);
  };

  const makeServer = () =>
    createServer((req, res) => {
      void handleRequest(req, res).catch((err) => {
        if (!res.headersSent) {
          sendText(res, 500, err instanceof Error ? err.message : "Internal Server Error", req.method);
        } else {
          res.end();
        }
      });
    });

  let started: { server: ReturnType<typeof createServer>; port: number };
  try {
    started = await listenOnce(makeServer, requestedPort);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "EADDRINUSE" && allowFallback && requestedPort !== 0) {
      started = await listenOnce(makeServer, 0);
    } else {
      throw err;
    }
  }

  boundPort = started.port;
  const server = started.server;

  return {
    port: boundPort,
    url: `http://127.0.0.1:${boundPort}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
        server.closeAllConnections?.();
      }),
  };
}
