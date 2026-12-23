// "Today on Omni": the few markets that stand out in the latest snapshot. Pure
// selection from numbers already in latest.json; no score and no signal.

import { venueMedian } from "./snapshot.ts";
import type { MarketRow } from "./types.ts";

export interface Highlight {
  tk: string;
  name: string;
  value: number;
}
export interface Highlights {
  up: Highlight[]; // 24 h price change
  down: Highlight[];
  oi: Highlight[]; // 24 h growth of open interest
  gap: Highlight[]; // Omni funding minus the other venues' median, annualized
}

/** Thin markets move on a single trade, so only markets with this much 24 h volume count. */
export const HL_MIN_VOL = 1_000_000;
/** Open interest now, and 24 h ago: growth off a tiny base is noise. */
export const HL_MIN_OI = 1_000_000;
export const HL_MIN_OI_BEFORE = 250_000;

export function highlights(markets: MarketRow[], top = 3): Highlights {
  const liquid = markets.filter((m) => (m.vol ?? 0) >= HL_MIN_VOL);
  const pick = (f: (m: MarketRow) => number | null | undefined, keep: (v: number) => boolean, by: (v: number) => number): Highlight[] =>
    liquid
      .map((m) => ({ tk: m.tk, name: m.name, value: f(m) }))
      .filter((h): h is Highlight => typeof h.value === "number" && Number.isFinite(h.value) && keep(h.value))
      .sort((a, b) => by(b.value) - by(a.value) || a.tk.localeCompare(b.tk))
      .slice(0, top);
  return {
    up: pick((m) => m.d24?.mark, (v) => v > 0, (v) => v),
    down: pick((m) => m.d24?.mark, (v) => v < 0, (v) => -v),
    oi: pick(
      (m) => {
        const g = m.d24?.oi;
        if (g === null || g === undefined || g <= -1 || m.oiL === null || m.oiS === null) return null;
        const now = m.oiL + m.oiS;
        return now >= HL_MIN_OI && now / (1 + g) >= HL_MIN_OI_BEFORE ? g : null;
      },
      (v) => v > 0,
      (v) => v,
    ),
    gap: pick(
      (m) => {
        const med = venueMedian(m.v);
        return med === null || m.fNext === null ? null : m.fNext - med;
      },
      (v) => v !== 0,
      Math.abs,
    ),
  };
}
