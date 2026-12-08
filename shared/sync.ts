import { z } from "zod";

export const SyncPrivacyModeSchema = z.enum(["standard", "strict"]);
export type SyncPrivacyMode = z.infer<typeof SyncPrivacyModeSchema>;

export const SyncStatusSchema = z.object({
  enabled: z.boolean().default(false),
  configured: z.boolean().default(false),
  deviceId: z.string().nullable().default(null),
  deviceLabel: z.string().nullable().default(null),
  lastSyncAt: z.string().nullable().default(null),
  lastPushAccepted: z.number().int().nonnegative().default(0),
  lastPullCount: z.number().int().nonnegative().default(0),
  remoteTurnCount: z.number().int().nonnegative().default(0),
  remoteDeviceCount: z.number().int().nonnegative().default(0),
  plan: z.string().nullable().default(null),
  licensedOrg: z.string().nullable().default(null),
  error: z.string().nullable().default(null),
});
export type SyncStatus = z.infer<typeof SyncStatusSchema>;

export const SyncTestResultSchema = z.object({
  ok: z.literal(true),
  mode: z.string(),
  plan: z.string(),
  licensedOrg: z.string().nullable().default(null),
  maxDevicesPerUser: z.number().int().nonnegative(),
  retentionDays: z.number().int().nonnegative(),
  userEmail: z.string(),
});
export type SyncTestResult = z.infer<typeof SyncTestResultSchema>;

export const SyncRunResultSchema = z.object({
  ok: z.literal(true),
  pushedAccepted: z.number().int().nonnegative(),
  pushedDuplicates: z.number().int().nonnegative(),
  pulledTurns: z.number().int().nonnegative(),
  pulledActivities: z.number().int().nonnegative(),
  remoteDeviceCount: z.number().int().nonnegative(),
  syncedAt: z.string(),
});
export type SyncRunResult = z.infer<typeof SyncRunResultSchema>;

function isValidIpv4Octets(parts: string[]): boolean {
  if (parts.length !== 4) return false;
  return parts.every((p) => {
    const n = Number(p);
    return Number.isInteger(n) && n >= 0 && n <= 255;
  });
}

export function isLocalOrPrivateSyncHost(hostLower: string): boolean {
  if (
    hostLower === "localhost" ||
    hostLower === "127.0.0.1" ||
    hostLower === "[::1]" ||
    hostLower.endsWith(".local") ||
    hostLower.endsWith(".internal")
  ) {
    return true;
  }
  const v4 = hostLower.split(".");
  if (!isValidIpv4Octets(v4)) return false;
  const a = Number(v4[0]);
  const b = Number(v4[1]);
  return a === 10 || a === 127 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
}

/**
 * Normalizes a Pulse Cloud server URL without depending on DOM `URL` globals.
 * Public hosts strictly require HTTPS; loopback and RFC1918/internal hosts may use HTTP.
 */
export function normalizeSyncUrl(raw: string): { root: string; origin: string; isLocalOrPrivate: boolean } {
  const clean = raw.trim().replace(/\/+$/, "");
  if (!/^https?:\/\//i.test(clean)) {
    throw new Error("Pulse Sync URL must start with https:// (or http:// for local/intranet servers)");
  }
  const match = clean.match(/^(https?):\/\/([^/?#]*)([^?#]*)(.*)$/i);
  if (!match) {
    throw new Error("Invalid Pulse Sync URL");
  }
  const protocol = `${match[1]!.toLowerCase()}:` as "http:" | "https:";
  const authority = match[2] ?? "";
  const pathname = match[3] ?? "";
  const tail = match[4] ?? "";
  if (tail.startsWith("?") || tail.startsWith("#")) {
    throw new Error("Pulse Sync URL must not include query parameters or fragments");
  }
  if (!authority || /\s/.test(authority)) {
    throw new Error("Invalid Pulse Sync URL");
  }
  if (authority.includes("@")) {
    throw new Error("Pulse Sync URL must not include credentials");
  }
  if (authority.includes("\\")) {
    throw new Error("Invalid Pulse Sync URL");
  }

  const authMatch = authority.startsWith("[")
    ? authority.match(/^(\[[0-9a-fA-F:]+\])(?::([0-9]+))?$/)
    : authority.match(/^([^:\s]+)(?::([0-9]+))?$/);
  if (!authMatch) {
    throw new Error("Invalid Pulse Sync URL");
  }
  const host = authMatch[1]!.toLowerCase();
  const isLocalOrPrivate = isLocalOrPrivateSyncHost(host);
  if (protocol === "http:" && !isLocalOrPrivate) {
    throw new Error("Public Pulse Sync URLs must use https://");
  }

  let normalizedAuthority = host;
  const portRaw = authMatch[2];
  if (portRaw) {
    const port = Number(portRaw);
    if (!Number.isInteger(port) || port < 1 || port > 65_535) {
      throw new Error("Invalid Pulse Sync URL port");
    }
    if (!((protocol === "http:" && port === 80) || (protocol === "https:" && port === 443))) {
      normalizedAuthority = `${host}:${port}`;
    }
  }

  const origin = `${protocol}//${normalizedAuthority}`;
  const path = pathname.replace(/\/+$/, "");
  return { root: `${origin}${path}`, origin, isLocalOrPrivate };
}

export function syncServerOrigin(raw: string | null | undefined): string | null {
  if (!raw || !raw.trim()) return null;
  try {
    return normalizeSyncUrl(raw).origin;
  } catch {
    return null;
  }
}

export function resolveBoundSyncToken(options: {
  targetUrl: string;
  token: string;
  tokenOrigin?: string | null;
  fallbackUrl?: string | null;
}): string {
  const cleanToken = options.token.trim();
  if (!cleanToken) return "";
  const targetOrigin = syncServerOrigin(options.targetUrl);
  if (!targetOrigin) return "";
  const boundOrigin = syncServerOrigin(options.tokenOrigin) ?? syncServerOrigin(options.fallbackUrl);
  return boundOrigin === targetOrigin ? cleanToken : "";
}

/**
 * Normalizes a Git remote URL (SSH or HTTPS) into a credential-free cross-device project key
 * such as `"repo:github.com/moft82/pulse"`.
 */
export function normalizeGitRemoteToRepoKey(rawRemote: string | null | undefined): string | null {
  const clean = (rawRemote ?? "").trim();
  if (!clean) return null;

  let hostAndPort = "";
  let repoPath = "";

  const urlMatch = clean.match(/^(https?|ssh|git):\/\/(?:[^/@]+@)?([^/?#]+)\/(.+)$/i);
  if (urlMatch) {
    const scheme = urlMatch[1]!.toLowerCase();
    const rawHost = urlMatch[2]!.toLowerCase();
    hostAndPort = rawHost.replace(/:(22|80|443)$/, (m, p) => {
      if ((scheme === "ssh" && p === "22") || (scheme === "http" && p === "80") || (scheme === "https" && p === "443")) {
        return "";
      }
      return m;
    });
    repoPath = urlMatch[3]!;
  } else {
    const scpMatch = clean.match(/^[a-zA-Z0-9._-]+@([^:/\s]+):(.+)$/);
    if (!scpMatch) return null;
    hostAndPort = scpMatch[1]!.toLowerCase();
    repoPath = scpMatch[2]!;
  }

  const cleanPath = repoPath
    .split(/[?#]/)[0]!
    .replace(/^\/+|\/+$/g, "")
    .replace(/\.git$/i, "")
    .replace(/\/{2,}/g, "/")
    .toLowerCase();
  if (!hostAndPort || !cleanPath) return null;
  return `repo:${hostAndPort}/${cleanPath}`;
}

/** Canonicalizes a developer-defined Project name (e.g. "Client Acme" -> "client acme"). */
export function normalizeAssignedProjectName(name: string): string {
  return name.trim().normalize("NFKC").toLowerCase().replace(/\s+/g, " ");
}
