import {
  IconArrowDoorOut3FillDuo18,
  IconChevronLeftFillDuo18,
  IconMagnifierFillDuo18,
  IconRefresh2FillDuo18,
  IconStopwatchFillDuo18,
  IconTriangleWarningFillDuo18,
  IconXmarkFillDuo18,
} from "nucleo-ui-essential-fill-duo-18";

/**
 * Nucleo duotone icons (house style). Each depicts its label; each carries its
 * own hue, never a tile. The second layer is already at 40% opacity.
 */
const ICONS = {
  back: { C: IconChevronLeftFillDuo18, hue: "currentColor" },
  signOut: { C: IconArrowDoorOut3FillDuo18, hue: "currentColor" },
  search: { C: IconMagnifierFillDuo18, hue: "var(--hue-blue)" },
  refresh: { C: IconRefresh2FillDuo18, hue: "currentColor" },
  stale: { C: IconStopwatchFillDuo18, hue: "var(--urgent)" },
  warning: { C: IconTriangleWarningFillDuo18, hue: "var(--hue-red)" },
  clear: { C: IconXmarkFillDuo18, hue: "currentColor" },
} as const;

export type IconName = keyof typeof ICONS;

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  const { C, hue } = ICONS[name];
  return (
    <span aria-hidden="true" style={{ color: hue, display: "inline-flex", flex: "none" }}>
      <C width={size} height={size} />
    </span>
  );
}
