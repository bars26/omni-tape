// "Compare perp & swap": the same position on an Omni perp and on the Omni swap
// for the same (or a closely related) underlying. Pure functions: the page feeds
// them the snapshot rows and the time, so tests can pin every number.
//
// Pairs are listed by hand from Variational's docs, never matched by ticker:
// - TradFi perps: docs.variational.io/omni/trading/tradfi (underlying index table;
//   other symbols "match the TradFi symbol", e.g. QQQ is the Invesco QQQ ETF).
// - Swaps: docs.variational.io/omni/trading/swaps#instrument-reference.
// PAXG and XAUT are tokens that hold gold, priced from their own markets; they are
// not gold spot and are never paired with XAU-SWAP.

import { fillUsd, laterCloses as laterClosesIn, omniCostQuote, swapHold, type CostQuote, type Side, type SwapHold } from "./calc.ts";
import { nyParts } from "./nytime.ts";
import { money } from "../format.ts";
import type { MarketRow } from "./types.ts";

export const SECONDS_PER_YEAR = 365 * 86400; // Omni's annualized perp rates use a 365-day year

export type Match = "same" | "same-futures" | "related";
export const MATCH_LABEL: Record<Match, string> = {
  same: "Same reference",
  "same-futures": "Same futures, different roll",
  related: "Related, not identical",
};

export interface PairDef {
  key: string; // URL key
  label: string;
  perp: string;
  swap: string;
  perpRef: string;
  swapRef: string;
  match: Match;
  why: string; // one sentence on how the two differ
}

const ROLL = "The perp's futures index rolls on Omni's TradFi perp schedule; the swap rolls on its own schedule, so the two can price different contract months for a few days.";
const ETF = "The perp tracks an ETF, the swap tracks index futures: both follow the same index, but prices are on different scales and futures carry financing and dividends differently. Compare the dollar costs, not the prices.";

export const PAIRS: PairDef[] = [
  { key: "XAU", label: "Gold", perp: "XAU-PERP", swap: "XAU-SWAP", perpRef: "Gold spot price", swapRef: "Spot gold (XAU/USD)", match: "same", why: "Both track spot gold." },
  { key: "XAG", label: "Silver", perp: "XAG-PERP", swap: "XAG-SWAP", perpRef: "Silver spot price", swapRef: "Spot silver (XAG/USD)", match: "same", why: "Both track spot silver." },
  { key: "XPT", label: "Platinum", perp: "XPT-PERP", swap: "XPT-SWAP", perpRef: "Platinum spot price", swapRef: "Spot platinum (XPT/USD)", match: "same", why: "Both track spot platinum." },
  { key: "XPD", label: "Palladium", perp: "XPD-PERP", swap: "XPD-SWAP", perpRef: "Palladium spot price", swapRef: "Spot palladium (XPD/USD)", match: "same", why: "Both track spot palladium." },
  { key: "WTI", label: "WTI crude oil", perp: "CL-PERP", swap: "USOIL-SWAP", perpRef: "WTI Crude Oil futures", swapRef: "NYMEX WTI Crude Oil futures (CME.CL)", match: "same-futures", why: ROLL },
  { key: "BRENT", label: "Brent crude oil", perp: "BZ-PERP", swap: "UKOIL-SWAP", perpRef: "Brent Crude Oil futures", swapRef: "ICE Brent Crude futures (ICE.BRN)", match: "same-futures", why: ROLL },
  { key: "COPPER", label: "Copper", perp: "COPPER-PERP", swap: "COPP-SWAP", perpRef: "COMEX High Grade Copper futures", swapRef: "COMEX Copper futures (CME.HG), Mar/May/Jul/Sep/Dec only", match: "same-futures", why: ROLL },
  { key: "NATGAS", label: "Natural gas", perp: "NATGAS-PERP", swap: "NTGAS-SWAP", perpRef: "Henry Hub Natural Gas futures", swapRef: "NYMEX Henry Hub Natural Gas futures (CME.NG)", match: "same-futures", why: ROLL },
  { key: "SP500", label: "S&P 500", perp: "US500-PERP", swap: "US500-SWAP", perpRef: "SPDR S&P 500 ETF Trust (an ETF of the leading 500 US stocks)", swapRef: "CME E-mini S&P 500 futures (CME.ES)", match: "related", why: ETF },
  { key: "NDX", label: "Nasdaq-100", perp: "QQQ-PERP", swap: "US100-SWAP", perpRef: "Invesco QQQ Trust (Nasdaq-100 ETF)", swapRef: "CME E-mini Nasdaq-100 futures (CME.NQ)", match: "related", why: ETF },
  { key: "R2K", label: "Russell 2000", perp: "IWM-PERP", swap: "US2K-SWAP", perpRef: "iShares Russell 2000 ETF", swapRef: "CME E-mini Russell 2000 futures (CME.RTY)", match: "related", why: ETF },
];

/** Markets that look like a pair by name but track something else. */
export const NOT_PAIRED: { tk: string; why: string }[] = [
  { tk: "PAXG-PERP", why: "PAX Gold is a token backed by gold, priced from its own markets, not gold spot" },
  { tk: "XAUT-PERP", why: "Tether Gold is a token backed by gold, priced from its own markets, not gold spot" },
  // DIA-PERP is the DIA crypto token (about $0.11, listed on Binance and Bybit), not the SPDR Dow Jones ETF, so US30-SWAP has no perp counterpart.
  { tk: "DIA-PERP", why: "DIA-PERP is the DIA crypto token, not the SPDR Dow Jones ETF" },
];

export function pairByKey(key: string | null | undefined): PairDef | undefined {
  const k = (key ?? "").toUpperCase();
  return PAIRS.find((p) => p.key === k);
}
export function pairOf(tk: string): PairDef | undefined {
  return PAIRS.find((p) => p.perp === tk || p.swap === tk);
}
/** Pairs whose two markets are both in the snapshot. */
export function livePairs(markets: { tk: string }[]): PairDef[] {
  const have = new Set(markets.map((m) => m.tk));
  return PAIRS.filter((p) => have.has(p.perp) && have.has(p.swap));
}

// ---------- swap sessions ----------

/** Standard open hours, ET, Monday to Friday (swaps docs, instrument reference). Minutes after midnight. */
const H = (a: string) => {
  const [h, m] = a.split(":").map(Number);
  return h * 60 + m;
};
const win = (s: string): [number, number][] => s.split(" & ").map((w) => w.split("-").map(H) as [number, number]);
const STD = win("00:00-17:00 & 18:00-23:59");
export const SWAP_HOURS: Record<string, [number, number][]> = {
  XAU: STD, XAG: STD, XPT: STD, XPD: STD, USOIL: STD, COPP: STD, US100: STD, US500: STD, EURUSD: STD,
  VXI: STD, GASOL: STD, HOIL: STD, DXI: STD, NTGAS: STD, US400: STD, US2K: STD, US30: STD,
  UKOIL: win("00:00-17:00 & 20:00-23:59"),
  TWI: win("00:00-01:45 & 02:00-17:00 & 20:45-23:59"),
  COCOA: win("04:45-13:30"),
  CNA50: win("00:00-04:30 & 04:45-17:00 & 21:00-23:59"),
  USFNG: win("10:00-15:30"),
};
export const SWAP_HOURS_TEXT: Record<string, string> = {
  STD: "00:00–17:00 and 18:00–24:00 ET, Mon–Fri",
};

export type Session = "open" | "closed-weekend" | "closed-hours" | "unknown";

/** Whether a swap's standard session is open at `t` (holidays are not known). */
export function swapSession(base: string, t: number): Session {
  const w = SWAP_HOURS[base];
  if (!w) return "unknown";
  const p = nyParts(t);
  if (p.wd === 0 || p.wd === 6) return "closed-weekend";
  const m = p.h * 60 + p.min;
  // 23:59 in the docs means "to midnight".
  return w.some(([a, b]) => m >= a && (b === 1439 ? m <= 1439 : m < b)) ? "open" : "closed-hours";
}

export function hoursText(base: string): string {
  const w = SWAP_HOURS[base];
  if (!w) return "not listed in Omni's docs";
  const f = (x: number) => (x === 1439 ? "24:00" : `${String(Math.floor(x / 60)).padStart(2, "0")}:${String(x % 60).padStart(2, "0")}`);
  return `${w.map(([a, b]) => `${f(a)}–${f(b)}`).join(", ")} ET, Mon–Fri`;
}

// ---------- perp funding: one payment per interval ----------

/** One interval's rate from an annualized one: Omni's docs give interval = annual × interval_seconds / (365 days). */
export function intervalFromAnnual(annual: number | null | undefined, intS: number | null | undefined): number | null {
  if (annual === null || annual === undefined || !Number.isFinite(annual) || !(Number(intS) > 0)) return null;
  return (annual * Number(intS)) / SECONDS_PER_YEAR;
}

/** Perp payment times inside (start, start + hours]: the published next one, then one every interval. */
export function perpPayments(start: number, hours: number, nextAt: number | null | undefined, intS: number | null | undefined): number[] {
  if (!(Number(intS) > 0) || nextAt === null || nextAt === undefined || !Number.isFinite(nextAt)) return [];
  const step = Number(intS);
  const end = start + hours * 3600;
  let t = nextAt;
  if (t <= start) t += Math.ceil((start - t) / step + 1e-9) * step; // the snapshot's next payment has passed
  if (t <= start) t += step;
  const out: number[] = [];
  for (; t <= end && out.length < 10_000; t += step) out.push(t);
  return out;
}

/** Dollars for `n` perp payments at one interval rate: positive = you pay. Positive rates mean longs pay. */
export function perpFundingUsd(size: number, side: Side, n: number, intervalRate: number | null): number | null {
  if (intervalRate === null || !Number.isFinite(intervalRate) || !(size > 0)) return null;
  const long = size * intervalRate * n;
  const usd = side === "long" ? long : -long;
  return usd === 0 ? 0 : usd;
}

// ---------- one leg ----------

export const QUOTE_MAX_AGE = 30 * 60; // a quote older than this at snapshot time is not priced

export interface CostPart extends CostQuote {
  usd: number | null; // one fill
  stale: boolean;
}

export function costPart(size: number, m: Pick<MarketRow, "o1k" | "o100k"> & { o1m?: number | null; qAt?: number | null }, snapT: number): CostPart {
  const q = omniCostQuote(size, m.o1k, m.o100k, m.o1m ?? null);
  const stale = m.qAt !== null && m.qAt !== undefined && snapT - m.qAt > QUOTE_MAX_AGE;
  if (stale) return { ...q, bps: null, usd: null, stale };
  return { ...q, usd: q.bps === null ? null : fillUsd(size, q.bps), stale };
}

export interface PerpFund {
  kind: "perp";
  payments: number; // payments inside the hold
  firstAt: number | null;
  intS: number | null;
  rateNow: number | null; // interval rate
  rateAvg: number | null; // trailing 24 h average, as an interval rate
  now: number | null; // $ at the current rate held for every payment
  avg: number | null; // $ at the trailing 24 h average
}

export interface SwapFund {
  kind: "swap";
  hold: SwapHold;
  rate: number | null; // the selected side's published interval rate
}

export interface Leg {
  tk: string;
  type: "perp" | "swap";
  open: CostPart;
  close: CostPart;
  fund: PerpFund | SwapFund;
  /** open + close + funding; null when any part is unknown. */
  total: number | null;
  /** Perps: total at the 24 h average rate. */
  totalAvg: number | null;
  /** True when every payment inside the hold is priced (perps: under the stated rate assumption). */
  complete: boolean;
  sessionOpen: Session; // swaps only; perps trade 24/7
  sessionClose: Session;
  qAt: number | null;
}

type Row = Pick<MarketRow, "tk" | "base" | "type" | "o1k" | "o100k" | "fNext" | "intS" | "fAt" | "sw"> & { o1m?: number | null; qAt?: number | null; fI?: number | null };

export function perpLeg(m: Row, size: number, side: Side, start: number, hours: number, snapT: number, avgAnnual: number | null): Leg {
  const open = costPart(size, m, snapT);
  const pays = perpPayments(start, hours, m.fAt, m.intS);
  const rateNow = m.fI ?? intervalFromAnnual(m.fNext, m.intS);
  const rateAvg = intervalFromAnnual(avgAnnual, m.intS);
  const now = perpFundingUsd(size, side, pays.length, rateNow);
  const avg = perpFundingUsd(size, side, pays.length, rateAvg);
  const sum = (f: number | null) => (open.usd === null || f === null ? null : 2 * open.usd + f);
  return {
    tk: m.tk,
    type: "perp",
    open,
    close: open,
    fund: { kind: "perp", payments: pays.length, firstAt: pays[0] ?? null, intS: m.intS, rateNow, rateAvg, now, avg },
    total: sum(now),
    totalAvg: sum(avg),
    complete: now !== null,
    sessionOpen: "open",
    sessionClose: "open",
    qAt: m.qAt ?? null,
  };
}

export function swapLeg(m: Row, size: number, side: Side, start: number, hours: number, snapT: number): Leg {
  const open = costPart(size, m, snapT);
  const next = m.sw?.next ?? null;
  const hold = swapHold(size, side, start, hours, next, m.fAt);
  const rate = next ? (side === "long" ? next.l : next.s) : null;
  const total = open.usd === null || hold.known === null ? null : 2 * open.usd + hold.known;
  const complete = (hold.status === "in-hold" || hold.status === "after-hold") && hold.later === 0;
  return {
    tk: m.tk,
    type: "swap",
    open,
    close: open,
    fund: { kind: "swap", hold, rate },
    total,
    totalAvg: total,
    complete: complete && total !== null,
    sessionOpen: swapSession(m.base, start),
    sessionClose: swapSession(m.base, start + hours * 3600),
    qAt: m.qAt ?? null,
  };
}

export interface Comparison {
  perp: Leg;
  swap: Leg;
  /** perp total minus swap total (positive = the swap costs less); null unless both totals are complete. */
  diffNow: number | null;
  diffAvg: number | null;
}

export function compare(perp: Leg, swap: Leg): Comparison {
  const ok = perp.complete && swap.complete && perp.total !== null && swap.total !== null;
  const diffNow = ok ? perp.total! - swap.total! : null;
  const diffAvg = ok && perp.totalAvg !== null ? perp.totalAvg - swap.total! : null;
  return { perp, swap, diffNow, diffAvg };
}

/** "You pay $1.65" / "You receive $0.60" — readable without colour. */
export function payText(usd: number | null): string {
  if (usd === null) return "Unknown";
  if (Math.abs(usd) < 0.005) return "$0.00";
  return usd > 0 ? `You pay ${money(usd)}` : `You receive ${money(-usd)}`;
}

// ---------- weekly TradFi cost check ----------
//
// "What did a 24-hour gold long cost at $10K, $25K and $50K?" Each 15-minute
// snapshot in which both contracts had what the estimate needs is one observation;
// the estimate uses only what was known at that moment (the quotes, the perp's
// current rate held for the day, the swap's published next payment). These are
// estimates from snapshots, not actual trade bills.

export const CHECK_SIZES = [10_000, 25_000, 50_000];
export const CHECK_HOURS = 24;

export interface CheckSize {
  size: number;
  perp: number | null; // median $ over the matched observations
  swap: number | null;
  diff: number | null; // median of (perp - swap) per observation: positive = the swap cost less
}
export interface CostCheck {
  pair: string; // pair key, e.g. "XAU"
  perp: string;
  swap: string;
  side: Side;
  hours: number;
  n: number; // matched observations
  first: number | null; // first and last matched observation
  last: number | null;
  since: number | null; // first snapshot with the swap rates recorded (data accumulates from here)
  sizes: CheckSize[];
}

type HRow = Record<string, number | null>;
const ok = (x: number | null | undefined): x is number => x !== null && x !== undefined && Number.isFinite(x);

function med(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export function costCheck(p: PairDef, perpRows: HRow[], swapRows: HRow[], from: number, now: number, side: Side = "long"): CostCheck {
  const byT = new Map(perpRows.filter((r) => ok(r.t)).map((r) => [r.t!, r]));
  const swapBase = p.swap.replace(/-SWAP$/, "");
  const end = (t: number) => t + CHECK_HOURS * 3600;
  const obs: { t: number; perp: number[]; swap: number[] }[] = [];
  for (const s of swapRows) {
    const t = s.t;
    if (!ok(t) || t < from || t > now) continue;
    const r = byT.get(t);
    if (!r) continue; // both contracts at the same moment only
    if (!ok(r.o1k) || !ok(r.o100k) || !ok(r.fo) || !ok(s.o1k) || !ok(s.o100k)) continue;
    const rate = side === "long" ? s.fil : s.fis;
    if (!ok(rate) || !ok(s.fat) || s.fat <= t) continue; // next swap payment not published at that moment
    if (swapSession(swapBase, t) !== "open" || swapSession(swapBase, end(t)) !== "open") continue; // could not open or close the swap then
    const inHold = s.fat <= end(t);
    if (inHold && laterClosesIn(s.fat, end(t)) > 0) continue; // a second, unpublished payment would fall inside
    // Perp: 24 h is a whole number of 1/4/8 h intervals, so the day's payments at the
    // current rate come to annual × 1 day / 365, wherever the hold starts.
    const perpFund = r.fo * ((CHECK_HOURS * 3600) / SECONDS_PER_YEAR);
    const swapFund = inHold ? (side === "long" ? rate : -rate) : 0;
    const perp: number[] = [];
    const swap: number[] = [];
    for (const size of CHECK_SIZES) {
      const a = omniCostQuote(size, r.o1k, r.o100k).bps;
      const b = omniCostQuote(size, s.o1k, s.o100k).bps;
      if (a === null || b === null) break;
      perp.push(2 * fillUsd(size, a) + size * perpFund * (side === "long" ? 1 : -1));
      swap.push(2 * fillUsd(size, b) + size * swapFund);
    }
    if (perp.length === CHECK_SIZES.length) obs.push({ t, perp, swap });
  }
  const since = swapRows.find((r) => ok(r.t) && ok(r.fil))?.t ?? null;
  return {
    pair: p.key,
    perp: p.perp,
    swap: p.swap,
    side,
    hours: CHECK_HOURS,
    n: obs.length,
    first: obs[0]?.t ?? null,
    last: obs[obs.length - 1]?.t ?? null,
    since,
    sizes: CHECK_SIZES.map((size, i) => ({
      size,
      perp: med(obs.map((o) => o.perp[i])),
      swap: med(obs.map((o) => o.swap[i])),
      diff: med(obs.map((o) => o.perp[i] - o.swap[i])),
    })),
  };
}
