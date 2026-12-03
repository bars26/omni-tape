// Shared shapes for the collector (Node) and the site (browser).

import type { AssetClass, ClassSource } from "./classify.ts";

export const VENUES = ["hl", "dydx", "binance", "bybit", "lighter"] as const;
export type Venue = (typeof VENUES)[number];

export const VENUE_LABEL: Record<Venue, string> = {
  hl: "Hyperliquid",
  dydx: "dYdX",
  binance: "Binance",
  bybit: "Bybit",
  lighter: "Lighter",
};

/** One Omni market at one moment. Funding rates are annualized decimals (0.1 = 10%/yr). */
export interface MarketRow {
  tk: string; // Omni ticker, e.g. "BTC-PERP"
  base: string; // "BTC"
  type: "perp" | "swap";
  name: string;
  mark: number | null;
  vol: number | null; // 24h volume, USD
  oiL: number | null; // long open interest, USD
  oiS: number | null; // short open interest, USD
  fNext: number | null; // Omni next funding, annualized (swaps: the long rate, positive = longs pay)
  fLast: number | null; // Omni last funding, annualized (swaps: the long rate)
  intS: number | null; // funding interval, seconds
  fAt?: number | null; // time of the next funding payment (unix seconds); null when not published
  sw?: SwapFunding; // swaps only: separate long and short rates
  spread: number | null; // base bid/ask spread, bps of mid
  imp100k: number | null; // cost to buy $100k vs mid, bps
  // One-way cost of a market order (buy/sell averaged), bps of that venue's mid, taker fee included.
  o1k: number | null; // Omni, $1K (indicative quote)
  o100k: number | null; // Omni, $100K (indicative quote)
  o1m?: number | null; // Omni, $1M (major markets only)
  qAt?: number; // when Omni fetched these quotes (unix seconds)
  fI?: number | null; // perps: next payment's interval rate as published (interval_rate)
  h1k?: number | null; // Hyperliquid, $1K
  h100k?: number | null; // Hyperliquid, $100K (null: top 20 levels too thin)
  v: Partial<Record<Venue, number>>; // other venues' funding, annualized
  p24?: Persistence; // how the funding gap behaved over the last 24 h
  d24?: Change; // change over the last 24 h
  listed?: number; // set when Omni Tape first saw the market during the last 7 days (unix seconds); Omni publishes no listing date
  cls?: AssetClass; // asset class, from the rules in classify.ts
  cs?: ClassSource; // which rule set the class
}

/**
 * One swap funding payment. Interval rates apply once per payment (they already
 * include weekend/holiday days, about 3x on those payments); annualized ones are
 * the same rate x 360. Signs follow Omni's API: a positive long rate means longs
 * pay, a positive short rate means shorts receive.
 */
export interface SwapRates {
  l: number | null; // interval_long_rate
  s: number | null; // interval_short_rate
  al: number | null; // annualized_long_rate
  as: number | null; // annualized_short_rate
}
export interface SwapFunding {
  next: SwapRates | null; // the upcoming payment; null between a payment and publication of the next rates
  last: SwapRates | null; // the most recent payment
}

/** Over the last 24 h of snapshots: how often Omni's funding sat above/below the other venues' median. */
export interface Persistence {
  n: number; // snapshots where both Omni and at least one other venue reported
  above: number; // Omni higher than the median
  below: number; // Omni lower than the median
  avg: number | null; // mean of (Omni - median), annualized
}

/** Change between two snapshots. */
export interface Change {
  mark: number | null; // relative change
  oi: number | null; // relative change of total open interest
  long: number | null; // change of long share, in share points (0.05 = +5 pts)
}

export interface Platform {
  vol24: number | null;
  cumVol: number | null;
  tvl: number | null;
  oi: number | null;
  markets: number;
}

export interface SourceStatus {
  ok: boolean;
  count: number;
  error?: string;
}

export interface Snapshot {
  t: number; // unix seconds
  platform: Platform;
  markets: MarketRow[];
  sources: Record<"omni" | Venue, SourceStatus>;
}
