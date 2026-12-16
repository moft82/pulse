import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";
import { FALLBACK_ORDER, FamilySchema, OperatingModeSchema } from "./model";
import { OpenCodexConnectionModeSchema } from "./opencodex";
import { SyncPrivacyModeSchema } from "./sync";

export const DEFAULT_CONTINUE_PROMPT =
  "You were interrupted by a usage limit; that has been sorted out. Continue exactly where you left off.";

export const preferences = defineSettings({
  id: "preferences",
  scope: "host",
  version: 1,
  schema: z.object({
    /** Operating mode: `direct` handles routing/quotas + telemetry; `opencodex` delegates routing to an OpenCodex gateway. */
    operatingMode: OperatingModeSchema.default("direct"),
    /** Explicit OpenCodex connection mode: `local` (this device's `ocx` CLI) or `gateway` (remote URL + API key). */
    opencodexConnection: OpenCodexConnectionModeSchema.optional(),
    /** Optional remote OpenCodex gateway URL (e.g. http://192.168.0.10:10100). Leave empty for local ocx defaults. */
    opencodexUrl: z.string().trim().max(500).default(""),
    /** Optional API key / auth token issued by the OpenCodex gateway. Never exposed in logs, RPC state, or exports. */
    opencodexApiKey: z.string().trim().max(500).default(""),
    /** Normalized gateway origin (scheme + host + port) that `opencodexApiKey` is bound to. */
    opencodexApiKeyOrigin: z.string().trim().max(500).default(""),
    /** Move an agent to another account of the same provider when allowed by vendor policy (Claude/Codex). */
    autoSwitch: z.boolean().default(true),
    /** After an automatic switch, send a follow-up so the interrupted turn keeps going. */
    autoContinue: z.boolean().default(true),
    continuePrompt: z.string().trim().min(1).max(500).default(DEFAULT_CONTINUE_PROMPT),
    /** Move open agents following the default when the default account changes (portable providers only). */
    moveAgentsOnDefaultChange: z.boolean().default(true),
    /** New Claude/Codex agents start on the account with the most headroom instead of the default. */
    balanceNewAgents: z.boolean().default(false),
    /** When every Claude/Codex account is at its limit, spend a banked reset instead of stopping. */
    autoRedeem: z.boolean().default(false),
    /** When a provider hits its limit with no same-family account available, fork onto another provider. */
    forkOtherProvider: z.boolean().default(false),
    /** Preferred provider order for cross-provider forks. */
    fallbackOrder: z.array(FamilySchema).min(1).default([...FALLBACK_ORDER]),
    /** Count Claude paid extra usage as remaining capacity after plan windows hit 100%. */
    spendExtraUsage: z.boolean().default(false),
    /** Show the account pill in the composer. */
    showComposerPill: z.boolean().default(true),
    /** Move portable agents off an account at turn end once it reaches this percent used (100 = off). */
    switchAt: z.number().int().min(50).max(100).default(92),
    /** Prefer accounts whose weekly/monthly allowance resets soonest. */
    pacing: z.boolean().default(true),
    /** Include hidden background helper agents in per-project time tracking reports. */
    includeBackgroundAgents: z.boolean().default(false),
    /** Send native Paseo desktop/mobile push notifications for limit hits and automatic failovers. */
    nativeNotifications: z.boolean().default(true),
    /** Webhook or ntfy topic URL receiving POSTed text alerts. Empty disables external webhooks. */
    alertUrl: z.string().trim().max(500).default(""),
    /** Opt-in multi-device ledger synchronization with a Pulse Cloud (SaaS or self-hosted) server. */
    syncEnabled: z.boolean().default(false),
    /** Configured Pulse Cloud server base URL. Public hosts require https://. */
    syncUrl: z.string().trim().max(500).default(""),
    /** Scoped Bearer API token issued by Pulse Cloud (`pls_live_...`). Never exposed in RPC state or exports. */
    syncApiToken: z.string().trim().max(500).default(""),
    /** Normalized server origin (scheme + host + port) that `syncApiToken` is bound to. */
    syncApiTokenOrigin: z.string().trim().max(500).default(""),
    /** Optional human-readable device label shown in remote reports (e.g. MacBook Pro). */
    syncDeviceLabel: z.string().trim().max(80).default(""),
    /** Standard sends repoKey/projectName; strict hashes project identities locally with a random salt. */
    syncPrivacyMode: SyncPrivacyModeSchema.default("standard"),
    /** Opt-in: automatically query Antigravity (`agy -p /usage`) every 30 minutes alongside manual Refresh. */
    agyAutoRefresh: z.boolean().default(false),
    /** Opt-in OpenTelemetry OTLP/HTTP export of completed AI turns using GenAI semantic conventions. */
    otelEnabled: z.boolean().default(false),
    /** OTLP/HTTP collector endpoint URL (auto-appends `/v1/traces` if omitted). Public hosts require https://. */
    otelEndpoint: z.string().trim().max(500).default(""),
    /** Optional OTLP HTTP headers (`Key=Value` comma- or newline-separated). Never exposed in RPC state. */
    otelHeaders: z.string().trim().max(1000).default(""),
    /** Normalized collector origin (scheme + host + port) that `otelHeaders` is bound to. */
    otelHeadersOrigin: z.string().trim().max(500).default(""),
    /** OTel `service.name` resource attribute. */
    otelServiceName: z.string().trim().max(80).default("paseo-pulse"),
  }),
});

export type Preferences = z.output<typeof preferences.schema>;
