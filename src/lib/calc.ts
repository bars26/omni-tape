// Dollar estimates for holding a perp position. Pure functions; the page feeds
// them costs (bps, one way) and funding (annualized decimal).
//
// Sign convention, verified 2026-11-20 for Omni, Hyperliquid and Lighter docs:
// a positive funding rate means longs pay shorts.

import type { SwapRates } from "./types.ts";
import { nyParts, nyToUnix } from "./nytime.ts";

export type Side = "long" | "short";

export const HOURS_PER_YEAR = 24 * 365;

/**
 * Omni quotes only $1K and $100K. Between them, interpolate the one-way cost
 * linearly in size; below $1K use the $1K quote; above $100K there is no quote.
 */
export function omniCostAt(size: number, c1k: number | null, c100k: number | null, c1m: number | null = null): number | null {
  return omniCostQuote(size, c1k, c100k, c1m).bps;
}

export type QuoteBasis = "quoted" | "below" | "between" | "above" | "missing";
export interface CostQuote {
  bps: number | null;
  basis: QuoteBasis; // quoted: a size Omni quotes; below: under $1K, the $1K quote is used; between: interpolated
  lo: number | null; // the quoted sizes used
  hi: number | null;
}

/**
 * One-way cost at `size` from Omni's quoted sizes ($1K, $100K and, on major markets,
 * $1M): exact at a quoted size, linear between two, the $1K quote below $1K, and
 * nothing above the largest quote (no extrapolation).
 */
export function omniCostQuote(size: number, c1k: number | null, c100k: number | null, c1m: number | null = null): CostQuote {
  const none = (basis: QuoteBasis): CostQuote => ({ bps: null, basis, lo: null, hi: null });
  if (!(size > 0)) return none("missing");
  const tiers: [number, number | null][] = [
    [1_000, c1k],
    [100_000, c100k],
    [1_000_000, c1m],
  ];
  if (size <= 1_000) return c1k === null ? none("missing") : { bps: c1k, basis: size === 1_000 ? "quoted" : "below", lo: 1_000, hi: 1_000 };
  for (let i = 1; i < tiers.length; i++) {
    const [lo, a] = tiers[i - 1];
    const [hi, b] = tiers[i];
    if (size > hi) continue;
    if (size === hi) return b === null ? none(i === 2 ? "above" : "missing") : { bps: b, basis: "quoted", lo: hi, hi };
    if (a === null || b === null) return none(i === 2 && b === null ? "above" : "missing");
    return { bps: a + ((b - a) * (size - lo)) / (hi - lo), basis: "between", lo, hi };
  }
  return none("above");
}

/** Dollars for one fill of `size` at a one-way cost in bps. */
export function fillUsd(size: number, bps: number): number {
  return (size * bps) / 1e4;
}

/**
 * Funding paid over `hours` (positive = you pay, negative = you receive) for a
 * position of `size` USD at an annualized rate. Assumes the rate holds.
 */
export function fundingUsd(size: number, annualRate: number, hours: number, side: Side): number {
  const paidByLong = (size * annualRate * hours) / HOURS_PER_YEAR;
  return side === "long" ? paidByLong : -paidByLong;
}

export interface LegEstimate {
  entry: number | null; // $ to open
  exit: number | null; // $ to close (same one-way cost assumed)
  fundingNow: number | null; // $ over the hold at the current rate
  fundingAvg: number | null; // $ over the hold at the trailing 24 h average rate
  totalNow: number | null;
  totalAvg: number | null;
}

export function legEstimate(
  size: number,
  hours: number,
  side: Side,
  oneWayBps: number | null,
  rateNow: number | null,
  rateAvg: number | null,
): LegEstimate {
  const entry = oneWayBps === null ? null : fillUsd(size, oneWayBps);
  const exit = entry;
  const fundingNow = rateNow === null ? null : fundingUsd(size, rateNow, hours, side);
  const fundingAvg = rateAvg === null ? null : fundingUsd(size, rateAvg, hours, side);
  const sum = (f: number | null) => (entry === null || exit === null || f === null ? null : entry + exit + f);
  return { entry, exit, fundingNow, fundingAvg, totalNow: sum(fundingNow), totalAvg: sum(fundingAvg) };
}

export interface PairEstimate {
  trading: number | null; // $ for all four fills
  fundingPerDayNow: number | null; // net $/day, negative = you collect
  fundingPerDayAvg: number | null;
  totalNow: number | null; // trading + net funding over the hold
  totalAvg: number | null;
  breakEvenHoursNow: number | null; // hold needed for collected funding to cover trading cost
  breakEvenHoursAvg: number | null;
}

/** Long `size` on one venue and short the same size on another. */
export function pairEstimate(
  size: number,
  hours: number,
  longLeg: { bps: number | null; rateNow: number | null; rateAvg: number | null },
  shortLeg: { bps: number | null; rateNow: number | null; rateAvg: number | null },
): PairEstimate {
  const trading = longLeg.bps === null || shortLeg.bps === null ? null : 2 * fillUsd(size, longLeg.bps) + 2 * fillUsd(size, shortLeg.bps);
  const perDay = (a: number | null, b: number | null) => (a === null || b === null ? null : fundingUsd(size, a, 24, "long") + fundingUsd(size, b, 24, "short"));
  const fundingPerDayNow = perDay(longLeg.rateNow, shortLeg.rateNow);
  const fundingPerDayAvg = perDay(longLeg.rateAvg, shortLeg.rateAvg);
  const total = (d: number | null) => (trading === null || d === null ? null : trading + (d * hours) / 24);
  const breakEven = (d: number | null) => (trading === null || d === null || d >= 0 ? null : (trading / -d) * 24);
  return {
    trading,
    fundingPerDayNow,
    fundingPerDayAvg,
    totalNow: total(fundingPerDayNow),
    totalAvg: total(fundingPerDayAvg),
    breakEvenHoursNow: breakEven(fundingPerDayNow),
    breakEvenHoursAvg: breakEven(fundingPerDayAvg),
  };
}

/** Mean of a column over the trailing window, ignoring missing values. */
export function trailingMean(rows: Record<string, number | null>[], col: string, now: number, windowS = 86400): number | null {
  let n = 0;
  let sum = 0;
  for (const r of rows) {
    const t = r.t;
    const v = r[col];
    if (t === null || t === undefined || now - t > windowS || t > now) continue;
    if (v === null || v === undefined || !Number.isFinite(v)) continue;
    n++;
    sum += v;
  }
  return n ? sum / n : null;
}

/** Median of `col` per UTC hour of day (0-23), from rows inside the window. */
export function byHour(rows: Record<string, number | null>[], col: string, now: number, windowS = 7 * 86400): (number | null)[] {
  const buckets: number[][] = Array.from({ length: 24 }, () => []);
  for (const r of rows) {
    const t = r.t;
    const v = r[col];
    if (t === null || t === undefined || now - t > windowS || t > now) continue;
    if (v === null || v === undefined || !Number.isFinite(v)) continue;
    buckets[new Date(t * 1000).getUTCHours()].push(v);
  }
  return buckets.map((b) => {
    if (b.length < 3) return null;
    b.sort((x, y) => x - y);
    const m = b.length >> 1;
    return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2;
  });
}

// ---------- swaps: one published payment per trading day ----------
//
// Omni swaps pay funding once per trading day at the market's daily close
// (17:00 ET, Monday to Friday), to positions held through the close. Each
// payment has its own long and short rate; a payment covering a weekend or
// holiday already carries those days (about 3x), so it is never multiplied again.
// Only the next payment's rates are published (docs.variational.io/omni/trading/swaps).


/**
 * Dollars one payment costs a position: positive = you pay, negative = you receive.
 * A positive long rate means longs pay; a positive short rate means shorts receive.
 */
export function swapPaymentUsd(size: number, side: Side, r: SwapRates | null): number | null {
  if (!r || !(size > 0)) return null;
  const rate = side === "long" ? r.l : r.s;
  if (rate === null || !Number.isFinite(rate)) return null;
  const usd = side === "long" ? size * rate : -size * rate;
  return usd === 0 ? 0 : usd; // no -0
}

/**
 * Trading-day closes after `from` up to and including `to`. Each later close sits at
 * the same New York wall-clock time as `from` (DST-aware, via Intl); weekends are
 * skipped, holidays are not known.
 */
export function laterCloses(from: number, to: number): number {
  const p = nyParts(from);
  let n = 0;
  for (let k = 1; k <= 400; k++) {
    const t = nyToUnix(p.y, p.m, p.d + k, p.h, p.min);
    if (t > to) break;
    const wd = nyParts(t).wd;
    if (wd !== 0 && wd !== 6) n++;
  }
  return n;
}

export interface SwapHold {
  status: "in-hold" | "no-rate" | "after-hold" | "unpublished"; // no-rate: the payment is in the hold but this side's rate is missing
  nextAt: number | null; // time of the published payment
  known: number | null; // $ of the published payment inside the hold (0 when none falls inside); null when unknown
  later: number; // further trading-day payments inside the hold whose rates are not published yet
}

/**
 * Funding for a swap held from `start` for `hours`. Counts only the published
 * next payment, and only if it falls inside the hold; later payments are counted
 * but not priced.
 */
export function swapHold(size: number, side: Side, start: number, hours: number, next: SwapRates | null, nextAt: number | null | undefined): SwapHold {
  const end = start + hours * 3600;
  if (!next || nextAt === null || nextAt === undefined || !(nextAt > start)) {
    return { status: "unpublished", nextAt: nextAt ?? null, known: null, later: 0 };
  }
  if (nextAt > end) return { status: "after-hold", nextAt, known: 0, later: 0 };
  const known = swapPaymentUsd(size, side, next);
  return { status: known === null ? "no-rate" : "in-hold", nextAt, known, later: laterCloses(nextAt, end) };
}
