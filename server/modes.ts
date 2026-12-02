const TIERS = ["planning", "safe", "moderate", "dangerous"] as const;

export interface ModeInfo {
  id: string;
  label?: string;
  colorTier?: string | null;
}

function tierOf(mode: ModeInfo | undefined): number {
  return mode?.colorTier ? TIERS.indexOf(mode.colorTier as (typeof TIERS)[number]) : -1;
}

export function equivalentMode(
  sourceModes: readonly ModeInfo[],
  sourceModeId: string | null | undefined,
  targetModes: readonly ModeInfo[],
): string | null {
  const ceiling = tierOf(sourceModes.find((mode) => mode.id === sourceModeId));
  if (ceiling < 0) return null;
  let best: { id: string; tier: number } | null = null;
  for (const mode of targetModes) {
    const tier = tierOf(mode);
    if (tier < 0 || tier > ceiling) continue;
    if (!best || tier > best.tier) best = { id: mode.id, tier };
  }
  return best?.id ?? null;
}
