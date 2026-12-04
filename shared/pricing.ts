import type { Family } from "./policy";

export interface ModelPriceRate {
  inputPer1M: number;
  outputPer1M: number;
  cacheReadPer1M: number;
  cacheWrite5mPer1M: number;
  cacheWrite1hPer1M: number;
}

export interface ModelPriceRule extends ModelPriceRate {
  id: string;
  family: Family;
  exactPrefixes: readonly string[];
  fallbackPrefixes?: readonly string[];
}

export interface ModelPriceMatch {
  ruleId: string;
  family: Family;
  exact: boolean;
  rate: ModelPriceRate;
}

export interface TokenUsageInput {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  cacheWrite5mTokens?: number;
  cacheWrite1hTokens?: number;
}

export interface TokenCostBreakdown {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  cacheWrite5mTokens: number;
  cacheWrite1hTokens: number;
  totalTokens: number;
  billableCostUsd: number;
  uncachedCostUsd: number;
  cacheSavingsUsd: number;
  priceMatchedExact: boolean;
}

const M = 1_000_000;

/**
 * Built-in local USD per 1M token reference rates (no remote pricing fetch).
 * Unknown minor versions match via fallback prefix or family default rate.
 */
export const MODEL_PRICING_RULES: readonly ModelPriceRule[] = [
  // Anthropic Claude
  {
    id: "claude-opus-4-legacy",
    family: "claude",
    exactPrefixes: ["claude-opus-4-0", "claude-opus-4-1", "claude-3-opus"],
    inputPer1M: 15,
    outputPer1M: 75,
    cacheReadPer1M: 1.5,
    cacheWrite5mPer1M: 18.75,
    cacheWrite1hPer1M: 30,
  },
  {
    id: "claude-opus-latest",
    family: "claude",
    exactPrefixes: ["claude-opus-4-5", "claude-opus-4-6", "claude-4-5-opus", "claude-4-6-opus"],
    fallbackPrefixes: ["claude-opus"],
    inputPer1M: 5,
    outputPer1M: 25,
    cacheReadPer1M: 0.5,
    cacheWrite5mPer1M: 6.25,
    cacheWrite1hPer1M: 10,
  },
  {
    id: "claude-sonnet",
    family: "claude",
    exactPrefixes: ["claude-sonnet-4-5", "claude-sonnet-4-6", "claude-sonnet-4", "claude-3-7-sonnet", "claude-3-5-sonnet"],
    fallbackPrefixes: ["claude-sonnet"],
    inputPer1M: 3,
    outputPer1M: 15,
    cacheReadPer1M: 0.3,
    cacheWrite5mPer1M: 3.75,
    cacheWrite1hPer1M: 6,
  },
  {
    id: "claude-haiku-3",
    family: "claude",
    exactPrefixes: ["claude-3-5-haiku", "claude-3-haiku"],
    inputPer1M: 0.8,
    outputPer1M: 4,
    cacheReadPer1M: 0.08,
    cacheWrite5mPer1M: 1,
    cacheWrite1hPer1M: 1.6,
  },
  {
    id: "claude-haiku-4",
    family: "claude",
    exactPrefixes: ["claude-haiku-4-5", "claude-4-5-haiku", "claude-haiku-4"],
    fallbackPrefixes: ["claude-haiku"],
    inputPer1M: 1,
    outputPer1M: 5,
    cacheReadPer1M: 0.1,
    cacheWrite5mPer1M: 1.25,
    cacheWrite1hPer1M: 2,
  },

  // OpenAI / Codex
  {
    id: "openai-gpt-5-nano",
    family: "codex",
    exactPrefixes: ["gpt-5-nano", "gpt-5.1-nano"],
    inputPer1M: 0.05,
    outputPer1M: 0.4,
    cacheReadPer1M: 0.005,
    cacheWrite5mPer1M: 0.05,
    cacheWrite1hPer1M: 0.05,
  },
  {
    id: "openai-gpt-5-mini",
    family: "codex",
    exactPrefixes: ["gpt-5-mini", "gpt-5.1-mini", "codex-mini"],
    inputPer1M: 0.25,
    outputPer1M: 2,
    cacheReadPer1M: 0.025,
    cacheWrite5mPer1M: 0.25,
    cacheWrite1hPer1M: 0.25,
  },
  {
    id: "openai-gpt-5-pro",
    family: "codex",
    exactPrefixes: ["gpt-5-pro", "gpt-5.4-pro"],
    fallbackPrefixes: ["gpt-6"],
    inputPer1M: 2.5,
    outputPer1M: 15,
    cacheReadPer1M: 0.25,
    cacheWrite5mPer1M: 2.5,
    cacheWrite1hPer1M: 2.5,
  },
  {
    id: "openai-gpt-5-codex",
    family: "codex",
    exactPrefixes: ["gpt-5.4", "gpt-5.3-codex", "gpt-5.2-codex", "gpt-5.1-codex", "gpt-5-codex", "gpt-5"],
    fallbackPrefixes: ["codex"],
    inputPer1M: 1.25,
    outputPer1M: 10,
    cacheReadPer1M: 0.125,
    cacheWrite5mPer1M: 1.25,
    cacheWrite1hPer1M: 1.25,
  },
  {
    id: "openai-gpt-4.1-mini",
    family: "codex",
    exactPrefixes: ["gpt-4.1-mini"],
    inputPer1M: 0.4,
    outputPer1M: 1.6,
    cacheReadPer1M: 0.1,
    cacheWrite5mPer1M: 0.4,
    cacheWrite1hPer1M: 0.4,
  },
  {
    id: "openai-gpt-4.1",
    family: "codex",
    exactPrefixes: ["gpt-4.1"],
    inputPer1M: 2,
    outputPer1M: 8,
    cacheReadPer1M: 0.5,
    cacheWrite5mPer1M: 2,
    cacheWrite1hPer1M: 2,
  },
  {
    id: "openai-o4-o3-mini",
    family: "codex",
    exactPrefixes: ["o4-mini", "o3-mini"],
    inputPer1M: 1.1,
    outputPer1M: 4.4,
    cacheReadPer1M: 0.275,
    cacheWrite5mPer1M: 1.1,
    cacheWrite1hPer1M: 1.1,
  },
  {
    id: "openai-o3",
    family: "codex",
    exactPrefixes: ["o3"],
    inputPer1M: 2,
    outputPer1M: 8,
    cacheReadPer1M: 0.5,
    cacheWrite5mPer1M: 2,
    cacheWrite1hPer1M: 2,
  },

  // Google / Antigravity
  {
    id: "gemini-flash",
    family: "agy",
    exactPrefixes: ["gemini-2.5-flash", "gemini-3-flash"],
    fallbackPrefixes: ["gemini-flash"],
    inputPer1M: 0.3,
    outputPer1M: 2.5,
    cacheReadPer1M: 0.075,
    cacheWrite5mPer1M: 0.3,
    cacheWrite1hPer1M: 0.3,
  },
  {
    id: "gemini-pro",
    family: "agy",
    exactPrefixes: ["gemini-3-pro", "gemini-2.5-pro"],
    fallbackPrefixes: ["gemini"],
    inputPer1M: 1.25,
    outputPer1M: 10,
    cacheReadPer1M: 0.3125,
    cacheWrite5mPer1M: 1.25,
    cacheWrite1hPer1M: 1.25,
  },

  // xAI / Grok
  {
    id: "grok-code-fast",
    family: "grok",
    exactPrefixes: ["grok-code-fast-1", "grok-code-fast"],
    inputPer1M: 0.2,
    outputPer1M: 1.5,
    cacheReadPer1M: 0.02,
    cacheWrite5mPer1M: 0.2,
    cacheWrite1hPer1M: 0.2,
  },
  {
    id: "grok-3-mini",
    family: "grok",
    exactPrefixes: ["grok-3-mini"],
    inputPer1M: 0.3,
    outputPer1M: 0.5,
    cacheReadPer1M: 0.075,
    cacheWrite5mPer1M: 0.3,
    cacheWrite1hPer1M: 0.3,
  },
  {
    id: "grok-flagship",
    family: "grok",
    exactPrefixes: ["grok-4", "grok-3"],
    fallbackPrefixes: ["grok"],
    inputPer1M: 3,
    outputPer1M: 15,
    cacheReadPer1M: 0.75,
    cacheWrite5mPer1M: 3,
    cacheWrite1hPer1M: 3,
  },
];

const FAMILY_DEFAULT_RATES: Record<Family, ModelPriceRate> = {
  claude: {
    inputPer1M: 3,
    outputPer1M: 15,
    cacheReadPer1M: 0.3,
    cacheWrite5mPer1M: 3.75,
    cacheWrite1hPer1M: 6,
  },
  codex: {
    inputPer1M: 1.25,
    outputPer1M: 10,
    cacheReadPer1M: 0.125,
    cacheWrite5mPer1M: 1.25,
    cacheWrite1hPer1M: 1.25,
  },
  agy: {
    inputPer1M: 1.25,
    outputPer1M: 10,
    cacheReadPer1M: 0.3125,
    cacheWrite5mPer1M: 1.25,
    cacheWrite1hPer1M: 1.25,
  },
  grok: {
    inputPer1M: 3,
    outputPer1M: 15,
    cacheReadPer1M: 0.75,
    cacheWrite5mPer1M: 3,
    cacheWrite1hPer1M: 3,
  },
};

function nonNeg(v: number | undefined): number {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.round(v) : 0;
}

export function roundUsd(usd: number): number {
  if (!Number.isFinite(usd) || usd <= 0) return 0;
  return Math.round(usd * 10_000) / 10_000;
}

export function formatUsd(usd: number): string {
  if (!Number.isFinite(usd) || usd <= 0) return "$0.00";
  if (usd < 0.01) return "<$0.01";
  if (usd < 10) return `$${usd.toFixed(2)}`;
  if (usd < 1000) return `$${usd.toFixed(2)}`;
  return `$${usd.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function resolveModelPricing(
  model: string | null | undefined,
  family: Family,
  customOverrides?: Readonly<Record<string, Partial<ModelPriceRate>>>,
): ModelPriceMatch {
  const norm = (model ?? "").trim().toLowerCase();

  if (norm && customOverrides) {
    for (const [pattern, custom] of Object.entries(customOverrides)) {
      const p = pattern.trim().toLowerCase();
      if (!p) continue;
      if (norm === p || norm.startsWith(p)) {
        const base = resolveModelPricing(norm, family);
        return {
          ruleId: `custom:${p}`,
          family,
          exact: true,
          rate: {
            inputPer1M: custom.inputPer1M ?? base.rate.inputPer1M,
            outputPer1M: custom.outputPer1M ?? base.rate.outputPer1M,
            cacheReadPer1M: custom.cacheReadPer1M ?? base.rate.cacheReadPer1M,
            cacheWrite5mPer1M: custom.cacheWrite5mPer1M ?? base.rate.cacheWrite5mPer1M,
            cacheWrite1hPer1M: custom.cacheWrite1hPer1M ?? base.rate.cacheWrite1hPer1M,
          },
        };
      }
    }
  }

  if (norm) {
    for (const rule of MODEL_PRICING_RULES) {
      if (rule.exactPrefixes.some((p) => norm === p || norm.startsWith(p))) {
        return { ruleId: rule.id, family: rule.family, exact: true, rate: rule };
      }
    }
    if (norm.includes("gemini") && norm.includes("flash")) {
      const flashRule = MODEL_PRICING_RULES.find((r) => r.id === "gemini-flash")!;
      return { ruleId: flashRule.id, family: flashRule.family, exact: false, rate: flashRule };
    }
    for (const rule of MODEL_PRICING_RULES) {
      if (rule.fallbackPrefixes?.some((p) => norm.startsWith(p) || norm.includes(p))) {
        return { ruleId: rule.id, family: rule.family, exact: false, rate: rule };
      }
    }
  }

  return {
    ruleId: `family:${family}`,
    family,
    exact: false,
    rate: FAMILY_DEFAULT_RATES[family],
  };
}

export function estimateTokenCostUsd(
  model: string | null | undefined,
  family: Family,
  usage: TokenUsageInput,
  customOverrides?: Readonly<Record<string, Partial<ModelPriceRate>>>,
): TokenCostBreakdown {
  const inputTokens = nonNeg(usage.inputTokens);
  const outputTokens = nonNeg(usage.outputTokens);
  const cacheReadTokens = nonNeg(usage.cacheReadTokens);
  const hasExplicitTiers = usage.cacheWrite5mTokens !== undefined || usage.cacheWrite1hTokens !== undefined;
  const cacheWrite5mTokens = hasExplicitTiers ? nonNeg(usage.cacheWrite5mTokens) : nonNeg(usage.cacheWriteTokens);
  const cacheWrite1hTokens = hasExplicitTiers ? nonNeg(usage.cacheWrite1hTokens) : 0;
  const cacheWriteTokens = Math.max(nonNeg(usage.cacheWriteTokens), cacheWrite5mTokens + cacheWrite1hTokens);
  const effectiveCw5m = hasExplicitTiers
    ? cacheWrite5mTokens + Math.max(0, cacheWriteTokens - cacheWrite5mTokens - cacheWrite1hTokens)
    : cacheWriteTokens;
  const totalTokens = inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens;

  const matched = resolveModelPricing(model, family, customOverrides);
  const r = matched.rate;

  const billableRaw =
    (inputTokens * r.inputPer1M +
      outputTokens * r.outputPer1M +
      cacheReadTokens * r.cacheReadPer1M +
      effectiveCw5m * r.cacheWrite5mPer1M +
      cacheWrite1hTokens * r.cacheWrite1hPer1M) /
    M;

  const uncachedRaw = ((inputTokens + cacheReadTokens + cacheWriteTokens) * r.inputPer1M + outputTokens * r.outputPer1M) / M;

  const billableCostUsd = roundUsd(billableRaw);
  const uncachedCostUsd = roundUsd(uncachedRaw);
  const cacheSavingsUsd = roundUsd(Math.max(0, uncachedRaw - billableRaw));

  return {
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    cacheWrite5mTokens: effectiveCw5m,
    cacheWrite1hTokens,
    totalTokens,
    billableCostUsd,
    uncachedCostUsd,
    cacheSavingsUsd,
    priceMatchedExact: matched.exact,
  };
}
