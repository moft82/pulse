import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { gzipSync } from "node:zlib";
import { z } from "zod";
import { FamilySchema, type ProjectGroup, type WorkspaceCollectionRule } from "../shared/model";
import { normalizeSyncUrl, type SyncPrivacyMode, type SyncRunResult, type SyncStatus, type SyncTestResult } from "../shared/sync";
import { TurnOutcomeSchema, TurnRecordSchema, type TurnRecord } from "../shared/time-model";
import { Mutex, readJson, writeJsonAtomic } from "./json-file";
import { syncCachePath, syncDevicePath } from "./paths";
import { matchProjectGroup } from "./time-tracker";
import { isWorkspaceUsageEnabled, normalizeAssignedProjectKey } from "./workspace-policy";

const REDIRECT_REJECTED_MESSAGE = "Pulse Sync redirect rejected to protect credentials";
const SYNC_BATCH_LIMIT = 500;
const SYNC_MAX_PULL_PAGES = 20;
const GZIP_THRESHOLD_BYTES = 1024;
const SYNC_TIMEOUT_MS = 12_000;
const SYNC_ACCOUNT_KEY_RE = /^acct:[0-9a-f]{16}$/;

export interface SyncAccountRef {
  id: string;
  family: TurnRecord["family"];
  kind: "main" | "managed";
  identity?: string | null;
  email?: string | null;
}

/**
 * Computes a deterministic, privacy-safe cross-machine account fingerprint (`acct:<16-hex>`).
 * Generic placeholders (like `agy-official`) are ignored so distinct users never collide.
 */
export function computeSyncAccountKey(
  account: Pick<SyncAccountRef, "family" | "identity" | "email"> | null | undefined,
): string | undefined {
  if (!account) return undefined;
  const rawIdentity = account.identity?.trim() ?? "";
  const effectiveIdentity =
    account.family === "agy" && rawIdentity.toLowerCase() === "agy-official" ? "" : rawIdentity;
  const seed = (effectiveIdentity || account.email?.trim() || "").toLowerCase();
  if (!seed) return undefined;
  const digest = createHash("sha256").update(`${account.family}|${seed}`, "utf8").digest("hex").slice(0, 16);
  return `acct:${digest}`;
}

export function resolveTurnAccountKey(
  turn: TurnRecord,
  accounts?: readonly SyncAccountRef[],
): string | undefined {
  if (turn.accountKey && SYNC_ACCOUNT_KEY_RE.test(turn.accountKey)) {
    return turn.accountKey;
  }
  if (!accounts?.length) return undefined;
  if (turn.accountId) {
    const matched = accounts.find((a) => a.id === turn.accountId);
    return computeSyncAccountKey(matched);
  }
  const familyAccounts = accounts.filter((a) => a.family === turn.family);
  if (familyAccounts.length === 1) {
    return computeSyncAccountKey(familyAccounts[0]);
  }
  const mainAcc = familyAccounts.find((a) => a.kind === "main");
  return computeSyncAccountKey(mainAcc);
}

export class SyncRedirectError extends Error {
  constructor(message = REDIRECT_REJECTED_MESSAGE) {
    super(message);
    this.name = "SyncRedirectError";
  }
}

function isRedirectResponse(res: Response): boolean {
  return res.type === "opaqueredirect" || (res.status >= 300 && res.status < 400);
}

function isRedirectFailure(error: unknown): boolean {
  if (error instanceof SyncRedirectError) return true;
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current != null; depth += 1) {
    const msg = current instanceof Error ? current.message : typeof current === "string" ? current : "";
    if (/redirect/i.test(msg)) return true;
    current = typeof current === "object" ? (current as { cause?: unknown }).cause : null;
  }
  return false;
}

async function fetchSyncNoRedirect(
  fetchImpl: typeof fetch,
  endpoint: string,
  init: Omit<RequestInit, "redirect" | "signal">,
  timeoutMs = SYNC_TIMEOUT_MS,
): Promise<Response> {
  let res: Response;
  try {
    res = await fetchImpl(endpoint, {
      ...init,
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    if (isRedirectFailure(error)) {
      throw new SyncRedirectError(REDIRECT_REJECTED_MESSAGE);
    }
    throw error;
  }
  if (isRedirectResponse(res)) {
    throw new SyncRedirectError(`${REDIRECT_REJECTED_MESSAGE} (HTTP ${res.status})`);
  }
  return res;
}

function syncHeaders(token: string, extra?: Record<string, string>): Record<string, string> {
  return {
    Accept: "application/json",
    Authorization: `Bearer ${token.trim()}`,
    ...extra,
  };
}

function hostPlatform(): "darwin" | "linux" | "win32" | "other" {
  if (process.platform === "darwin" || process.platform === "linux" || process.platform === "win32") {
    return process.platform;
  }
  return "other";
}

const ProjectAliasSchema = z.object({
  projectName: z.string(),
  repoKey: z.string().optional(),
});

const SyncDeviceFileSchema = z.object({
  deviceId: z.string().min(1),
  privacySalt: z.string().min(16),
  createdAt: z.string(),
  projectAliases: z.record(z.string(), ProjectAliasSchema).default({}),
});
type SyncDeviceFile = z.infer<typeof SyncDeviceFileSchema>;

const RemoteDeviceSchema = z.object({
  id: z.string(),
  label: z.string(),
  platform: z.string().default("other"),
  clientKind: z.string().default("other"),
  lastSeenAt: z.number().optional(),
});

const SyncCacheFileSchema = z.object({
  origin: z.string().nullable().default(null),
  pullCursor: z.string().default("0:0"),
  pushedIds: z.array(z.string()).default([]),
  pushedSignatures: z.record(z.string(), z.string()).default({}),
  lastSyncAt: z.string().nullable().default(null),
  lastPushAccepted: z.number().int().nonnegative().default(0),
  lastPullCount: z.number().int().nonnegative().default(0),
  plan: z.string().nullable().default(null),
  licensedOrg: z.string().nullable().default(null),
  devices: z.array(RemoteDeviceSchema).default([]),
  turns: z.array(TurnRecordSchema).default([]),
  peerTurns: z.array(TurnRecordSchema).default([]),
  peerDeviceCount: z.number().int().nonnegative().default(0),
});
type SyncCacheFile = z.infer<typeof SyncCacheFileSchema>;

const PulledTurnSchema = z.object({
  id: z.string(),
  source: z.string().default("paseo"),
  deviceId: z.string(),
  projectKey: z.string(),
  projectName: z.string(),
  family: FamilySchema,
  provider: z.string(),
  model: z.string().nullable().default(null),
  accountKey: z.string().optional(),
  startedAtMs: z.number().int().nonnegative(),
  endedAtMs: z.number().int().nonnegative(),
  durationMs: z.number().int().nonnegative(),
  outcome: TurnOutcomeSchema,
  background: z.boolean().default(false),
  inputTokens: z.number().int().nonnegative().optional(),
  outputTokens: z.number().int().nonnegative().optional(),
  cacheReadTokens: z.number().int().nonnegative().optional(),
  cacheWriteTokens: z.number().int().nonnegative().optional(),
  cacheWrite5mTokens: z.number().int().nonnegative().optional(),
  cacheWrite1hTokens: z.number().int().nonnegative().optional(),
  reasoningTokens: z.number().int().nonnegative().optional(),
  totalTokens: z.number().int().nonnegative().optional(),
  estimatedCostUsd: z.number().nonnegative().optional(),
  cacheSavingsUsd: z.number().nonnegative().optional(),
});

const PeerAccountTurnSchema = z.object({
  seq: z.number().int().nonnegative().optional(),
  accountKey: z.string(),
  family: FamilySchema,
  model: z.string().nullable().default(null),
  startedAtMs: z.number().int().nonnegative(),
  endedAtMs: z.number().int().nonnegative(),
  durationMs: z.number().int().nonnegative(),
  inputTokens: z.number().int().nonnegative().optional(),
  outputTokens: z.number().int().nonnegative().optional(),
  cacheReadTokens: z.number().int().nonnegative().optional(),
  cacheWriteTokens: z.number().int().nonnegative().optional(),
  cacheWrite5mTokens: z.number().int().nonnegative().optional(),
  cacheWrite1hTokens: z.number().int().nonnegative().optional(),
  reasoningTokens: z.number().int().nonnegative().optional(),
  totalTokens: z.number().int().nonnegative().optional(),
  estimatedCostUsd: z.number().nonnegative().optional(),
  cacheSavingsUsd: z.number().nonnegative().optional(),
});

const SyncPeerUsageResponseSchema = z.object({
  turns: z.array(PeerAccountTurnSchema).default([]),
  peerDeviceCount: z.number().int().nonnegative().default(0),
  scope: z.string().optional(),
});

const SyncInfoResponseSchema = z.object({
  protocolVersion: z.number().int(),
  mode: z.string(),
  plan: z.string(),
  licensedOrg: z.string().nullable().default(null),
  maxDevicesPerUser: z.number().int().nonnegative(),
  retentionDays: z.number().int().nonnegative(),
  user: z.object({
    email: z.string(),
  }),
});

const SyncPushResponseSchema = z.object({
  accepted: z.number().int().nonnegative().default(0),
  duplicates: z.number().int().nonnegative().default(0),
  serverCursor: z.string().optional(),
});

const SyncPullResponseSchema = z.object({
  cursor: z.string().default("0:0"),
  hasMore: z.boolean().default(false),
  devices: z.array(RemoteDeviceSchema).default([]),
  turns: z.array(PulledTurnSchema).default([]),
  editorActivities: z.array(z.unknown()).default([]),
});

function emptyCache(origin: string | null = null): SyncCacheFile {
  return SyncCacheFileSchema.parse({ origin });
}

export interface SyncPushTurnWire {
  id: string;
  dedupKey?: string;
  source: "paseo" | "vscode" | "cli" | "opencodex";
  deviceId: string;
  projectKey: string;
  projectName: string;
  family: TurnRecord["family"];
  provider: string;
  model: string | null;
  accountKey?: string;
  startedAtMs: number;
  endedAtMs: number;
  durationMs: number;
  outcome: TurnRecord["outcome"];
  background: boolean;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  cacheWrite5mTokens?: number;
  cacheWrite1hTokens?: number;
  reasoningTokens?: number;
  totalTokens?: number;
  estimatedCostUsd?: number;
  cacheSavingsUsd?: number;
}

/**
 * Maps a local TurnRecord into a strictly allowlisted Sync v1 wire item.
 * Local paths (`projectRoot`, `cwd`), raw account identifiers, and prompts are never included.
 */
export function toSyncTurnPayload(
  turn: TurnRecord,
  options: {
    deviceId: string;
    privacyMode: SyncPrivacyMode;
    privacySalt: string;
    aliases?: Record<string, { projectName: string; repoKey?: string }>;
    projectGroups?: readonly ProjectGroup[];
    accountKey?: string;
  },
): SyncPushTurnWire {
  const assignedProject = options.projectGroups?.length
    ? matchProjectGroup(turn.projectRoot, options.projectGroups)
    : null;

  const rawKey = assignedProject
    ? normalizeAssignedProjectKey(assignedProject.name)
    : turn.repoKey?.trim() ||
      `local:${createHash("sha256").update(turn.projectName, "utf8").digest("hex").slice(0, 12)}`;

  let projectKey = rawKey;
  let projectName = assignedProject ? assignedProject.name : turn.projectName;

  if (options.privacyMode === "strict") {
    const digest = createHmac("sha256", options.privacySalt).update(rawKey, "utf8").digest("hex");
    projectKey = `priv:${digest.slice(0, 16)}`;
    projectName = `Project ${digest.slice(0, 8)}`;
    if (options.aliases) {
      options.aliases[projectKey] = {
        projectName: assignedProject ? assignedProject.name : turn.projectName,
        ...(turn.repoKey ? { repoKey: turn.repoKey } : {}),
      };
    }
  }

  projectKey = projectKey.trim().slice(0, 200) || "local:unknown";
  projectName = projectName.trim().slice(0, 160) || "Workspace";
  const cleanModel = turn.model?.trim();
  const model = cleanModel ? cleanModel.slice(0, 120) : null;
  const startedAtMs = Math.max(0, Math.round(turn.startedAtMs));
  const endedAtMs = Math.max(startedAtMs, Math.round(turn.endedAtMs));
  const durationMs = Math.max(0, Math.round(turn.durationMs));
  const safeAccountKey =
    options.accountKey && SYNC_ACCOUNT_KEY_RE.test(options.accountKey) ? options.accountKey : undefined;

  return {
    id: turn.id,
    source: "paseo",
    deviceId: options.deviceId,
    projectKey,
    projectName,
    family: turn.family,
    provider: turn.provider.trim().slice(0, 80) || turn.family,
    model,
    ...(safeAccountKey ? { accountKey: safeAccountKey } : {}),
    startedAtMs,
    endedAtMs,
    durationMs,
    outcome: turn.outcome,
    background: turn.background,
    ...(turn.inputTokens !== undefined ? { inputTokens: turn.inputTokens } : {}),
    ...(turn.outputTokens !== undefined ? { outputTokens: turn.outputTokens } : {}),
    ...(turn.cacheReadTokens !== undefined ? { cacheReadTokens: turn.cacheReadTokens } : {}),
    ...(turn.cacheWriteTokens !== undefined ? { cacheWriteTokens: turn.cacheWriteTokens } : {}),
    ...(turn.cacheWrite5mTokens !== undefined ? { cacheWrite5mTokens: turn.cacheWrite5mTokens } : {}),
    ...(turn.cacheWrite1hTokens !== undefined ? { cacheWrite1hTokens: turn.cacheWrite1hTokens } : {}),
    ...(turn.reasoningTokens !== undefined ? { reasoningTokens: turn.reasoningTokens } : {}),
    ...(turn.totalTokens !== undefined ? { totalTokens: turn.totalTokens } : {}),
    ...(turn.estimatedCostUsd !== undefined ? { estimatedCostUsd: turn.estimatedCostUsd } : {}),
    ...(turn.cacheSavingsUsd !== undefined ? { cacheSavingsUsd: turn.cacheSavingsUsd } : {}),
  };
}

async function readErrorMessage(res: Response): Promise<string> {
  const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
  if (body && typeof body.error === "string" && body.error.trim()) {
    return `${body.error.trim()} (HTTP ${res.status})`;
  }
  return `Pulse Sync returned HTTP ${res.status}`;
}

export class SyncClient {
  private readonly devicePathFn: () => string;
  private readonly cachePathFn: () => string;
  private readonly fetchImpl: typeof fetch;
  private readonly appVersion: string;
  private readonly defaultDeviceLabel: string;
  private readonly mutex = new Mutex();

  private deviceState: SyncDeviceFile | null = null;
  private cacheState: SyncCacheFile | null = null;
  private cacheLoaded = false;
  private lastError: string | null = null;

  constructor(
    options: {
      devicePath?: () => string;
      cachePath?: () => string;
      fetchImpl?: typeof fetch;
      appVersion?: string;
      defaultDeviceLabel?: string;
    } = {},
  ) {
    this.devicePathFn = options.devicePath ?? syncDevicePath;
    this.cachePathFn = options.cachePath ?? syncCachePath;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.appVersion = options.appVersion ?? "0.4.1";
    this.defaultDeviceLabel = options.defaultDeviceLabel ?? (hostname().trim() || "Paseo Host");
  }

  private async ensureDevice(): Promise<SyncDeviceFile> {
    if (this.deviceState) return this.deviceState;
    const path = this.devicePathFn();
    const raw = await readJson(path).catch(() => undefined);
    const parsed = SyncDeviceFileSchema.safeParse(raw);
    if (parsed.success) {
      this.deviceState = parsed.data;
      return this.deviceState;
    }
    const created: SyncDeviceFile = {
      deviceId: `dev-${randomUUID()}`,
      privacySalt: randomBytes(32).toString("hex"),
      createdAt: new Date().toISOString(),
      projectAliases: {},
    };
    await writeJsonAtomic(path, created, 0o600);
    this.deviceState = created;
    return created;
  }

  private async loadCacheIfPresent(): Promise<SyncCacheFile> {
    if (this.cacheLoaded && this.cacheState) return this.cacheState;
    const raw = await readJson(this.cachePathFn()).catch(() => undefined);
    this.cacheLoaded = true;
    const parsed = SyncCacheFileSchema.safeParse(raw);
    this.cacheState = parsed.success ? parsed.data : emptyCache(null);
    return this.cacheState;
  }

  async getRemoteTurns(): Promise<TurnRecord[]> {
    const cache = await this.loadCacheIfPresent();
    return cache.turns;
  }

  async getPeerAccountTurns(): Promise<TurnRecord[]> {
    const cache = await this.loadCacheIfPresent();
    return cache.peerTurns;
  }

  currentStatus(input: { enabled: boolean; configured: boolean; deviceLabel: string }): SyncStatus {
    const c = this.cacheState;
    const effectiveLabel = input.deviceLabel.trim() || this.defaultDeviceLabel;
    return {
      enabled: input.enabled,
      configured: input.configured,
      deviceId: this.deviceState?.deviceId ?? null,
      deviceLabel: effectiveLabel,
      lastSyncAt: c?.lastSyncAt ?? null,
      lastPushAccepted: c?.lastPushAccepted ?? 0,
      lastPullCount: c?.lastPullCount ?? 0,
      remoteTurnCount: c?.turns.length ?? 0,
      remoteDeviceCount: c?.devices.length ?? 0,
      plan: c?.plan ?? null,
      licensedOrg: c?.licensedOrg ?? null,
      error: this.lastError,
    };
  }

  async testConnection(input: { url: string; token: string }): Promise<SyncTestResult> {
    const normalized = normalizeSyncUrl(input.url);
    const cleanToken = input.token.trim();
    if (!cleanToken) {
      throw new Error("Pulse Sync API token is required.");
    }
    const res = await fetchSyncNoRedirect(this.fetchImpl, `${normalized.root}/v1/sync/info`, {
      method: "GET",
      headers: syncHeaders(cleanToken),
    });
    if (!res.ok) {
      throw new Error(await readErrorMessage(res));
    }
    const body = await res.json().catch(() => null);
    const parsed = SyncInfoResponseSchema.safeParse(body);
    if (!parsed.success) {
      throw new Error("Unexpected response from Pulse Cloud /v1/sync/info");
    }
    return {
      ok: true,
      mode: parsed.data.mode,
      plan: parsed.data.plan,
      licensedOrg: parsed.data.licensedOrg,
      maxDevicesPerUser: parsed.data.maxDevicesPerUser,
      retentionDays: parsed.data.retentionDays,
      userEmail: parsed.data.user.email,
    };
  }

  async syncNow(input: {
    url: string;
    token: string;
    deviceLabel?: string;
    privacyMode?: SyncPrivacyMode;
    localTurns: readonly TurnRecord[];
    accounts?: readonly SyncAccountRef[];
    projectGroups?: readonly ProjectGroup[];
    workspaceSettings?: readonly WorkspaceCollectionRule[];
  }): Promise<SyncRunResult> {
    return this.mutex.run(async () => {
      try {
        const normalized = normalizeSyncUrl(input.url);
        const cleanToken = input.token.trim();
        if (!cleanToken) {
          throw new Error("Pulse Sync API token is required.");
        }

        const device = await this.ensureDevice();
        let cache = await this.loadCacheIfPresent();
        if (cache.origin !== normalized.origin) {
          cache = emptyCache(normalized.origin);
        }

        const label = input.deviceLabel?.trim() || this.defaultDeviceLabel;
        const privacyMode: SyncPrivacyMode = input.privacyMode ?? "standard";

        // 1. Refresh server metadata & entitlements
        const infoRes = await fetchSyncNoRedirect(this.fetchImpl, `${normalized.root}/v1/sync/info`, {
          method: "GET",
          headers: syncHeaders(cleanToken),
        });
        if (!infoRes.ok) {
          throw new Error(await readErrorMessage(infoRes));
        }
        const infoRaw = await infoRes.json().catch(() => null);
        const info = SyncInfoResponseSchema.safeParse(infoRaw);
        if (!info.success) {
          throw new Error("Unexpected response from Pulse Cloud /v1/sync/info");
        }
        cache.plan = info.data.plan;
        cache.licensedOrg = info.data.licensedOrg;

        // 2. Push unpushed (or newly enriched) local-originated turns in batches
        const pushedSet = new Set(cache.pushedIds);
        const pushedSigs: Record<string, string> = { ...cache.pushedSignatures };
        const aliasesBefore = JSON.stringify(device.projectAliases);
        const pendingTurns: Array<{ turn: TurnRecord; accountKey?: string; sig: string }> = [];
        for (const t of input.localTurns) {
          if (t.agentId.startsWith("remote:")) continue;
          if (t.deviceId && t.deviceId !== device.deviceId) continue;
          if (
            input.workspaceSettings?.length &&
            !isWorkspaceUsageEnabled({ workspaceId: t.workspaceId, projectRoot: t.projectRoot }, input.workspaceSettings)
          ) {
            continue;
          }
          const accountKey = resolveTurnAccountKey(t, input.accounts);
          const sig = `${accountKey ?? ""}|${t.totalTokens ?? ""}|${t.inputTokens ?? ""}`;
          const alreadyPushed = pushedSet.has(t.id);
          const needsBackfill =
            alreadyPushed && pushedSigs[t.id] !== sig && (Boolean(accountKey) || t.totalTokens !== undefined);
          if (!alreadyPushed || needsBackfill) {
            pendingTurns.push({ turn: t, accountKey, sig });
          }
        }

        let totalAccepted = 0;
        let totalDuplicates = 0;
        const deviceInfo = {
          id: device.deviceId,
          label,
          platform: hostPlatform(),
          clientKind: "paseo-plugin" as const,
          appVersion: this.appVersion,
        };

        for (let i = 0; i < pendingTurns.length; i += SYNC_BATCH_LIMIT) {
          const chunk = pendingTurns.slice(i, i + SYNC_BATCH_LIMIT);
          const wireTurns = chunk.map((entry) =>
            toSyncTurnPayload(entry.turn, {
              deviceId: device.deviceId,
              privacyMode,
              privacySalt: device.privacySalt,
              aliases: device.projectAliases,
              projectGroups: input.projectGroups,
              accountKey: entry.accountKey,
            }),
          );
          const jsonBytes = Buffer.from(
            JSON.stringify({
              protocolVersion: 1,
              device: deviceInfo,
              turns: wireTurns,
              editorActivities: [],
            }),
            "utf8",
          );
          const useGzip = jsonBytes.byteLength >= GZIP_THRESHOLD_BYTES;
          const body = useGzip ? gzipSync(jsonBytes) : jsonBytes;
          const headers = syncHeaders(cleanToken, {
            "Content-Type": "application/json",
            ...(useGzip ? { "Content-Encoding": "gzip" } : {}),
          });

          const pushRes = await fetchSyncNoRedirect(this.fetchImpl, `${normalized.root}/v1/sync/push`, {
            method: "POST",
            headers,
            body,
          });
          if (!pushRes.ok) {
            throw new Error(await readErrorMessage(pushRes));
          }
          const pushJson = await pushRes.json().catch(() => null);
          const pushParsed = SyncPushResponseSchema.safeParse(pushJson);
          if (pushParsed.success) {
            totalAccepted += pushParsed.data.accepted;
            totalDuplicates += pushParsed.data.duplicates;
          } else {
            totalAccepted += chunk.length;
          }
          for (const entry of chunk) {
            pushedSet.add(entry.turn.id);
            pushedSigs[entry.turn.id] = entry.sig;
          }
        }

        // Persist device aliases if strict privacy mode generated any new mapping
        if (JSON.stringify(device.projectAliases) !== aliasesBefore) {
          await writeJsonAtomic(this.devicePathFn(), device, 0o600);
        }

        // 3. Incrementally pull turns from other devices
        let cursor = cache.pullCursor || "0:0";
        let pulledTurnsCount = 0;
        let pulledActivitiesCount = 0;
        let remoteDevices = cache.devices;
        const turnsById = new Map<string, TurnRecord>(cache.turns.map((t) => [t.id, t]));

        for (let page = 0; page < SYNC_MAX_PULL_PAGES; page += 1) {
          const qs = new URLSearchParams({
            cursor,
            limit: String(SYNC_BATCH_LIMIT),
            excludeDevice: device.deviceId,
          });
          const pullRes = await fetchSyncNoRedirect(this.fetchImpl, `${normalized.root}/v1/sync/pull?${qs.toString()}`, {
            method: "GET",
            headers: syncHeaders(cleanToken),
          });
          if (!pullRes.ok) {
            throw new Error(await readErrorMessage(pullRes));
          }
          const pullJson = await pullRes.json().catch(() => null);
          const pull = SyncPullResponseSchema.safeParse(pullJson);
          if (!pull.success) {
            throw new Error("Unexpected response from Pulse Cloud /v1/sync/pull");
          }
          if (pull.data.devices.length > 0) {
            remoteDevices = pull.data.devices;
          }
          const devLabels = new Map(remoteDevices.map((d) => [d.id, d.label]));

          for (const item of pull.data.turns) {
            const alias = device.projectAliases[item.projectKey];
            const projectName = alias?.projectName ?? item.projectName;
            const repoKey = alias?.repoKey ?? (item.projectKey.startsWith("repo:") ? item.projectKey : undefined);
            const devLabel = devLabels.get(item.deviceId) ?? item.deviceId;
            turnsById.set(item.id, {
              id: item.id,
              projectId: item.projectKey,
              projectName,
              projectRoot: item.projectKey,
              ...(repoKey ? { repoKey } : {}),
              workspaceId: null,
              agentId: `remote:${item.deviceId}`,
              provider: item.provider,
              family: item.family,
              model: item.model,
              accountId: null,
              accountLabel: devLabel,
              ...(item.accountKey && SYNC_ACCOUNT_KEY_RE.test(item.accountKey)
                ? { accountKey: item.accountKey }
                : {}),
              deviceId: item.deviceId,
              deviceLabel: devLabel,
              startedAtMs: item.startedAtMs,
              endedAtMs: item.endedAtMs,
              durationMs: item.durationMs,
              outcome: item.outcome,
              background: item.background,
              ...(item.inputTokens !== undefined ? { inputTokens: item.inputTokens } : {}),
              ...(item.outputTokens !== undefined ? { outputTokens: item.outputTokens } : {}),
              ...(item.cacheReadTokens !== undefined ? { cacheReadTokens: item.cacheReadTokens } : {}),
              ...(item.cacheWriteTokens !== undefined ? { cacheWriteTokens: item.cacheWriteTokens } : {}),
              ...(item.cacheWrite5mTokens !== undefined ? { cacheWrite5mTokens: item.cacheWrite5mTokens } : {}),
              ...(item.cacheWrite1hTokens !== undefined ? { cacheWrite1hTokens: item.cacheWrite1hTokens } : {}),
              ...(item.reasoningTokens !== undefined ? { reasoningTokens: item.reasoningTokens } : {}),
              ...(item.totalTokens !== undefined ? { totalTokens: item.totalTokens } : {}),
              ...(item.estimatedCostUsd !== undefined ? { estimatedCostUsd: item.estimatedCostUsd } : {}),
              ...(item.cacheSavingsUsd !== undefined ? { cacheSavingsUsd: item.cacheSavingsUsd } : {}),
            });
          }

          pulledTurnsCount += pull.data.turns.length;
          pulledActivitiesCount += pull.data.editorActivities.length;
          const nextCursor = pull.data.cursor;
          if (!pull.data.hasMore || nextCursor === cursor) {
            cursor = nextCursor;
            break;
          }
          cursor = nextCursor;
        }

        // 4. Fetch anonymized shared-account turns from peer team members (never merged into personal Time reports)
        const accountKeys = [
          ...new Set(
            (input.accounts ?? [])
              .map((a) => computeSyncAccountKey(a))
              .filter((k): k is string => Boolean(k)),
          ),
        ];
        let peerTurns: TurnRecord[] = [];
        let peerDeviceCount = 0;
        if (accountKeys.length > 0) {
          const peerRes = await fetchSyncNoRedirect(this.fetchImpl, `${normalized.root}/v1/sync/peer-usage`, {
            method: "POST",
            headers: syncHeaders(cleanToken, { "Content-Type": "application/json" }),
            body: JSON.stringify({
              excludeDevice: device.deviceId,
              accountKeys,
              sinceMs: Date.now() - 35 * 86_400_000,
            }),
          });
          if (peerRes.status === 404 || peerRes.status === 405) {
            peerTurns = [];
            peerDeviceCount = 0;
          } else if (!peerRes.ok) {
            throw new Error(await readErrorMessage(peerRes));
          } else {
            const peerJson = await peerRes.json().catch(() => null);
            const peerParsed = SyncPeerUsageResponseSchema.safeParse(peerJson);
            if (!peerParsed.success) {
              throw new Error("Unexpected response from Pulse Cloud /v1/sync/peer-usage");
            }
            peerDeviceCount = peerParsed.data.peerDeviceCount;
            peerTurns = peerParsed.data.turns.map((row, idx) => ({
              id: `peer:${row.seq ?? idx}:${row.startedAtMs}`,
              projectId: "peer",
              projectName: "Shared account",
              projectRoot: "peer",
              workspaceId: null,
              agentId: "peer:shared",
              provider: row.family,
              family: row.family,
              model: row.model,
              accountId: null,
              accountLabel: null,
              accountKey: row.accountKey,
              startedAtMs: row.startedAtMs,
              endedAtMs: row.endedAtMs,
              durationMs: row.durationMs,
              outcome: "completed" as const,
              background: false,
              ...(row.inputTokens !== undefined ? { inputTokens: row.inputTokens } : {}),
              ...(row.outputTokens !== undefined ? { outputTokens: row.outputTokens } : {}),
              ...(row.cacheReadTokens !== undefined ? { cacheReadTokens: row.cacheReadTokens } : {}),
              ...(row.cacheWriteTokens !== undefined ? { cacheWriteTokens: row.cacheWriteTokens } : {}),
              ...(row.cacheWrite5mTokens !== undefined ? { cacheWrite5mTokens: row.cacheWrite5mTokens } : {}),
              ...(row.cacheWrite1hTokens !== undefined ? { cacheWrite1hTokens: row.cacheWrite1hTokens } : {}),
              ...(row.reasoningTokens !== undefined ? { reasoningTokens: row.reasoningTokens } : {}),
              ...(row.totalTokens !== undefined ? { totalTokens: row.totalTokens } : {}),
              ...(row.estimatedCostUsd !== undefined ? { estimatedCostUsd: row.estimatedCostUsd } : {}),
              ...(row.cacheSavingsUsd !== undefined ? { cacheSavingsUsd: row.cacheSavingsUsd } : {}),
            }));
          }
        }

        const syncedAt = new Date().toISOString();
        cache = {
          origin: normalized.origin,
          pullCursor: cursor,
          pushedIds: [...pushedSet],
          pushedSignatures: pushedSigs,
          lastSyncAt: syncedAt,
          lastPushAccepted: totalAccepted,
          lastPullCount: pulledTurnsCount,
          plan: info.data.plan,
          licensedOrg: info.data.licensedOrg,
          devices: remoteDevices,
          turns: [...turnsById.values()],
          peerTurns,
          peerDeviceCount,
        };
        await writeJsonAtomic(this.cachePathFn(), cache, 0o600);
        this.cacheState = cache;
        this.cacheLoaded = true;
        this.lastError = null;

        return {
          ok: true,
          pushedAccepted: totalAccepted,
          pushedDuplicates: totalDuplicates,
          pulledTurns: pulledTurnsCount,
          pulledActivities: pulledActivitiesCount,
          remoteDeviceCount: cache.devices.length,
          syncedAt,
        };
      } catch (error) {
        this.lastError = error instanceof Error ? error.message : String(error);
        throw error;
      }
    });
  }
}
