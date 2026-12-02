import { z } from "zod";
import { FamilySchema } from "./model";

export const SWITCH_ROW_KIND = "paseo-pulse-switch";
export const SWITCH_ROW_VERSION = 1;

export const SwitchRowSchema = z.object({
  family: FamilySchema,
  from: z.string().nullable(),
  to: z.string(),
  reason: z.enum([
    "limit",
    "early",
    "signed_out",
    "manual",
    "default",
    "folder",
    "removed",
    "disabled",
    "enabled",
    "exhausted",
    "policy_blocked",
  ]),
  resetsAt: z.string().nullable(),
  continued: z.boolean(),
  continuedIn: z.object({ agentId: z.string(), title: z.string() }).nullable().default(null),
  toFamily: z.string().nullable().default(null),
  outcome: z.enum(["switched", "pending", "continued", "stayed", "reset"]).default("switched"),
  detail: z.string().nullable().default(null),
  at: z.string(),
});
export type SwitchRow = z.infer<typeof SwitchRowSchema>;
