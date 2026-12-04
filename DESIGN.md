# Design

The web app (`apps/web`) follows **Keshav's house style** from the kshv-taste skill, chosen on 2026-12-03.

- **Ink:** graphite `#1b1c1f` for the primary button and the switch knob, never `#000`. Text uses the cool ink scale (`#0b0b0d`, `#3f3f46`, `#71717a`, `#a1a1aa`), with dark-mode values for each.
- **Type:** Allo (`allo-font`, OFL-1.1). Headings are semibold with negative tracking. Body is 14.5px with 1.5 leading. Numbers are always `tabular-nums`.
- **Icons:** Nucleo `nucleo-ui-essential-fill-duo-18`, 16px, beside their label and never in a tile. Each icon shows what its label means and has its own hue.
- **Colour:**
  - One accent, cobalt `oklch(0.53 0.2 260)`, used for focus rings and links.
  - Green and red are only for values whose meaning is good or bad, such as an edge after fees. Amber means time-sensitive (a stale quote).
  - YES and NO themselves are not coloured, because neither is "good".
- **Surfaces:** a plain page background. Cards have a 16px radius and a hairline ring plus one soft shadow, never a border. Wells use `#f4f4f5`.
- **Motion:**
  - Changing numbers roll their digits (`components/Flow.tsx`).
  - CSS transitions use a critically damped spring baked into `linear()`, with no bounce on controls.
  - Reduced motion is respected.
- **Copy:** outcome first, sentence case, specific numbers, no em dashes, no exclamation marks. Buttons name the action they take.
