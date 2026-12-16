import { Icon } from "@getpaseo/plugin/client/ui";
import { useId } from "react";
import {
  isBrandMulticolorIcon,
  providerIconSvg,
  type ProviderIconId,
} from "../shared/provider-icons";
import type { Theme } from "./ui";

export interface ProviderIconProps {
  id: ProviderIconId;
  size?: number;
  color?: string;
  cutoutColor?: string;
  theme?: Theme;
}

/**
 * Renders the official brand mark for a CLI / AI provider via Paseo's native `<Icon>`
 * component so icons scale cleanly on desktop web and React Native mobile.
 */
export function ProviderIcon({ id, size = 16, color, cutoutColor, theme }: ProviderIconProps) {
  const reactUid = useId();
  const cutout = cutoutColor ?? theme?.colors.surface0 ?? "#0f1115";
  const svg = providerIconSvg(id, { cutoutColor: cutout, uid: reactUid });
  const resolvedColor = isBrandMulticolorIcon(id) ? undefined : (color ?? theme?.colors.foreground);

  return <Icon icon={{ svg }} size={size} color={resolvedColor} />;
}
