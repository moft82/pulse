import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { ReactNode } from "react";
import { ActivityIndicator, Pressable, Text, View, type TextStyle } from "react-native";
import type { RoomTone } from "../shared/format";

export type Theme = PluginSurfaceProps["theme"];

export const TABULAR_NUMS: TextStyle = { fontVariant: ["tabular-nums"] };

export function toneColor(theme: Theme, tone: RoomTone | "ok" | "warning" | "danger" | "muted" | "accent"): string {
  const c = theme.colors;
  switch (tone) {
    case "room":
    case "ok":
      return c.statusSuccess;
    case "low":
    case "warning":
      return c.statusWarning;
    case "out":
    case "danger":
      return c.statusDanger;
    case "accent":
      return c.accent;
    case "off":
    case "unknown":
    case "muted":
    default:
      return c.foregroundMuted;
  }
}

export function useText(theme: Theme) {
  const c = theme.colors;
  return {
    title: { color: c.foreground, fontSize: 18, fontWeight: "700" as const },
    heading: { color: c.foreground, fontSize: 14, fontWeight: "700" as const },
    strong: { color: c.foreground, fontSize: 13, fontWeight: "600" as const },
    body: { color: c.foreground, fontSize: 13 },
    muted: { color: c.foregroundMuted, fontSize: 12 },
    small: { color: c.foregroundMuted, fontSize: 11 },
  };
}

export function Dot({ color, size = 8 }: { color: string; size?: number }) {
  return <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: color }} />;
}

export function Badge({
  theme,
  label,
  tone = "muted",
}: {
  theme: Theme;
  label: string;
  tone?: "muted" | "ok" | "warning" | "danger" | "accent";
}) {
  const color = toneColor(theme, tone);
  return (
    <View
      style={{
        paddingHorizontal: 7,
        paddingVertical: 2,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: color,
        backgroundColor: theme.colors.surface0,
      }}
    >
      <Text style={{ color, fontSize: 10, fontWeight: "600" }} numberOfLines={1}>
        {label}
      </Text>
    </View>
  );
}

export function Button({
  theme,
  label,
  icon,
  tone = "secondary",
  size = "medium",
  disabled = false,
  busy = false,
  onPress,
}: {
  theme: Theme;
  label: string;
  icon?: string;
  tone?: "primary" | "secondary" | "danger";
  size?: "small" | "medium";
  disabled?: boolean;
  busy?: boolean;
  onPress(): void;
}) {
  const c = theme.colors;
  const bg = tone === "primary" ? c.accent : tone === "danger" ? c.statusDanger : c.surface2;
  const fg = tone === "primary" ? c.accentForeground : tone === "danger" ? c.accentForeground : c.foreground;
  const padV = size === "small" ? 5 : 8;
  const padH = size === "small" ? 10 : 12;
  const inactive = disabled || busy;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: inactive, busy }}
      disabled={inactive}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        paddingVertical: padV,
        paddingHorizontal: padH,
        borderRadius: 8,
        backgroundColor: bg,
        opacity: inactive ? 0.5 : pressed ? 0.8 : 1,
      })}
    >
      {busy ? (
        <ActivityIndicator size="small" color={fg} />
      ) : icon ? (
        <Icon name={icon} size={size === "small" ? 13 : 14} color={fg} />
      ) : null}
      <Text style={{ color: fg, fontSize: size === "small" ? 12 : 13, fontWeight: "600" }} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
}

export function IconButton({
  theme,
  icon,
  label,
  disabled = false,
  onPress,
}: {
  theme: Theme;
  icon: string;
  label: string;
  disabled?: boolean;
  onPress(): void;
}) {
  return (
    <Pressable
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        padding: 6,
        borderRadius: 6,
        backgroundColor: pressed ? theme.colors.surface2 : "transparent",
        opacity: disabled ? 0.4 : 1,
      })}
    >
      <Icon name={icon} size={15} color={theme.colors.foregroundMuted} />
    </Pressable>
  );
}

export function ProgressBar({
  theme,
  percent,
  color,
  height = 6,
  highlightPercent,
  highlightColor,
}: {
  theme: Theme;
  percent: number;
  color: string;
  height?: number;
  highlightPercent?: number | null;
  highlightColor?: string;
}) {
  const clamped = Math.min(100, Math.max(0, percent));
  if (highlightPercent !== null && highlightPercent !== undefined) {
    const clampedHi = Math.min(clamped, Math.max(0, highlightPercent));
    const rest = Math.max(0, clamped - clampedHi);
    return (
      <View
        style={{
          height,
          borderRadius: height / 2,
          backgroundColor: theme.colors.surface2,
          overflow: "hidden",
          flexDirection: "row",
        }}
      >
        {clampedHi > 0 ? (
          <View
            style={{
              height,
              width: `${clampedHi}%`,
              backgroundColor: highlightColor ?? theme.colors.accent,
            }}
          />
        ) : null}
        {rest > 0 ? (
          <View
            style={{
              height,
              width: `${rest}%`,
              backgroundColor: color,
              opacity: 0.42,
            }}
          />
        ) : null}
      </View>
    );
  }
  return (
    <View style={{ height, borderRadius: height / 2, backgroundColor: theme.colors.surface2, overflow: "hidden" }}>
      <View style={{ height, width: `${clamped}%`, borderRadius: height / 2, backgroundColor: color }} />
    </View>
  );
}

export function Card({ theme, children, padding = 14 }: { theme: Theme; children: ReactNode; padding?: number }) {
  return (
    <View
      style={{
        borderRadius: 12,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
        padding,
        gap: 10,
      }}
    >
      {children}
    </View>
  );
}

/** Compact 7-day usage sparkline rendered purely with React Native Views (mobile-safe). */
export function Sparkline({
  theme,
  points,
  height = 20,
}: {
  theme: Theme;
  points: ReadonlyArray<number | null>;
  height?: number;
}) {
  if (!points.some((p) => p !== null)) return null;
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 1.5, height }}>
      {points.map((value, idx) => {
        const pct = value === null ? 0 : Math.min(100, Math.max(8, value));
        const barColor =
          value === null
            ? theme.colors.surface2
            : value >= 90
              ? theme.colors.statusDanger
              : value >= 70
                ? theme.colors.statusWarning
                : theme.colors.accent;
        return (
          <View
            key={idx}
            style={{
              flex: 1,
              height: value === null ? 2 : Math.max(2, Math.round((pct / 100) * height)),
              borderRadius: 1,
              backgroundColor: barColor,
              opacity: value === null ? 0.35 : 0.9,
            }}
          />
        );
      })}
    </View>
  );
}

/** Segmented multi-option selector matching Paseo's native quiet tab bar style. */
export function SegmentedTabs<Id extends string>({
  theme,
  options,
  value,
  disabled = false,
  variant = "accent",
  onChange,
}: {
  theme: Theme;
  options: ReadonlyArray<{ id: Id; label: string; icon?: string; count?: number }>;
  value: Id;
  disabled?: boolean;
  variant?: "accent" | "subtle";
  onChange(id: Id): void;
}) {
  const c = theme.colors;
  return (
    <View
      accessibilityRole="tablist"
      style={{
        flexDirection: "row",
        flexWrap: "wrap",
        gap: 3,
        padding: 3,
        borderRadius: 10,
        backgroundColor: variant === "subtle" ? c.surface1 : c.surface0,
        borderWidth: 1,
        borderColor: c.border,
        alignSelf: "flex-start",
      }}
    >
      {options.map((opt) => {
        const selected = opt.id === value;
        const activeBg = variant === "subtle" ? c.surface2 : c.accent;
        const activeFg = variant === "subtle" ? c.foreground : c.accentForeground;
        const fg = selected ? activeFg : c.foregroundMuted;
        return (
          <Pressable
            key={opt.id}
            accessibilityRole="tab"
            accessibilityState={{ selected, disabled }}
            disabled={disabled}
            onPress={() => {
              if (!selected) onChange(opt.id);
            }}
            style={({ pressed }) => ({
              flexDirection: "row",
              alignItems: "center",
              gap: 5,
              paddingHorizontal: 11,
              paddingVertical: 6,
              borderRadius: 7,
              backgroundColor: selected ? activeBg : "transparent",
              opacity: disabled ? 0.45 : pressed ? 0.75 : 1,
            })}
          >
            {opt.icon ? <Icon name={opt.icon} size={13} color={fg} /> : null}
            <Text
              style={{
                color: fg,
                fontSize: 12,
                fontWeight: selected ? "600" : "500",
              }}
              numberOfLines={1}
            >
              {opt.label}
            </Text>
            {typeof opt.count === "number" && opt.count > 0 ? (
              <Text
                style={[
                  TABULAR_NUMS,
                  {
                    color: selected && variant === "accent" ? c.accentForeground : c.foregroundMuted,
                    fontSize: 11,
                    fontWeight: "600",
                    opacity: selected && variant === "accent" ? 0.9 : 0.85,
                  },
                ]}
              >
                {opt.count}
              </Text>
            ) : null}
          </Pressable>
        );
      })}
    </View>
  );
}

export function Checkbox({
  theme,
  checked,
  disabled = false,
  accessibilityLabel,
  onToggle,
}: {
  theme: Theme;
  checked: boolean;
  disabled?: boolean;
  accessibilityLabel?: string;
  onToggle(next: boolean): void;
}) {
  const c = theme.colors;
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ checked, disabled }}
      hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
      disabled={disabled}
      onPress={() => onToggle(!checked)}
      style={({ pressed }) => ({
        opacity: disabled ? 0.45 : pressed ? 0.75 : 1,
      })}
    >
      <View
        style={{
          width: 18,
          height: 18,
          borderRadius: 5,
          borderWidth: 1.5,
          alignItems: "center",
          justifyContent: "center",
          borderColor: checked ? c.accent : c.border,
          backgroundColor: checked ? c.accent : c.surface0,
        }}
      >
        {checked ? <Icon name="Check" size={12} color={c.accentForeground} /> : null}
      </View>
    </Pressable>
  );
}

/** Consistent right-aligned modal footer row. */
export function ModalFooter({ children }: { children: ReactNode }) {
  return (
    <View style={{ flexDirection: "row", justifyContent: "flex-end", alignItems: "center", gap: 8, flexWrap: "wrap", paddingTop: 4 }}>
      {children}
    </View>
  );
}
