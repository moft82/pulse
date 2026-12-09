import { randomUUID } from "node:crypto";
import {
  resolveOpenCodexConnectionMode,
  type Family,
  type OpenCodexConnectionMode,
  type OpenCodexModelItem,
  type OpenCodexProfile,
  type OpenCodexRuntimeStatus,
  type OpenCodexTelemetrySummary,
  type StateView,
} from "../shared/model";
import {
  mergeRemoteOpenCodexRuntimeStatus,
  normalizeOpenCodexUrl,
  openCodexGatewayOrigin,
  resolveBoundOpenCodexApiKey,
  type OpenCodexRange,
} from "../shared/opencodex";
import type { Preferences } from "../shared/preferences";
import type { CliManager } from "./cli-manager";
import {
  fetchLocalOpenCodexCliUsage,
  fetchOpenCodexModels,
  fetchOpenCodexUsage,
  mergeLocalOpenCodexTelemetry,
  probeOpenCodexRuntime,
  probeRemoteOpenCodexGateway,
  readLocalOpenCodexTelemetry,
  type OpenCodexCliRunner,
} from "./opencodex";
import type { StateStore, StoredState } from "./state";

const OPENCODEX_STATUS_TTL_MS = 60_000;

export interface OpenCodexControllerDeps {
  store: StateStore;
  cliManager: CliManager;
  getPrefs(): Preferences;
  cliRunner?: OpenCodexCliRunner;
  fetchImpl?: typeof fetch;
}

export class OpenCodexController {
  private models: OpenCodexModelItem[] = [];
  private telemetryRange: OpenCodexRange = "7d";
  private telemetry: { at: number; summary: OpenCodexTelemetrySummary | null } | null = null;
  private status: { at: number; status: OpenCodexRuntimeStatus } | null = null;
  private statusInflight: Promise<OpenCodexRuntimeStatus> | null = null;
  private prefsKeyOrigin: string | null = null;

  constructor(private readonly deps: OpenCodexControllerDeps) {}

  onPreferencesChanged(prev: Preferences, next: Preferences): void {
    const prevKey = prev.opencodexApiKey.trim();
    const nextKey = next.opencodexApiKey.trim();
    const explicitKeyOrigin = openCodexGatewayOrigin(next.opencodexApiKeyOrigin);
    if (!nextKey) {
      this.prefsKeyOrigin = null;
    } else if (explicitKeyOrigin) {
      this.prefsKeyOrigin = explicitKeyOrigin;
    } else if (nextKey !== prevKey) {
      this.prefsKeyOrigin = openCodexGatewayOrigin(next.opencodexUrl);
    } else if (this.prefsKeyOrigin === null) {
      this.prefsKeyOrigin = openCodexGatewayOrigin(prev.opencodexUrl) ?? openCodexGatewayOrigin(next.opencodexUrl);
    }

    const ocxChanged =
      prev.operatingMode !== next.operatingMode ||
      prev.opencodexConnection !== next.opencodexConnection ||
      prev.opencodexUrl !== next.opencodexUrl ||
      prev.opencodexApiKey !== next.opencodexApiKey ||
      prev.opencodexApiKeyOrigin !== next.opencodexApiKeyOrigin;
    if (ocxChanged) {
      this.status = null;
      this.telemetry = null;
      this.models = [];
    }
    if (next.operatingMode === "opencodex" && !this.status) {
      void this.refreshStatus(false).catch(() => undefined);
    }
  }

  onOcxToolReady(state: StoredState): void {
    if (this.deps.getPrefs().operatingMode === "opencodex" && this.resolveConnection(state) === "local") {
      void this.refreshStatus(false).catch(() => undefined);
    }
  }

  private effectivePreferenceApiKey(targetUrl: string): string {
    const prefs = this.deps.getPrefs();
    const key = prefs.opencodexApiKey.trim();
    if (!key) return "";
    const targetOrigin = openCodexGatewayOrigin(targetUrl);
    if (!targetOrigin) return "";
    const boundOrigin = openCodexGatewayOrigin(prefs.opencodexApiKeyOrigin) ?? this.prefsKeyOrigin;
    return boundOrigin === targetOrigin ? key : "";
  }

  resolveGateway(state: StoredState): { profileId: string | null; url: string; apiKey: string } {
    if (state.activeOpencodexProfileId) {
      const found = state.opencodexProfiles.find((p) => p.id === state.activeOpencodexProfileId);
      if (found) {
        return {
          profileId: found.id,
          url: found.url.trim(),
          apiKey: resolveBoundOpenCodexApiKey({
            targetUrl: found.url,
            key: found.apiKey,
            keyOrigin: found.apiKeyOrigin,
            fallbackUrl: found.url,
          }),
        };
      }
    }
    const url = this.deps.getPrefs().opencodexUrl.trim();
    return {
      profileId: null,
      url,
      apiKey: this.effectivePreferenceApiKey(url),
    };
  }

  resolveConnection(state: StoredState): OpenCodexConnectionMode {
    const gw = this.resolveGateway(state);
    return resolveOpenCodexConnectionMode(this.deps.getPrefs().opencodexConnection, Boolean(gw.url));
  }

  sessionEnvPatch(family: Family, state: StoredState): Record<string, string | null> | null {
    if (this.resolveConnection(state) !== "gateway") return null;
    const gw = this.resolveGateway(state);
    if (!gw.url) return null;
    const patch = openCodexEnvPatch(family, gw.url, gw.apiKey);
    return Object.keys(patch).length > 0 ? patch : null;
  }

  async refreshAll(): Promise<void> {
    await Promise.all([
      this.refreshStatus(true).catch(() => undefined),
      this.refreshTelemetry(this.telemetryRange).catch(() => undefined),
    ]);
  }

  async buildViewSlice(
    state: StoredState,
    now: number,
  ): Promise<
    Pick<
      StateView,
      | "opencodexConnection"
      | "opencodexConfigured"
      | "opencodexProfiles"
      | "activeOpencodexProfileId"
      | "opencodexModels"
      | "opencodexTelemetry"
      | "opencodexStatus"
    >
  > {
    const prefs = this.deps.getPrefs();
    const gw = this.resolveGateway(state);
    const opencodexConnection = this.resolveConnection(state);
    if (prefs.operatingMode === "opencodex" && opencodexConnection === "gateway") {
      if (gw.url && (!this.telemetry || Date.now() - this.telemetry.at > OPENCODEX_STATUS_TTL_MS)) {
        void this.refreshTelemetry(this.telemetryRange).catch(() => undefined);
      }
    } else if (prefs.operatingMode === "opencodex") {
      if (!this.telemetry || Date.now() - this.telemetry.at > OPENCODEX_STATUS_TTL_MS) {
        void this.refreshTelemetry(this.telemetryRange).catch(() => undefined);
      }
    } else if (!this.telemetry || now - this.telemetry.at > 30_000) {
      const local = await readLocalOpenCodexTelemetry(this.telemetryRange).catch(() => null);
      this.telemetry = { at: now, summary: local?.summary ?? null };
    }
    if (
      prefs.operatingMode === "opencodex" &&
      (!this.status || Date.now() - this.status.at > OPENCODEX_STATUS_TTL_MS)
    ) {
      void this.refreshStatus(false).catch(() => undefined);
    }

    const opencodexProfiles: OpenCodexProfile[] = state.opencodexProfiles.map((p) => ({
      id: p.id,
      name: p.name,
      url: p.url,
      hasApiKey: Boolean(
        resolveBoundOpenCodexApiKey({
          targetUrl: p.url,
          key: p.apiKey,
          keyOrigin: p.apiKeyOrigin,
          fallbackUrl: p.url,
        }),
      ),
    }));

    return {
      opencodexConnection,
      opencodexConfigured: prefs.operatingMode === "opencodex" && opencodexConnection === "gateway" && Boolean(gw.url),
      opencodexProfiles,
      activeOpencodexProfileId: gw.profileId,
      opencodexModels: this.models,
      opencodexTelemetry: this.telemetry?.summary ?? null,
      opencodexStatus: this.status?.status ?? null,
    };
  }

  async testGateway(
    url: string,
    apiKey?: string,
    profileId?: string,
  ): Promise<{ ok: true; modelCount: number; models: OpenCodexModelItem[] }> {
    const normalized = normalizeOpenCodexUrl(url);
    let key: string;
    if (apiKey !== undefined) {
      key = apiKey.trim();
    } else if (profileId) {
      const state = await this.deps.store.read();
      const profile = state.opencodexProfiles.find((p) => p.id === profileId);
      if (!profile) throw new Error("OpenCodex profile not found.");
      if (openCodexGatewayOrigin(profile.url) !== normalized.origin) {
        throw new Error("Gateway URL origin does not match the selected OpenCodex profile.");
      }
      key = resolveBoundOpenCodexApiKey({
        targetUrl: normalized.root,
        key: profile.apiKey,
        keyOrigin: profile.apiKeyOrigin,
        fallbackUrl: profile.url,
      });
    } else {
      key = this.effectivePreferenceApiKey(normalized.root);
    }
    const models = await fetchOpenCodexModels(normalized.root, key || undefined, this.deps.fetchImpl);
    this.models = models;
    return { ok: true, modelCount: models.length, models };
  }

  async upsertProfile(input: {
    id?: string;
    name: string;
    url: string;
    apiKey?: string;
    activate?: boolean;
  }): Promise<{ profile: OpenCodexProfile }> {
    const cleanName = input.name.trim();
    if (!cleanName) throw new Error("Profile name is required.");
    const normalized = normalizeOpenCodexUrl(input.url);
    const { result: stored } = await this.deps.store.update((draft) => {
      const existing = input.id ? draft.opencodexProfiles.find((p) => p.id === input.id) : undefined;
      if (existing) {
        const prevOrigin = openCodexGatewayOrigin(existing.apiKeyOrigin ?? existing.url);
        existing.name = cleanName;
        existing.url = normalized.root;
        if (input.apiKey !== undefined) {
          existing.apiKey = input.apiKey.trim();
          existing.apiKeyOrigin = existing.apiKey ? normalized.origin : undefined;
        } else if (prevOrigin !== normalized.origin) {
          existing.apiKey = "";
          existing.apiKeyOrigin = undefined;
        } else {
          existing.apiKeyOrigin = existing.apiKey.trim() ? normalized.origin : undefined;
        }
        if (input.activate) draft.activeOpencodexProfileId = existing.id;
        return existing;
      }
      const resolvedKey =
        input.apiKey !== undefined ? input.apiKey.trim() : this.effectivePreferenceApiKey(normalized.root);
      const created = {
        id: `ocx-${randomUUID().slice(0, 8)}`,
        name: cleanName,
        url: normalized.root,
        apiKey: resolvedKey,
        ...(resolvedKey ? { apiKeyOrigin: normalized.origin } : {}),
      };
      draft.opencodexProfiles.push(created);
      if (input.activate !== false) draft.activeOpencodexProfileId = created.id;
      return created;
    });
    this.clearCache();
    return {
      profile: {
        id: stored.id,
        name: stored.name,
        url: stored.url,
        hasApiKey: Boolean(
          resolveBoundOpenCodexApiKey({
            targetUrl: stored.url,
            key: stored.apiKey,
            keyOrigin: stored.apiKeyOrigin,
            fallbackUrl: stored.url,
          }),
        ),
      },
    };
  }

  async removeProfile(profileId: string): Promise<void> {
    await this.deps.store.update((draft) => {
      draft.opencodexProfiles = draft.opencodexProfiles.filter((p) => p.id !== profileId);
      if (draft.activeOpencodexProfileId === profileId) {
        draft.activeOpencodexProfileId = null;
      }
    });
    this.clearCache();
  }

  async setActiveProfile(profileId: string | null): Promise<void> {
    await this.deps.store.update((draft) => {
      if (profileId === null) {
        draft.activeOpencodexProfileId = null;
        return;
      }
      const found = draft.opencodexProfiles.find((p) => p.id === profileId);
      if (!found) throw new Error("OpenCodex profile not found.");
      draft.activeOpencodexProfileId = found.id;
    });
    this.clearCache();
  }

  async refreshTelemetry(
    range: OpenCodexRange = this.telemetryRange,
  ): Promise<{ summary: OpenCodexTelemetrySummary | null; models: OpenCodexModelItem[] }> {
    this.telemetryRange = range;
    const state = await this.deps.store.read();
    const connection = this.resolveConnection(state);
    const gw = this.resolveGateway(state);
    if (connection === "gateway") {
      let remoteSummary: OpenCodexTelemetrySummary | null = null;
      if (gw.url) {
        try {
          this.models = await fetchOpenCodexModels(gw.url, gw.apiKey, this.deps.fetchImpl);
        } catch {
          // Keep previously cached models or empty list when gateway is unreachable.
        }
        remoteSummary = await fetchOpenCodexUsage(gw.url, gw.apiKey, range, this.deps.fetchImpl);
      }
      this.telemetry = { at: Date.now(), summary: remoteSummary };
      return { summary: remoteSummary, models: this.models };
    }
    const localPromise = readLocalOpenCodexTelemetry(range).catch(() => null);
    if (this.deps.getPrefs().operatingMode === "opencodex") {
      const { command, env } = this.deps.cliManager.resolveToolExecution("ocx");
      const [local, cliSummary] = await Promise.all([
        localPromise,
        fetchLocalOpenCodexCliUsage({
          command,
          env,
          range,
          ...(this.deps.cliRunner ? { runner: this.deps.cliRunner } : {}),
        }).catch(() => null),
      ]);
      const summary = mergeLocalOpenCodexTelemetry(cliSummary, local?.summary ?? null);
      this.telemetry = { at: Date.now(), summary };
      return { summary, models: this.models };
    }
    const local = await localPromise;
    const summary = local?.summary ?? null;
    this.telemetry = { at: Date.now(), summary };
    return { summary, models: this.models };
  }

  async refreshStatus(forceRefresh = false): Promise<OpenCodexRuntimeStatus> {
    if (!forceRefresh && this.statusInflight) {
      return this.statusInflight;
    }
    const task = (async () => {
      const state = await this.deps.store.read();
      const connection = this.resolveConnection(state);
      if (connection === "gateway") {
        const gw = this.resolveGateway(state);
        if (!gw.url) {
          const empty = mergeRemoteOpenCodexRuntimeStatus({
            url: "",
            reachable: false,
            error: null,
          });
          this.status = { at: Date.now(), status: empty };
          return empty;
        }
        const probed = await probeRemoteOpenCodexGateway({
          url: gw.url,
          apiKey: gw.apiKey,
          fetchImpl: this.deps.fetchImpl,
        });
        if (probed.models !== null) {
          this.models = probed.models;
        }
        this.status = { at: Date.now(), status: probed.status };
        return probed.status;
      }

      const { command, env } = this.deps.cliManager.resolveToolExecution("ocx");
      const status = await probeOpenCodexRuntime({
        command,
        env,
        refresh: forceRefresh,
        ...(this.deps.cliRunner ? { runner: this.deps.cliRunner } : {}),
      });
      this.status = { at: Date.now(), status };
      return status;
    })().finally(() => {
      if (this.statusInflight === task) {
        this.statusInflight = null;
      }
    });
    this.statusInflight = task;
    return task;
  }

  private clearCache(): void {
    this.models = [];
    this.status = null;
    this.telemetry = null;
  }
}

function openCodexEnvPatch(family: Family, url: string, apiKey: string): Record<string, string | null> {
  let normalized: { root: string; v1: string };
  try {
    normalized = normalizeOpenCodexUrl(url);
  } catch {
    return {};
  }
  switch (family) {
    case "claude":
      return {
        ANTHROPIC_BASE_URL: normalized.root,
        ...(apiKey ? { ANTHROPIC_AUTH_TOKEN: apiKey, ANTHROPIC_API_KEY: apiKey } : {}),
      };
    case "codex":
      return {
        OPENAI_BASE_URL: normalized.v1,
        ...(apiKey ? { OPENAI_API_KEY: apiKey } : {}),
      };
    case "grok":
      return {
        OPENAI_BASE_URL: normalized.v1,
        ...(apiKey ? { XAI_API_KEY: apiKey } : {}),
      };
    case "agy":
      // Policy guardrail: never touch Antigravity official CLI login.
      return {};
  }
}
