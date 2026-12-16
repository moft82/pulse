import { z } from "zod";

export const MachineQuotaBasisSchema = z.enum([
  "none",
  "synced_devices",
  "gateway_share",
  "tracked_delta",
  "local_only",
]);
export type MachineQuotaBasis = z.infer<typeof MachineQuotaBasisSchema>;

export const MachineWindowQuotaSchema = z.object({
  usedPercent: z.number().min(0).max(100).nullable().default(null),
  shareOfUsedPct: z.number().min(0).max(100).nullable().default(null),
  isPartialSinceTracking: z.boolean().default(false),
  baselinePercent: z.number().min(0).max(100).default(0),
  basis: MachineQuotaBasisSchema,
  localWallClockMs: z.number().nonnegative().default(0),
  localActiveTurnMs: z.number().nonnegative().default(0),
  localTurnCount: z.number().int().nonnegative().default(0),
  localActualTokens: z.number().nonnegative().default(0),
  localTotalTokens: z.number().nonnegative().default(0),
  localEstimatedCostUsd: z.number().nonnegative().default(0),
});
export type MachineWindowQuota = z.infer<typeof MachineWindowQuotaSchema>;
