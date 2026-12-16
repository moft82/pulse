import {
  normalizeOtelEndpoint,
  otelEndpointOrigin,
  parseOtelHeaders,
  toOtlpTracesPayload,
  type OtelStatus,
  type OtelTestResult,
} from "../shared/telemetry";
import type { TurnRecord } from "../shared/time-model";

const REDIRECT_REJECTED_MESSAGE = "OTLP telemetry redirect rejected to protect credentials";
const OTEL_TIMEOUT_MS = 10_000;

export class OtelRedirectError extends Error {
  constructor(message = REDIRECT_REJECTED_MESSAGE) {
    super(message);
    this.name = "OtelRedirectError";
  }
}

function isRedirectResponse(res: Response): boolean {
  return res.type === "opaqueredirect" || (res.status >= 300 && res.status < 400);
}

function isRedirectFailure(error: unknown): boolean {
  if (error instanceof OtelRedirectError) return true;
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current != null; depth += 1) {
    const msg = current instanceof Error ? current.message : typeof current === "string" ? current : "";
    if (/redirect/i.test(msg)) return true;
    current = typeof current === "object" ? (current as { cause?: unknown }).cause : null;
  }
  return false;
}

async function postOtlpNoRedirect(
  fetchImpl: typeof fetch,
  endpoint: string,
  headers: Record<string, string>,
  payload: unknown,
  timeoutMs = OTEL_TIMEOUT_MS,
): Promise<Response> {
  let res: Response;
  try {
    res = await fetchImpl(endpoint, {
      method: "POST",
      headers: {
        ...headers,
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    if (isRedirectFailure(error)) {
      throw new OtelRedirectError(REDIRECT_REJECTED_MESSAGE);
    }
    throw error;
  }
  if (isRedirectResponse(res)) {
    throw new OtelRedirectError(`${REDIRECT_REJECTED_MESSAGE} (HTTP ${res.status})`);
  }
  return res;
}

async function readOtelError(res: Response): Promise<string> {
  const text = (await res.text().catch(() => "")).trim().slice(0, 180);
  if (text) return `OTLP collector returned HTTP ${res.status}: ${text}`;
  return `OTLP collector returned HTTP ${res.status}`;
}

export interface OtelExportConfig {
  endpoint: string;
  headers?: string;
  serviceName: string;
  hostName?: string | null;
  hostPlatform?: string | null;
  projectGroupNameOf?: (projectRoot: string) => string | null;
}

/**
 * Security-hardened OTLP/HTTP trace exporter for Pulse turn telemetry.
 * Refuses HTTP redirects so authorization headers never leak across origins.
 */
export class OtelExporter {
  private readonly fetchImpl: typeof fetch;
  private readonly appVersion: string;
  private exportedCount = 0;
  private failedCount = 0;
  private lastExportAt: string | null = null;
  private lastError: string | null = null;

  constructor(options: { fetchImpl?: typeof fetch; appVersion?: string } = {}) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.appVersion = options.appVersion ?? "0.4.0";
  }

  currentStatus(input: { enabled: boolean; endpoint: string; serviceName: string }): OtelStatus {
    const endpointOrigin = otelEndpointOrigin(input.endpoint);
    return {
      enabled: input.enabled,
      configured: Boolean(endpointOrigin),
      endpointOrigin,
      serviceName: input.serviceName.trim() || "paseo-pulse",
      exportedCount: this.exportedCount,
      failedCount: this.failedCount,
      lastExportAt: this.lastExportAt,
      lastError: this.lastError,
    };
  }

  async testConnection(config: OtelExportConfig): Promise<OtelTestResult> {
    const started = Date.now();
    const { endpoint } = normalizeOtelEndpoint(config.endpoint);
    const extraHeaders = parseOtelHeaders(config.headers ?? "");
    const payload = toOtlpTracesPayload([], {
      serviceName: config.serviceName,
      serviceVersion: this.appVersion,
      hostName: config.hostName,
      hostPlatform: config.hostPlatform,
    });
    const res = await postOtlpNoRedirect(this.fetchImpl, endpoint, extraHeaders, payload);
    if (!res.ok) {
      const msg = await readOtelError(res);
      this.lastError = msg;
      throw new Error(msg);
    }
    this.lastError = null;
    return {
      ok: true,
      endpoint,
      httpStatus: res.status,
      latencyMs: Math.max(0, Date.now() - started),
    };
  }

  async exportTurns(turns: readonly TurnRecord[], config: OtelExportConfig): Promise<{ exported: number }> {
    if (turns.length === 0) return { exported: 0 };
    try {
      const { endpoint } = normalizeOtelEndpoint(config.endpoint);
      const extraHeaders = parseOtelHeaders(config.headers ?? "");
      const payload = toOtlpTracesPayload(turns, {
        serviceName: config.serviceName,
        serviceVersion: this.appVersion,
        hostName: config.hostName,
        hostPlatform: config.hostPlatform,
        projectGroupNameOf: config.projectGroupNameOf,
      });
      const res = await postOtlpNoRedirect(this.fetchImpl, endpoint, extraHeaders, payload);
      if (!res.ok) {
        throw new Error(await readOtelError(res));
      }
      this.exportedCount += turns.length;
      this.lastExportAt = new Date().toISOString();
      this.lastError = null;
      return { exported: turns.length };
    } catch (error) {
      this.failedCount += turns.length;
      this.lastError = error instanceof Error ? error.message : String(error);
      throw error;
    }
  }
}
