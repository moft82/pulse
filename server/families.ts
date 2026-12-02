import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { FAMILIES, type Family } from "../shared/model";

type PaseoApi = PluginHandlerContext["paseo"];

const OWN_AUTH_KEYS: Record<Family, readonly string[]> = {
  claude: [
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_AUTH_TOKEN",
    "ANTHROPIC_BASE_URL",
    "CLAUDE_CODE_OAUTH_TOKEN",
    "CLAUDE_CONFIG_DIR",
    "CLAUDE_CODE_USE_BEDROCK",
    "CLAUDE_CODE_USE_VERTEX",
    "CLAUDE_CODE_USE_FOUNDRY",
  ],
  codex: ["OPENAI_API_KEY", "CODEX_API_KEY", "CODEX_HOME", "OPENAI_BASE_URL"],
  agy: ["GEMINI_API_KEY", "ANTIGRAVITY_HOME"],
  grok: ["GROK_API_KEY", "GROK_TOKEN", "XAI_API_KEY", "GROK_HOME"],
};

/** Maps Paseo provider IDs onto our 4 canonical families. */
export function providerIdToFamily(id: unknown): Family | null {
  if (typeof id !== "string") return null;
  if (id === "antigravity" || id === "agy") return "agy";
  return (FAMILIES as readonly string[]).includes(id) ? (id as Family) : null;
}

/** Paseo provider ID used when creating or inspecting an agent of `family`. */
export function paseoProviderId(family: Family): string {
  return family === "agy" ? "antigravity" : family;
}

export function bringsOwnAuth(family: Family, env: Record<string, unknown> | undefined): boolean {
  if (!env) return false;
  return OWN_AUTH_KEYS[family].some((key) => typeof env[key] === "string" && env[key] !== "");
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

export function familiesFromConfig(providers: Record<string, unknown> | undefined): Record<string, Family> {
  const result: Record<string, Family> = {};
  const entries = providers ?? {};

  for (const family of FAMILIES) {
    const providerId = paseoProviderId(family);
    const entry = asRecord(entries[providerId]) ?? asRecord(entries[family]);
    // For agy (single-account read-only monitoring), always map antigravity/agy regardless of env.
    if (family === "agy" || !entry || !bringsOwnAuth(family, asRecord(entry.env))) {
      result[providerId] = family;
      if (providerId !== family) result[family] = family;
    }
  }

  for (const [id, value] of Object.entries(entries)) {
    if (providerIdToFamily(id)) continue;
    const entry = asRecord(value);
    const base = providerIdToFamily(entry?.extends);
    if (!base) continue;
    if (base !== "agy" && bringsOwnAuth(base, asRecord(entry?.env))) continue;
    result[id] = base;
  }

  return result;
}

const CACHE_MS = 30_000;

export class FamilyResolver {
  private cache: { at: number; value: Record<string, Family> } | null = null;

  async resolve(paseo: PaseoApi): Promise<Record<string, Family>> {
    if (this.cache && Date.now() - this.cache.at < CACHE_MS) return this.cache.value;
    let value: Record<string, Family>;
    try {
      const { config } = await paseo.config.get();
      value = familiesFromConfig(asRecord(config.providers));
    } catch (error) {
      console.warn(
        "[paseo-pulse] could not read provider config; using built-in providers only",
        error instanceof Error ? error.message : String(error),
      );
      value = { claude: "claude", codex: "codex", antigravity: "agy", agy: "agy", grok: "grok" };
    }
    this.cache = { at: Date.now(), value };
    return value;
  }
}
