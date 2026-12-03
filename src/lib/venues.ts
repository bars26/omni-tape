import { num } from "./omni.ts";
import type { Venue } from "./types.ts";

// Every venue is reduced to: base symbol -> annualized funding (decimal).
export type FundingMap = Map<string, number>;

const HOURS_PER_YEAR = 24 * 365;

export const HL_URL = "https://api.hyperliquid.xyz/info";
export const DYDX_URL = "https://indexer.dydx.trade/v4/perpetualMarkets";
export const LIGHTER_URL = "https://mainnet.zklighter.elliot.ai/api/v1/funding-rates";

/**
 * Venues list small-priced coins in multiples ("kPEPE", "1000PEPE", "1MBABYDOGE").
 * A funding rate is unitless, so the multiple does not matter for comparison.
 */
export function normalizeSymbol(sym: string): string {
  // Hyperliquid's thousand-multiple prefix is a lowercase "k" ("kPEPE"); a capital K is
  // part of real symbols (KAS, KAITO), so strip it before upper-casing.
  let s = sym.replace(/^k(?=[A-Z0-9])/, "").toUpperCase().replace(/-USD$/, "");
  s = s.replace(/^(1000000|1000|1M)(?=[A-Z]{2,})/, "");
  return s;
}

function put(map: FundingMap, sym: string, annual: number | null) {
  if (annual === null) return;
  const k = normalizeSymbol(sym);
  // Prefer the plain listing when both "PEPE" and "kPEPE" exist.
  if (!map.has(k) || sym.toUpperCase() === k) map.set(k, annual);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Raw = any;

/** Hyperliquid `metaAndAssetCtxs`: [meta, ctxs]; `funding` is the hourly rate. */
export function parseHyperliquid(raw: Raw): FundingMap {
  const out: FundingMap = new Map();
  const universe = raw?.[0]?.universe;
  const ctxs = raw?.[1];
  if (!Array.isArray(universe) || !Array.isArray(ctxs)) throw new Error("unexpected Hyperliquid response");
  universe.forEach((u: Raw, i: number) => {
    if (u?.isDelisted) return;
    const hourly = num(ctxs[i]?.funding);
    put(out, String(u?.name ?? ""), hourly === null ? null : hourly * HOURS_PER_YEAR);
  });
  return out;
}

/** Hyperliquid coin name for each normalized base ("PEPE" -> "kPEPE"), for book requests. */
export function hlCoinNames(raw: Raw): Map<string, string> {
  const out = new Map<string, string>();
  const universe = raw?.[0]?.universe;
  if (!Array.isArray(universe)) return out;
  for (const u of universe) {
    if (u?.isDelisted || typeof u?.name !== "string") continue;
    const k = normalizeSymbol(u.name);
    if (!out.has(k) || u.name.toUpperCase() === k) out.set(k, u.name);
  }
  return out;
}

/** dYdX v4 indexer: `nextFundingRate` is a 1-hour rate. */
export function parseDydx(raw: Raw): FundingMap {
  const out: FundingMap = new Map();
  const markets = raw?.markets;
  if (!markets || typeof markets !== "object") throw new Error("unexpected dYdX response");
  for (const [ticker, m] of Object.entries<Raw>(markets)) {
    if (m?.status && m.status !== "ACTIVE") continue;
    const hourly = num(m?.nextFundingRate);
    put(out, ticker, hourly === null ? null : hourly * HOURS_PER_YEAR);
  }
  return out;
}

/**
 * Lighter's aggregate endpoint reports Binance, Bybit, Hyperliquid and Lighter.
 * Rates are 8-hour equivalents (checked 2026-11-14: Binance 4h symbols appear at
 * 2x their native rate; Hyperliquid's hourly rate appears x8).
 */
export function parseLighterAggregate(raw: Raw): Partial<Record<Venue, FundingMap>> {
  const rows = raw?.funding_rates;
  if (!Array.isArray(rows)) throw new Error("unexpected Lighter response");
  const out: Partial<Record<Venue, FundingMap>> = {};
  const wanted: Record<string, Venue> = { binance: "binance", bybit: "bybit", lighter: "lighter" };
  for (const r of rows) {
    const venue = wanted[String(r?.exchange)];
    if (!venue) continue;
    const eightHour = num(r?.rate);
    const map = (out[venue] ??= new Map());
    put(map, String(r?.symbol ?? ""), eightHour === null ? null : eightHour * 3 * 365);
  }
  return out;
}

// ---------- 24 h perp volume per venue (Omni's share among on-chain perp venues) ----------
//
// Each venue's own public API, summed over its perp markets. Definitions differ a
// little: Hyperliquid's main dex only (builder-deployed HIP-3 dexes are not in
// metaAndAssetCtxs), dYdX's indexer volume24H, Lighter's daily_quote_token_volume.

export const LIGHTER_DETAILS_URL = "https://mainnet.zklighter.elliot.ai/api/v1/orderBookDetails";
export const VOLUME_VENUES = ["omni", "hl", "lighter", "dydx"] as const;
export type VolumeVenue = (typeof VOLUME_VENUES)[number];
export interface VenueVolumes {
  t: number;
  vol: Record<VolumeVenue, number | null>;
}

const sum = (xs: unknown[], f: (x: Raw) => unknown): number | null => {
  let n = 0;
  let any = false;
  for (const x of xs) {
    const v = num(f(x));
    if (v === null) continue;
    n += v;
    any = true;
  }
  return any ? n : null;
};

export function hlVolume(raw: Raw): number | null {
  return Array.isArray(raw) && Array.isArray(raw[1]) ? sum(raw[1], (c) => c?.dayNtlVlm) : null;
}
export function dydxVolume(raw: Raw): number | null {
  const m = raw?.markets;
  return m && typeof m === "object" ? sum(Object.values(m), (x) => (x?.status && x.status !== "ACTIVE" ? null : x?.volume24H)) : null;
}
export function lighterVolume(raw: Raw): number | null {
  const ob = raw?.order_book_details;
  return Array.isArray(ob) ? sum(ob, (x) => (x?.market_type && x.market_type !== "perp" ? null : x?.daily_quote_token_volume)) : null;
}

/** Omni's share of the venues that reported; null unless Omni and at least one other did. */
export function omniShare(v: VenueVolumes["vol"]): { share: number; total: number; venues: VolumeVenue[] } | null {
  const have = VOLUME_VENUES.filter((k) => v[k] !== null && v[k]! > 0);
  if (!have.includes("omni") || have.length < 2) return null;
  const total = have.reduce((a, k) => a + v[k]!, 0);
  return { share: v.omni! / total, total, venues: have };
}
