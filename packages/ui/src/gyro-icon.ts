import { createElement, forwardRef } from "react";
import {
  createLucideIcon as createBaseIcon,
  type LucideIcon,
  type LucideProps,
} from "lucide-react";

type IconNode = Parameters<typeof createBaseIcon>[1];

// Group the common desktop glyphs into four sizes. Preserve tiny badges,
// illustrations, and explicit CSS lengths supplied by the caller.
function chromeIconSize(size: LucideProps["size"]) {
  const value = Number(size);
  if (!Number.isFinite(value) || value < 11 || value > 20) return undefined;
  if (value <= 12) return 14;
  if (value <= 14) return 16;
  if (value <= 16) return 18;
  return 20;
}

const STROKE_SCALE = 1.1;
const DEFAULT_STROKE_WIDTH = 2;

function opticalStrokeWidth(strokeWidth: LucideProps["strokeWidth"]): LucideProps["strokeWidth"] {
  const value = Number(strokeWidth ?? DEFAULT_STROKE_WIDTH);
  if (!Number.isFinite(value)) return strokeWidth;
  return Math.round(value * STROKE_SCALE * 100) / 100;
}

export function createGyroIcon(iconName: string, iconNode: IconNode): LucideIcon {
  const BaseIcon = createBaseIcon(iconName, iconNode);
  const GyroIcon = forwardRef<SVGSVGElement, Omit<LucideProps, "ref">>(
    ({ size = 24, strokeWidth, ...props }, ref) => {
      const step = chromeIconSize(size);
      const svgProps = {
        ...props,
        ref,
        size: step ?? size,
        "data-gyro-icon-step":
          props.width == null && props.height == null && !props.absoluteStrokeWidth
            ? step
            : undefined,
        strokeWidth: opticalStrokeWidth(strokeWidth),
      };
      return createElement(BaseIcon, svgProps);
    },
  );
  GyroIcon.displayName = iconName;
  return GyroIcon;
}
