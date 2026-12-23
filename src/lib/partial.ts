// Omni's API now and then answers with part of its market list: on 21 Dec 2026 at
// 22:00 UTC, 16 of 603 markets (US100 among them) were missing for one snapshot and
// the platform totals fell with them. These helpers spot such an answer.

import type { HistRow } from "./history.ts";

/** Tickers in the previous snapshot that this one lacks. */
export function missingMarkets(prev: { tk: string }[], now: { tk: string }[]): string[] {
  const have = new Set(now.map((m) => m.tk));
  return prev.filter((m) => !have.has(m.tk)).map((m) => m.tk);
}

/** Omni delists a few markets at a time; losing more than 1% of the list at once is a broken answer. */
export const PARTIAL_SHARE = 0.01;
/** If the markets are still missing this long after the last full snapshot, they really are gone. */
export const PARTIAL_ACCEPT_S = 2 * 3600;

export function isPartial(prev: { t: number; markets: { tk: string }[] } | null, now: { tk: string }[], t: number): boolean {
  if (!prev || !prev.markets.length || t - prev.t >= PARTIAL_ACCEPT_S) return false;
  return missingMarkets(prev.markets, now).length > prev.markets.length * PARTIAL_SHARE;
}

/**
 * Platform rows without the partial answers already in the archive: rows whose market
 * count dips more than 1% below both neighbours. The archive itself is left as recorded.
 */
export function withoutPartial(rows: HistRow[]): HistRow[] {
  return rows.filter((r, i) => {
    const a = rows[i - 1]?.markets;
    const b = rows[i + 1]?.markets;
    if (!r.markets || !a || !b) return true;
    return r.markets >= Math.min(a, b) * (1 - PARTIAL_SHARE);
  });
}
