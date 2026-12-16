import { z } from "zod";
import { FamilySchema } from "./model";

export const TurnOutcomeSchema = z.enum(["completed", "failed", "canceled", "interrupted"]);
export type TurnOutcome = z.infer<typeof TurnOutcomeSchema>;

export const TurnRecordSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  projectName: z.string(),
  projectRoot: z.string(),
  repoKey: z.string().optional(),
  workspaceId: z.string().nullable(),
  agentId: z.string(),
  provider: z.string(),
  family: FamilySchema,
  model: z.string().nullable().default(null),
  accountId: z.string().nullable(),
  accountLabel: z.string().nullable(),
  accountKey: z.string().optional(),
  deviceId: z.string().optional(),
  deviceLabel: z.string().optional(),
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
  errorMessage: z.string().max(400).optional(),
});
export type TurnRecord = z.infer<typeof TurnRecordSchema>;

export const EditorActivityRecordSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  projectName: z.string(),
  projectRoot: z.string(),
  repoKey: z.string().optional(),
  deviceId: z.string().optional(),
  editor: z.string().default("vscode"),
  language: z.string().default("plaintext"),
  startedAtMs: z.number().int().nonnegative(),
  endedAtMs: z.number().int().nonnegative(),
  durationMs: z.number().int().nonnegative(),
  eventCount: z.number().int().nonnegative().default(1),
});
export type EditorActivityRecord = z.infer<typeof EditorActivityRecordSchema>;

export const LanguageCodingSliceSchema = z.object({
  language: z.string(),
  codingMs: z.number().nonnegative(),
  eventCount: z.number().int().nonnegative(),
});
export type LanguageCodingSlice = z.infer<typeof LanguageCodingSliceSchema>;

export const TimeRangePresetSchema = z.enum(["today", "week", "7d", "30d", "month", "all", "custom"]);
export type TimeRangePreset = z.infer<typeof TimeRangePresetSchema>;

export const TimeFilterSchema = z.object({
  preset: TimeRangePresetSchema.default("7d"),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  projectId: z.string().optional(),
  groupId: z.string().optional(),
  family: FamilySchema.optional(),
  accountId: z.string().optional(),
  includeBackground: z.boolean().optional(),
});
export type TimeFilter = z.infer<typeof TimeFilterSchema>;

export const AccountTimeSliceSchema = z.object({
  accountId: z.string().nullable(),
  accountLabel: z.string(),
  family: FamilySchema,
  activeTurnMs: z.number().nonnegative(),
  wallClockMs: z.number().nonnegative(),
  turnCount: z.number().int().nonnegative(),
  actualTokens: z.number().nonnegative().optional(),
  cachedTokens: z.number().nonnegative().optional(),
  totalTokens: z.number().nonnegative().default(0),
  estimatedCostUsd: z.number().nonnegative().default(0),
});
export type AccountTimeSlice = z.infer<typeof AccountTimeSliceSchema>;

export const ModelTimeSliceSchema = z.object({
  model: z.string(),
  family: FamilySchema,
  activeTurnMs: z.number().nonnegative(),
  wallClockMs: z.number().nonnegative(),
  turnCount: z.number().int().nonnegative(),
  failedTurnCount: z.number().int().nonnegative().default(0),
  wastedTurnMs: z.number().nonnegative().default(0),
  avgTurnMs: z.number().nonnegative().default(0),
  successRatePct: z.number().min(0).max(100).default(100),
  inputTokens: z.number().nonnegative().default(0),
  outputTokens: z.number().nonnegative().default(0),
  cacheReadTokens: z.number().nonnegative().default(0),
  cacheWriteTokens: z.number().nonnegative().default(0),
  actualTokens: z.number().nonnegative().optional(),
  cachedTokens: z.number().nonnegative().optional(),
  totalTokens: z.number().nonnegative().default(0),
  estimatedCostUsd: z.number().nonnegative().default(0),
  cacheSavingsUsd: z.number().nonnegative().default(0),
});
export type ModelTimeSlice = z.infer<typeof ModelTimeSliceSchema>;

export const DayTimeSliceSchema = z.object({
  date: z.string(),
  activeTurnMs: z.number().nonnegative(),
  wallClockMs: z.number().nonnegative(),
  turnCount: z.number().int().nonnegative(),
  codingMs: z.number().nonnegative().default(0),
  totalWorkMs: z.number().nonnegative().default(0),
  actualTokens: z.number().nonnegative().optional(),
  cachedTokens: z.number().nonnegative().optional(),
  totalTokens: z.number().nonnegative().default(0),
  estimatedCostUsd: z.number().nonnegative().default(0),
});
export type DayTimeSlice = z.infer<typeof DayTimeSliceSchema>;

export const HourTimeSliceSchema = z.object({
  hour: z.number().int().min(0).max(23),
  activeTurnMs: z.number().nonnegative(),
  wallClockMs: z.number().nonnegative(),
  turnCount: z.number().int().nonnegative(),
  actualTokens: z.number().nonnegative().default(0),
  cachedTokens: z.number().nonnegative().default(0),
  totalTokens: z.number().nonnegative().default(0),
  estimatedCostUsd: z.number().nonnegative().default(0),
});
export type HourTimeSlice = z.infer<typeof HourTimeSliceSchema>;

export const RecentHourTimeSliceSchema = HourTimeSliceSchema.extend({
  hourKey: z.string(),
  date: z.string(),
});
export type RecentHourTimeSlice = z.infer<typeof RecentHourTimeSliceSchema>;

export const ProjectTimeBreakdownSchema = z.object({
  projectId: z.string(),
  projectName: z.string(),
  projectRoot: z.string(),
  groupId: z.string().nullable().default(null),
  groupName: z.string().nullable().default(null),
  activeTurnMs: z.number().nonnegative(),
  wallClockMs: z.number().nonnegative(),
  codingMs: z.number().nonnegative().default(0),
  totalWorkMs: z.number().nonnegative().default(0),
  wastedTurnMs: z.number().nonnegative().default(0),
  turnCount: z.number().int().nonnegative(),
  failedTurnCount: z.number().int().nonnegative(),
  avgTurnMs: z.number().nonnegative().default(0),
  lastActiveAt: z.string().nullable(),
  inputTokens: z.number().nonnegative().default(0),
  outputTokens: z.number().nonnegative().default(0),
  cacheReadTokens: z.number().nonnegative().default(0),
  cacheWriteTokens: z.number().nonnegative().default(0),
  actualTokens: z.number().nonnegative().optional(),
  cachedTokens: z.number().nonnegative().optional(),
  totalTokens: z.number().nonnegative().default(0),
  estimatedCostUsd: z.number().nonnegative().default(0),
  cacheSavingsUsd: z.number().nonnegative().default(0),
  byAccount: z.array(AccountTimeSliceSchema),
  byModel: z.array(ModelTimeSliceSchema).default([]),
  byDay: z.array(DayTimeSliceSchema),
});
export type ProjectTimeBreakdown = z.infer<typeof ProjectTimeBreakdownSchema>;

export const GroupTimeBreakdownSchema = z.object({
  groupId: z.string(),
  groupName: z.string(),
  projectCount: z.number().int().nonnegative(),
  projectNames: z.array(z.string()),
  activeTurnMs: z.number().nonnegative(),
  wallClockMs: z.number().nonnegative(),
  wastedTurnMs: z.number().nonnegative().default(0),
  turnCount: z.number().int().nonnegative(),
  failedTurnCount: z.number().int().nonnegative(),
  actualTokens: z.number().nonnegative().optional(),
  cachedTokens: z.number().nonnegative().optional(),
  totalTokens: z.number().nonnegative().default(0),
  estimatedCostUsd: z.number().nonnegative().default(0),
});
export type GroupTimeBreakdown = z.infer<typeof GroupTimeBreakdownSchema>;

export const TimeReportSchema = z.object({
  generatedAt: z.string(),
  timeZone: z.string(),
  range: z.object({
    preset: TimeRangePresetSchema,
    from: z.string().nullable(),
    to: z.string().nullable(),
    periodDays: z.number().positive().default(1),
  }),
  totals: z.object({
    activeTurnMs: z.number().nonnegative(),
    wallClockMs: z.number().nonnegative(),
    codingMs: z.number().nonnegative().default(0),
    totalWorkMs: z.number().nonnegative().default(0),
    codingEventCount: z.number().int().nonnegative().default(0),
    wastedTurnMs: z.number().nonnegative().default(0),
    turnCount: z.number().int().nonnegative(),
    failedTurnCount: z.number().int().nonnegative(),
    avgTurnMs: z.number().nonnegative().default(0),
    projectCount: z.number().int().nonnegative(),
    inFlightCount: z.number().int().nonnegative(),
    inputTokens: z.number().nonnegative().default(0),
    outputTokens: z.number().nonnegative().default(0),
    cacheReadTokens: z.number().nonnegative().default(0),
    cacheWriteTokens: z.number().nonnegative().default(0),
    actualTokens: z.number().nonnegative().optional(),
    cachedTokens: z.number().nonnegative().optional(),
    totalTokens: z.number().nonnegative().default(0),
    estimatedCostUsd: z.number().nonnegative().default(0),
    cacheSavingsUsd: z.number().nonnegative().default(0),
  }),
  groups: z.array(GroupTimeBreakdownSchema).default([]),
  projects: z.array(ProjectTimeBreakdownSchema),
  byDay: z.array(DayTimeSliceSchema),
  byHour: z.array(HourTimeSliceSchema).optional(),
  recentHours: z.array(RecentHourTimeSliceSchema).optional(),
  byFamily: z.array(
    z.object({
      family: FamilySchema,
      activeTurnMs: z.number().nonnegative(),
      wallClockMs: z.number().nonnegative(),
      turnCount: z.number().int().nonnegative(),
      actualTokens: z.number().nonnegative().optional(),
      cachedTokens: z.number().nonnegative().optional(),
      totalTokens: z.number().nonnegative().default(0),
      estimatedCostUsd: z.number().nonnegative().default(0),
    }),
  ),
  byModel: z.array(ModelTimeSliceSchema).default([]),
  byLanguage: z.array(LanguageCodingSliceSchema).default([]),
});
export type TimeReport = z.infer<typeof TimeReportSchema>;

export const TimeExportFormatSchema = z.enum(["csv", "json", "markdown"]);
export type TimeExportFormat = z.infer<typeof TimeExportFormatSchema>;

export const TimeExportGranularitySchema = z.enum(["summary", "raw"]);
export type TimeExportGranularity = z.infer<typeof TimeExportGranularitySchema>;

export const TimeExportResultSchema = z.object({
  filename: z.string(),
  mimeType: z.string(),
  content: z.string(),
  savedPath: z.string().nullable(),
  rowCount: z.number().int().nonnegative(),
});
export type TimeExportResult = z.infer<typeof TimeExportResultSchema>;

/** Computes actual (non-cached) and cached token counts cleanly from a turn or slice record. */
export function computeTurnTokens(rec: {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  cacheWrite5mTokens?: number;
  cacheWrite1hTokens?: number;
  totalTokens?: number;
}): {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  actualTokens: number;
  cachedTokens: number;
  totalTokens: number;
} {
  const inputTokens = Math.max(0, rec.inputTokens ?? 0);
  const outputTokens = Math.max(0, rec.outputTokens ?? 0);
  const cacheReadTokens = Math.max(0, rec.cacheReadTokens ?? 0);
  const cacheWriteTokens = Math.max(
    0,
    rec.cacheWriteTokens ?? ((rec.cacheWrite5mTokens ?? 0) + (rec.cacheWrite1hTokens ?? 0)),
  );
  const cachedTokens = cacheReadTokens + cacheWriteTokens;
  const hasDetailed = inputTokens > 0 || outputTokens > 0 || cachedTokens > 0;
  const totalTokens = Math.max(rec.totalTokens ?? 0, inputTokens + outputTokens + cachedTokens);
  const actualTokens = hasDetailed ? inputTokens + outputTokens : Math.max(0, totalTokens - cachedTokens);
  return {
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    actualTokens,
    cachedTokens,
    totalTokens,
  };
}

export function sliceActualTokens(slice: {
  actualTokens?: number;
  cachedTokens?: number;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  totalTokens?: number;
}): number {
  if (typeof slice.actualTokens === "number") return slice.actualTokens;
  if (typeof slice.inputTokens === "number" || typeof slice.outputTokens === "number") {
    return (slice.inputTokens ?? 0) + (slice.outputTokens ?? 0);
  }
  const cached = typeof slice.cachedTokens === "number"
    ? slice.cachedTokens
    : (slice.cacheReadTokens ?? 0) + (slice.cacheWriteTokens ?? 0);
  return Math.max(0, (slice.totalTokens ?? 0) - cached);
}

export function sliceCachedTokens(slice: {
  cachedTokens?: number;
  actualTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  totalTokens?: number;
}): number {
  if (typeof slice.cachedTokens === "number") return slice.cachedTokens;
  if (typeof slice.cacheReadTokens === "number" || typeof slice.cacheWriteTokens === "number") {
    return (slice.cacheReadTokens ?? 0) + (slice.cacheWriteTokens ?? 0);
  }
  if (typeof slice.actualTokens === "number") {
    return Math.max(0, (slice.totalTokens ?? 0) - slice.actualTokens);
  }
  return 0;
}
