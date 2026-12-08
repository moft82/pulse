import { z } from "zod";
import type { UsageWindow } from "./model";

const AgyUsageResponseSchema = z.object({
  status: z.string(),
  error: z.string().optional(),
  response: z.string().optional(),
  command: z
    .object({
      name: z.literal("usage"),
      data: z.object({
        groups: z.array(
          z.object({
            name: z.string(),
            buckets: z.array(
              z.object({
                id: z.string().min(1),
                name: z.string(),
                window: z.string(),
                remaining_fraction: z.number().min(0).max(1).nullish(),
                reset_time: z.string().nullish(),
                disabled: z.boolean().optional(),
              }),
            ),
          }),
        ),
      }),
    })
    .optional(),
});

const LegacyWindowsFallbackSchema = z.object({
  windows: z.array(
    z.object({
      id: z.string().optional(),
      label: z.string().optional(),
      usedPercent: z.number().min(0).max(100),
      resetsAt: z.string().nullish(),
    }),
  ),
});

function formatGroupLabel(name: string): string {
  return name
    .trim()
    .replace(/(?:^|\s+)models$/i, "")
    .trim();
}

function formatWindowLabel(name: string, window: string): string {
  if (window.trim().toLowerCase() === "5h") return "5-hour";
  if (window.trim().toLowerCase() === "weekly") return "Weekly";
  return name.trim().replace(/(?:\s+Limit)?\s+Remaining$/i, "");
}

function parseResetTime(value: string | null | undefined): string | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  // Treat Unix epoch zero (e.g. "1970-01-01T00:00:00Z" returned for 100% full buckets) as null.
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return new Date(parsed).toISOString();
}

/** Parses `agy -p /usage --output-format json` stdout into Paseo usage windows. */
export function parseAgyUsageJson(raw: string): { windows: UsageWindow[]; error: string | null; apiKeyMode?: boolean } {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end < start) {
    return { windows: [], error: "agy returned non-JSON usage output." };
  }
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw.slice(start, end + 1));
  } catch {
    return { windows: [], error: "Could not parse agy usage JSON." };
  }

  const parsed = AgyUsageResponseSchema.safeParse(parsedJson);
  if (!parsed.success) {
    const legacy = LegacyWindowsFallbackSchema.safeParse(parsedJson);
    if (legacy.success) {
      const windows: UsageWindow[] = legacy.data.windows.map((w, idx) => ({
        id: w.id?.trim() || `win-${idx}`,
        label: w.label?.trim() || `Quota ${idx + 1}`,
        usedPercent: Math.round(Math.min(100, Math.max(0, w.usedPercent)) * 10) / 10,
        resetsAt: parseResetTime(w.resetsAt),
      }));
      if (windows.length === 0) {
        return { windows: [], error: "No active Antigravity quota windows reported." };
      }
      return { windows, error: null };
    }
    return { windows: [], error: "Unexpected agy usage response shape." };
  }

  const data = parsed.data;
  if (data.status !== "SUCCESS") {
    const message = data.error || data.response || `agy usage returned ${data.status}`;
    if (/GEMINI_API_KEY|api[ _-]?key/i.test(message)) {
      return {
        windows: [],
        error: "Antigravity reports quota only for Google sign-in (API key billing has no subscription quota).",
        apiKeyMode: true,
      };
    }
    return { windows: [], error: message };
  }
  if (!data.command) return { windows: [], error: "agy did not return usage data." };

  const groups = data.command.data.groups;
  const includeGroup = groups.length > 1;
  const windows: UsageWindow[] = [];
  for (const group of groups) {
    const groupLabel = formatGroupLabel(group.name);
    for (const bucket of group.buckets) {
      if (bucket.disabled || bucket.remaining_fraction == null) continue;
      const usedPercent = Math.round(Math.min(100, Math.max(0, (1 - bucket.remaining_fraction) * 100)) * 10) / 10;
      const label = [includeGroup ? groupLabel : null, formatWindowLabel(bucket.name, bucket.window)].filter(Boolean).join(" · ");
      windows.push({
        id: bucket.id,
        label,
        usedPercent,
        resetsAt: parseResetTime(bucket.reset_time),
      });
    }
  }
  if (windows.length === 0) return { windows: [], error: "No active Antigravity quota windows reported." };
  return { windows, error: null };
}
