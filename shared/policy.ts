export type Family = "claude" | "codex" | "agy" | "grok";

export type RefreshPolicy = "automatic" | "manual";

export interface FamilyPolicy {
  /** Whether users may register additional profiles/accounts beyond the main CLI login. */
  readonly supportsMultiAccount: boolean;
  /** Whether new agents may automatically load-balance across accounts of this family. */
  readonly supportsBalancing: boolean;
  /** Whether an exhausted account may automatically fail over to another account of the SAME family. */
  readonly supportsSameFamilyFailover: boolean;
  /** Whether an exhausted session may fork to another provider family (cross-vendor handoff). */
  readonly supportsCrossProviderFork: boolean;
  /** Whether project folders can pin a dedicated account of this family. */
  readonly supportsFolderPinning: boolean;
  /** Whether accounts of this family can be polled automatically or only on explicit user refresh. */
  readonly refreshPolicy: RefreshPolicy;
  /** Short policy explanation shown in the UI when a feature is restricted by vendor ToS/AUP. */
  readonly policyNote: string | null;
}

/**
 * Single source of truth for vendor ToS/AUP compliance and technical guardrails.
 *
 * - `claude` & `codex`: full multi-account routing, balancing, and same-family failover.
 * - `agy` (Google Antigravity): Google Antigravity ToS forbids multi-account cycling/pooling and
 *   OAuth token extraction, and `agy` binds to a single OS keychain key. Google CLI maintainers
 *   also ask callers to run `agy -p /usage` only on explicit user request (`refreshPolicy: "manual"`).
 * - `grok` (xAI Grok): xAI AUP forbids automated consumer-account cycling to bypass limits, while
 *   explicit context separation (e.g. personal vs. client/team via `GROK_HOME`) is allowed.
 */
export const FAMILY_POLICY: Record<Family, FamilyPolicy> = {
  claude: {
    supportsMultiAccount: true,
    supportsBalancing: true,
    supportsSameFamilyFailover: true,
    supportsCrossProviderFork: true,
    supportsFolderPinning: true,
    refreshPolicy: "automatic",
    policyNote: null,
  },
  codex: {
    supportsMultiAccount: true,
    supportsBalancing: true,
    supportsSameFamilyFailover: true,
    supportsCrossProviderFork: true,
    supportsFolderPinning: true,
    refreshPolicy: "automatic",
    policyNote: null,
  },
  agy: {
    supportsMultiAccount: false,
    supportsBalancing: false,
    supportsSameFamilyFailover: false,
    supportsCrossProviderFork: true,
    supportsFolderPinning: false,
    refreshPolicy: "manual",
    policyNote: "Single official login & manual usage refresh only (Google Antigravity policy).",
  },
  grok: {
    supportsMultiAccount: true,
    supportsBalancing: false,
    supportsSameFamilyFailover: false,
    supportsCrossProviderFork: true,
    supportsFolderPinning: true,
    refreshPolicy: "automatic",
    policyNote: "Context separation via GROK_HOME only; automatic cycling/failover disabled (xAI policy).",
  },
};

export function policyOf(family: Family): FamilyPolicy {
  return FAMILY_POLICY[family];
}
