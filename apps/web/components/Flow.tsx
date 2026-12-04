"use client";
// Adapted from kshv-taste assets/flow.tsx (MIT): the blur digit roll, with the
// Tailwind classes replaced by plain CSS (.flow, .flow-col, .flow-glyph).
//
// A digit that changes slides out blurring while the next slides in and settles
// with a soft give, in the direction the number moved. Columns are keyed from the
// right, so the units stay the units, and a column that comes or goes opens or
// closes its own width instead of snapping. Reduced motion swaps instantly.
import { AnimatePresence, motion, useReducedMotion, type Transition, type Variants } from "motion/react";
import { useState } from "react";

const swap: Variants = {
  enter: (d: number) => ({ y: `${d * 0.42}em`, opacity: 0, filter: "blur(7px)", scale: 0.92 }),
  rest: { y: "0em", opacity: 1, filter: "blur(0px)", scale: 1 },
  leave: (d: number) => ({ y: `${-d * 0.42}em`, opacity: 0, filter: "blur(7px)", scale: 0.92 }),
};
const settle: Transition = { type: "spring", duration: 0.42, bounce: 0 };
const still: Transition = { duration: 0 };

export function Flow({
  value,
  format = String,
  className,
  label,
}: {
  value: number;
  format?: (v: number) => string;
  className?: string;
  /** Accessible text; defaults to the formatted value. */
  label?: string;
}) {
  const reduce = !!useReducedMotion();
  const [seen, setSeen] = useState({ value, dir: 1 });
  if (seen.value !== value) setSeen({ value, dir: value > seen.value ? 1 : -1 });
  const dir = seen.dir;
  const t = reduce ? still : settle;
  const text = format(value);
  const chars = text.split("");

  return (
    <span className={`flow ${className ?? ""}`} role="img" aria-label={label ?? text}>
      <AnimatePresence initial={false}>
        {chars.map((ch, i) => {
          const place = chars.length - i;
          const digit = /\d/.test(ch);
          return (
            <motion.span
              key={`${digit ? "d" : "s"}${place}`}
              className="flow-col"
              aria-hidden="true"
              initial={{ width: 0, opacity: 0 }}
              animate={{ width: "auto", opacity: 1 }}
              exit={{ width: 0, opacity: 0 }}
              transition={t}
            >
              {digit ? (
                <AnimatePresence initial={false} custom={dir}>
                  <motion.span key={ch} custom={dir} variants={swap} initial="enter" animate="rest" exit="leave" transition={t} className="flow-glyph">
                    {ch}
                  </motion.span>
                </AnimatePresence>
              ) : (
                <span className="flow-glyph">{ch}</span>
              )}
            </motion.span>
          );
        })}
      </AnimatePresence>
    </span>
  );
}

/** Dollar amount from a decimal string, rolled. Negative values use a true minus. */
export function Money({ value, dp, className }: { value: string; dp: number; className?: string }) {
  const n = Number(value);
  return <Flow value={n} className={className} format={(v) => `${v < 0 ? "−" : ""}$${Math.abs(v).toFixed(dp)}`} />;
}

/** Probability (0–1 decimal string) as a rolled percentage. */
export function Percent({ value, className }: { value: string; className?: string }) {
  const n = Number(value) * 100;
  return <Flow value={n} className={className} format={(v) => `${Number.isInteger(Math.round(v * 10) / 10) ? Math.round(v) : v.toFixed(1)}%`} />;
}
