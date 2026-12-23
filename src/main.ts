import "./style.css";
import { renderChart, type Series } from "./chart.ts";
import { ago, apr, bps, chg, esc, money, pct, price, pts, usd, when, DASH } from "./format.ts";
import { payRate, payTime, payWords, RATE_MISSING, swapFundLine, untilText } from "./lib/swapview.ts";
import { marketFile, parseCsv, type HistRow } from "./lib/history.ts";
import { bookCost, midOf, parseHlBook, parseLighterBook, TAKER_FEE, type Level } from "./lib/cost.ts";
import { normalizeSymbol, omniShare, type VolumeVenue } from "./lib/venues.ts";
import { isoWeek, WEEK, type Digest, type DigestRow } from "./lib/summary.ts";
import { costExamples, costUsd, digestText, orderUsd } from "./lib/weekly.ts";
import { byHour, legEstimate, pairEstimate, swapPaymentUsd, trailingMean, type Side } from "./lib/calc.ts";
import { compare, costPart, hoursText as sessionHours, livePairs, MATCH_LABEL, NOT_PAIRED, pairByKey, pairOf, PAIRS, payText, perpLeg, swapLeg, type Comparison, type CostPart, type Leg, type PairDef } from "./lib/compare.ts";
import { highlights, HL_MIN_VOL, type Highlight } from "./lib/highlights.ts";
import { inject, pageview } from "@vercel/analytics";
import { sharePath, shareText } from "./lib/card.ts";
import { pageName } from "./lib/visits.ts";
import { sparkPath, type Sparks } from "./lib/spark.ts";
import { heatColor, HEAT_FULL, squarify } from "./lib/treemap.ts";
import { withoutPartial } from "./lib/partial.ts";
import { nyText } from "./lib/nytime.ts";
import { FDV_MIN, formulaText, totalKind, totalPhrase } from "./lib/airdrop.ts";
import { COUNTED_POINTS, dayLabel, DROPS_END, dropsUntil, SERIES_B, TGE_MAX, totalAt, validTge, WEEKLY_POINTS } from "./lib/airdrop.ts";
import { BENCH_AIRDROP, BENCH_SCANNED_THROUGH, BENCHMARKS, benchMcap, breakEvenFdv, coreError, costPerPoint, DEFAULT_TOTAL_POINTS, dropErrors, effectiveBps, FDV_MAX, fdvFromSlider, fdvLabel, isOutlier, MIN_POINTS, REG_DEADLINE, TGE_CUTOFF, tgeFloat, FLOAT_UNSPECIFIED, timeLeftLabel, parseNum, perPoint, pinAuto, pointsLabel, readDrop, SCENARIOS, sharePctLabel, shareLabel, sliderFromFdv, targetNeed, totalLabel, writeDrop, type DropErrors, type DropField, type DropState } from "./lib/airdrop.ts";
import { venueMedian } from "./lib/snapshot.ts";
import { classify, CLASS_LABEL, CLASSES, isTradfi, SOURCE_LABEL, TRADFI, type AssetClass, type ClassSource } from "./lib/classify.ts";
import type { Polymarket } from "./lib/polymarket.ts";
import { VENUE_LABEL, VENUES, type MarketRow, type Snapshot, type SwapRates, type Venue } from "./lib/types.ts";

const REPO = "bars26/omni-tape";
const BRANCH_BASE = `https://raw.githubusercontent.com/${REPO}/data`;
const LOCAL_BASE = import.meta.env.VITE_DATA_BASE as string | undefined;
// Public, documented URLs (About page). The site itself reads from a pinned commit, below.
const DATA = LOCAL_BASE ?? BRANCH_BASE;
let base = DATA;

/**
 * raw.githubusercontent.com can keep serving an old copy of a branch for a long time
 * at some CDN edges, and the data branch is force-pushed every 15 minutes. Files read
 * by commit SHA are never stale, so resolve the branch head first (GitHub API, 60
 * unauthenticated calls per hour per visitor IP; cached for 2 minutes) and fall back
 * to the branch URL if that fails.
 */
async function resolveBase(): Promise<string> {
  if (LOCAL_BASE) return LOCAL_BASE;
  const KEY = "omnitape:sha";
  try {
    const hit = JSON.parse(sessionStorage.getItem(KEY) ?? "null") as { sha: string; at: number } | null;
    if (hit && Date.now() - hit.at < 120_000) return `https://raw.githubusercontent.com/${REPO}/${hit.sha}`;
  } catch {
    /* storage unavailable */
  }
  try {
    const res = await fetch(`https://api.github.com/repos/${REPO}/commits/data`, { headers: { accept: "application/vnd.github.sha" } });
    const sha = (await res.text()).trim();
    if (!res.ok || !/^[0-9a-f]{40}$/.test(sha)) throw new Error(`GitHub API HTTP ${res.status}`);
    try {
      sessionStorage.setItem(KEY, JSON.stringify({ sha, at: Date.now() }));
    } catch {
      /* ignore */
    }
    return `https://raw.githubusercontent.com/${REPO}/${sha}`;
  } catch {
    return BRANCH_BASE;
  }
}

const COLOR: Record<"omni" | Venue, string> = {
  omni: "var(--omni)",
  hl: "var(--c1)",
  dydx: "var(--c2)",
  binance: "var(--c3)",
  bybit: "var(--c4)",
  lighter: "var(--c5)",
};

const app = document.getElementById("app")!;
let snap: Snapshot | null = null;
let loadError: string | null = null; // why latest.json failed, if it did
let dataLoading = true; // latest.json still on its way
let pmData: Polymarket | null = null; // Polymarket's VAR markets, read by the collector
let dropRefresh: (() => void) | null = null; // repaints the VAR page when market data arrives
let meta: { first: number; last: number; snapshots: number } | null = null;

// ---------- state kept in the URL hash so views are linkable ----------

interface ListState {
  q: string;
  type: "all" | "perp" | "swap";
  minVol: number;
  sort: string;
  dir: 1 | -1;
  steady?: boolean; // funding page: only gaps that held one way through most of the last 24 h
  cls?: "all" | "crypto" | "tradfi"; // markets page: asset class (separate from contract type)
  sub?: AssetClass | ""; // markets page, TradFi only: one TradFi class
  fresh?: boolean; // markets page: first seen in the last 7 days
  map?: boolean; // markets page: heatmap instead of the table
  size?: "oi" | "vol"; // what the heatmap boxes measure
}
const LIST_DEFAULT = { q: "", type: "all", minVol: 0, sort: "vol", dir: -1, cls: "all", sub: "", fresh: false, map: false, size: "oi" } as const;
const list: ListState = { ...LIST_DEFAULT };
const gaps: ListState = { q: "", type: "perp", minVol: 100_000, sort: "gapAbs", dir: -1, steady: false };
const costs: ListState = { q: "", type: "perp", minVol: 0, sort: "vol", dir: -1 };

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(`${base}/${path}`);
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return (await res.json()) as T;
}
async function getCsv(path: string): Promise<HistRow[]> {
  const res = await fetch(`${base}/${path}`);
  if (res.status === 404) return [];
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return parseCsv(await res.text());
}

/** 24 h volume over open interest: how many times the open positions turned over in a day. */
function volOi(m: MarketRow): number | null {
  const o = oi(m);
  return m.vol === null || o === null || o <= 0 ? null : m.vol / o;
}

function longShare(m: MarketRow): number | null {
  if (m.oiL === null || m.oiS === null || m.oiL + m.oiS <= 0) return null;
  return m.oiL / (m.oiL + m.oiS);
}
function oi(m: MarketRow): number | null {
  return m.oiL === null || m.oiS === null ? null : m.oiL + m.oiS;
}
/** Hyperliquid cost minus Omni cost: positive means Omni is cheaper. */
function diff(h: number | null | undefined, o: number | null | undefined): number | null {
  return h === null || h === undefined || o === null || o === undefined ? null : h - o;
}

function gap(m: MarketRow): number | null {
  const med = venueMedian(m.v);
  return med === null || m.fNext === null ? null : m.fNext - med;
}

// ---------- watchlist (this browser only) ----------

const WATCH_KEY = "omnitape:watch";
const SUGGESTED = ["BTC-PERP", "ETH-PERP", "HYPE-PERP", "SOL-PERP", "NVDA-PERP", "XAU-SWAP"];
let watch = new Set<string>();

function loadWatch() {
  try {
    const xs = JSON.parse(localStorage.getItem(WATCH_KEY) ?? "[]");
    if (Array.isArray(xs)) watch = new Set(xs.filter((x): x is string => typeof x === "string").slice(0, 100));
  } catch {
    /* storage unavailable: the list just won't persist */
  }
}
function saveWatch() {
  try {
    localStorage.setItem(WATCH_KEY, JSON.stringify([...watch]));
  } catch {
    /* ignore */
  }
}
function star(tk: string): string {
  const on = watch.has(tk);
  return `<button class="star${on ? " on" : ""}" data-star="${esc(tk)}" aria-pressed="${on}" title="${on ? "Remove from" : "Add to"} watchlist" aria-label="${on ? "Remove" : "Add"} ${esc(tk)} ${on ? "from" : "to"} watchlist">${on ? "★" : "☆"}</button>`;
}

// ---------- 24 h funding persistence ----------

/** Snapshots needed before the 24 h figure is shown (about 6 hours of data). */
const MIN_PERSIST = 24;

function steadiness(m: MarketRow): number | null {
  const p = m.p24;
  return p && p.n >= MIN_PERSIST ? Math.max(p.above, p.below) / p.n : null;
}

function persCell(m: MarketRow): string {
  const p = m.p24;
  if (!p || p.n < MIN_PERSIST) return `<td class="num muted" title="Not enough history in the last 24 h yet">${DASH}</td>`;
  const hi = p.above >= p.below;
  const k = hi ? p.above : p.below;
  const share = k / p.n;
  const tip = `Over the last 24 h Omni's funding was above the other venues' median in ${p.above} of ${p.n} snapshots and below it in ${p.below}. Average gap ${apr(p.avg)}.`;
  if (share < 0.6) return `<td class="num pers" title="${tip}"><span class="muted">mixed</span> ${p.above}↑ ${p.below}↓<div class="nm">avg ${apr(p.avg)}</div></td>`;
  return `<td class="num pers" title="${tip}"><span class="${hi ? "pos" : "neg"}">${hi ? "higher" : "lower"}</span> ${k}/${p.n}<div class="nm">avg ${apr(p.avg)}</div></td>`;
}

const SORTERS: Record<string, (m: MarketRow) => number | string | null> = {
  tk: (m) => m.tk,
  mark: (m) => m.mark,
  vol: (m) => m.vol,
  oi,
  long: longShare,
  f: (m) => m.fNext,
  med: (m) => venueMedian(m.v),
  gap,
  gapAbs: (m) => {
    const g = gap(m);
    return g === null ? null : Math.abs(g);
  },
  spread: (m) => m.spread,
  o1k: (m) => m.o1k,
  o100k: (m) => m.o100k,
  h1k: (m) => m.h1k ?? null,
  h100k: (m) => m.h100k ?? null,
  d1k: (m) => diff(m.h1k, m.o1k),
  d100k: (m) => diff(m.h100k, m.o100k),
  imp: (m) => m.imp100k,
  pers: steadiness,
  chg24: (m) => m.d24?.mark ?? null,
  oi24: (m) => m.d24?.oi ?? null,
  listed: (m) => m.listed ?? null,
  voi: volOi,
  cls: (m) => `${CLASSES.indexOf(clsOf(m))}`.padStart(2, "0") + m.tk,
  ...Object.fromEntries(VENUES.map((v) => [v, (m: MarketRow) => m.v[v] ?? null])),
};

/** The market's asset class: the collector's label, or the same rules here for snapshots taken before it labelled them. */
function clsOf(m: MarketRow): AssetClass {
  return m.cls ?? classify({ tk: m.tk, base: m.base, type: m.type, name: m.name, venues: Object.keys(m.v).length })[0];
}
/** The class as a small tag; the title says which rule set it. */
function classTag(m: MarketRow): string {
  const c = clsOf(m);
  const src = m.cs ? SOURCE_LABEL[m.cs] : "rules applied in the browser";
  return `<span class="ctag c-${c}" title="${esc(src)}">${CLASS_ONE[c]}</span>`;
}
const CLASS_ONE: Record<AssetClass, string> = { crypto: "Crypto", stock: "Stock", etf: "ETF", index: "Index", commodity: "Commodity", fx: "FX", preipo: "Pre-IPO", unclassified: "Unclassified" };

/** The filter link for one class, e.g. #/?c=tradfi&sub=stock. */
function classLink(c: AssetClass, fresh = false): string {
  const q = new URLSearchParams();
  if (c === "crypto") q.set("c", "crypto");
  else if (isTradfi(c)) {
    q.set("c", "tradfi");
    q.set("sub", c);
  }
  if (fresh) q.set("new", "1");
  const qs = q.toString();
  return qs ? `#/?${qs}` : "#/";
}

function classMatch(st: ListState, m: MarketRow): boolean {
  if (!st.cls || st.cls === "all") return true;
  const c = clsOf(m);
  if (st.cls === "crypto") return c === "crypto";
  return isTradfi(c) && (!st.sub || c === st.sub);
}

function filtered(st: ListState, keep: (m: MarketRow) => boolean = () => true): MarketRow[] {
  if (!snap) return [];
  const q = st.q.trim().toUpperCase();
  const key = SORTERS[st.sort] ?? SORTERS.vol;
  return snap.markets
    .filter((m) => (st.type === "all" || m.type === st.type) && (m.vol ?? 0) >= st.minVol)
    .filter((m) => classMatch(st, m) && (!st.fresh || Boolean(m.listed)))
    .filter((m) => !q || m.tk.toUpperCase().includes(q) || m.name.toUpperCase().includes(q))
    .filter((m) => !st.steady || (steadiness(m) ?? 0) >= 0.8)
    .filter(keep)
    .sort((a, b) => {
      const x = key(a);
      const y = key(b);
      if (x === null && y === null) return a.tk.localeCompare(b.tk);
      if (x === null) return 1; // unknowns always last
      if (y === null) return -1;
      if (typeof x === "string" || typeof y === "string") return String(x).localeCompare(String(y)) * st.dir;
      return (x - y) * st.dir;
    });
}

/** Same breakpoint as the stylesheet's phone layout. */
const PHONE = matchMedia("(max-width: 760px)");

// ---------- shell ----------

function shell(active: string, body: string): string {
  const p = snap?.platform;
  const fresh = snap ? `<span title="${when(snap.t)}">updated ${ago(snap.t)}</span>` : "";
  const failed = snap ? Object.entries(snap.sources).filter(([, s]) => !s.ok).map(([k]) => (k === "omni" ? "Omni" : VENUE_LABEL[k as Venue])) : [];
  return `
<header class="top">
  <a class="brand" href="#/"><img src="/logo.svg" alt="" width="26" height="26"><span>Omni Tape</span></a>
  <nav>
    <a href="#/" class="${active === "markets" ? "on" : ""}">Markets</a>
    <a href="#/funding" class="${active === "funding" ? "on" : ""}">Funding gaps</a>
    <a href="#/cost" class="${active === "cost" ? "on" : ""}">Trade cost</a>
    <a href="#/calc" class="${active === "calc" ? "on" : ""}">Calculator</a>
    <a href="#/var" class="${active === "var" ? "on" : ""}">VAR points</a>
    <a href="#/week" class="${active === "week" ? "on" : ""}">Weekly</a>
    <a href="#/watch" class="${active === "watch" ? "on" : ""}" id="nav-watch">★ Watchlist${watch.size ? ` <span class="badge">${watch.size}</span>` : ""}</a>
    <a href="#/sources" class="${active === "sources" ? "on" : ""}" title="Data &amp; sources">Sources</a>
    <a href="#/about" class="${active === "about" ? "on" : ""}">About</a>
  </nav>
  <button class="theme" id="theme" aria-label="Toggle light or dark theme" title="Light / dark">◐</button>
</header>
${p ? kpis(active === "markets", p, fresh, failed) : ""}
<main>${body}</main>
<footer>Unofficial. Not affiliated with Variational. Data comes from public APIs (Variational Omni, Hyperliquid, dYdX, and Lighter's funding feed for Binance, Bybit and Lighter) every 15 minutes. Nothing here is trading advice. <a href="https://github.com/bars26/omni-tape">Source</a></footer>`;
}

/** Platform totals: boxes on the markets page, one line everywhere else. */
function kpis(full: boolean, p: Snapshot["platform"], fresh: string, failed: string[]): string {
  const warn = failed.length ? ` · <span class="warn">no data this round from ${failed.join(", ")}</span>` : "";
  if (!full) {
    return `<p class="strip"><span>24h volume <b>${usd(p.vol24)}</b></span><span>Open interest <b>${usd(p.oi)}</b></span><span>TVL <b>${usd(p.tvl)}</b></span><span>Markets <b>${p.markets}</b></span><span class="strip-t">${fresh}${warn}</span></p>`;
  }
  const hist = meta ? `${meta.snapshots.toLocaleString("en-US")} snapshots` : DASH;
  return `<section class="kpis top-kpis">
  <div><span>24h volume</span><b>${usd(p.vol24)}</b></div>
  <div><span>Open interest</span><b>${usd(p.oi)}</b></div>
  <div><span>TVL</span><b>${usd(p.tvl)}</b></div>
  <div class="wide-only"><span>Markets</span><b>${p.markets}</b></div>
  <div class="wide-only"><span>History</span><b>${hist}</b><small>${meta ? `since ${when(meta.first).slice(0, 10)}` : ""}</small></div>
</section>
<p class="fresh">${fresh}<span class="phone-only"> · ${p.markets} markets · ${hist}</span>${warn}</p>`;
}

function controls(st: ListState, id: string): string {
  const vols = [
    [0, "any volume"],
    [10_000, "≥ $10K / 24h"],
    [100_000, "≥ $100K / 24h"],
    [1_000_000, "≥ $1M / 24h"],
  ] as const;
  return `<div class="controls" data-for="${id}">
  <input type="search" placeholder="Search ticker or name" value="${esc(st.q)}" data-k="q" aria-label="Search">
  <select data-k="type" aria-label="Contract type">
    ${(["all", "perp", "swap"] as const).map((t) => `<option value="${t}" ${st.type === t ? "selected" : ""}>${t === "all" ? "Perps + swaps" : t === "perp" ? "Perps" : "Swaps"}</option>`).join("")}
  </select>
  <select data-k="minVol" aria-label="Minimum volume">
    ${vols.map(([v, l]) => `<option value="${v}" ${st.minVol === v ? "selected" : ""}>${l}</option>`).join("")}
  </select>
  ${st.steady === undefined ? "" : `<select data-k="steady" aria-label="Gap persistence">
    <option value="0" ${st.steady ? "" : "selected"}>Any gap</option>
    <option value="1" ${st.steady ? "selected" : ""}>Steady: one way in ≥ 80% of the last 24 h</option>
  </select>`}
</div>`;
}

function th(st: ListState, key: string, label: string, title = "", cls = "num"): string {
  const on = st.sort === key;
  return `<th class="${cls}" ${title ? `title="${esc(title)}"` : ""}><button data-sort="${key}" class="${on ? "on" : ""}">${label}${on ? (st.dir < 0 ? " ↓" : " ↑") : ""}</button></th>`;
}

/** A column whose cells carry a second figure: both can be sorted by. */
function th2(st: ListState, a: [key: string, label: string, title: string], b: [key: string, label: string, title: string]): string {
  const btn = ([key, label, title]: [string, string, string], cls: string) => {
    const on = st.sort === key;
    return `<button data-sort="${key}" class="${cls}${on ? " on" : ""}" title="${esc(title)}">${label}${on ? (st.dir < 0 ? " ↓" : " ↑") : ""}</button>`;
  };
  return `<th class="num">${btn(a, "")}<br>${btn(b, "th-sub")}</th>`;
}

function chgCell(x: number | null | undefined, fmt: (v: number | null | undefined) => string = chg): string {
  if (x === null || x === undefined) return `<td class="num muted">${DASH}</td>`;
  return `<td class="num ${x > 0 ? "pos" : x < 0 ? "neg" : ""}">${fmt(x)}</td>`;
}

function newTag(m: MarketRow): string {
  return m.listed ? ` <span class="tag new" title="First seen on Omni Tape ${when(m.listed)}; Omni publishes no listing date">NEW</span>` : "";
}

function fcell(x: number | null | undefined, title = ""): string {
  if (x === null || x === undefined) return `<td class="num muted">${DASH}</td>`;
  return `<td class="num ${x > 0 ? "pos" : x < 0 ? "neg" : ""}" ${title ? `title="${esc(title)}"` : ""}>${apr(x)}</td>`;
}

/** Omni's funding cell: perps show the one rate; swaps the long rate, with the short one in the tooltip. */
function omniFundCell(m: MarketRow): string {
  const n = m.sw?.next;
  if (m.type !== "swap" || !n) return fcell(m.fNext);
  return fcell(m.fNext, `Swap, next payment: long ${n.al !== null && n.al > 0 ? "pays" : "receives"} ${apr(n.al === null ? null : Math.abs(n.al))}/yr, short ${n.as !== null && n.as < 0 ? "pays" : "receives"} ${apr(n.as === null ? null : Math.abs(n.as))}/yr`);
}


const SWAP_EXAMPLE = 10_000;
/** Market page: the published swap payment, long and short, in dollars on $10K. */
function swapFundingBox(m: MarketRow): string {
  const n = m.sw?.next ?? null;
  const last = m.sw?.last ?? null;
  const row = (label: string, side: Side, r: SwapRates) => `<tr><td>${label}</td><td class="num">${payRate(side === "long" ? r.l : r.s)}</td><td class="num">${payWords(swapPaymentUsd(SWAP_EXAMPLE, side, r))}</td><td class="num muted">${apr(side === "long" ? r.al : r.as)}</td></tr>`;
  const table = (r: SwapRates) => `<div class="table-wrap flat"><table class="calc-table"><thead><tr><th>Side</th><th class="num">Rate for this payment</th><th class="num">On a $${SWAP_EXAMPLE.toLocaleString("en-US")} position</th><th class="num">Annualized</th></tr></thead><tbody>${row("Long", "long", r)}${row("Short", "short", r)}</tbody></table></div>`;
  const when_ = n && m.fAt ? `<p class="swap-when"><b>${payTime(m.fAt)}</b> · ${untilText(m.fAt)} · at the market's daily close (about 17:00 New York)</p>` : "";
  const lastLine = last ? ` Last payment's rates: long ${payRate(last.l)}, short ${payRate(last.s)}.` : "";
  return `<section class="chart swap-fund" id="swap-fund"><div class="chart-head"><h3>Next funding payment</h3></div>
${n ? when_ + table(n) : `<p>Omni has not published the next payment's rates yet; it does so after each payment.</p>${last ? table(last).replace("Rate for this payment", "Rate, last payment") : ""}`}
<p class="note">Swaps pay funding once per trading day, Monday to Friday, to positions open at the daily close; long and short rates are set separately. A payment that covers a weekend or holiday already includes those days (about 3×), so it is not multiplied again. A positive long rate means longs pay; a positive short rate means shorts receive.${lastLine} Source: <a href="https://docs.variational.io/omni/trading/swaps" target="_blank" rel="noopener">Omni swaps docs</a>.</p></section>`;
}

// ---------- views ----------

/** A cost in bps with its dollar amount on $100K underneath, so phones (no tooltips) see both. */
function bpsUsdCell(x: number | null | undefined): string {
  if (x === null || x === undefined || !Number.isFinite(x)) return `<td class="num muted">${DASH}</td>`;
  return `<td class="num">${bps(x)} bps<div class="nm">${costUsd(orderUsd(x))}</div></td>`;
}

// The Markets filters live in the address (#/?c=tradfi&sub=commodity&type=swap&new=1),
// so a filtered view can be linked and Back/Forward step through filter changes.
function readList() {
  const q = new URLSearchParams(location.hash.replace(/^#\/?/, "").split("?")[1] ?? "");
  const one = <T extends string>(v: string | null, ok: readonly T[], d: T): T => (v && (ok as readonly string[]).includes(v) ? (v as T) : d);
  list.cls = one(q.get("c"), ["all", "crypto", "tradfi"] as const, "all");
  list.sub = list.cls === "tradfi" ? one(q.get("sub"), TRADFI, "" as AssetClass) : "";
  list.type = one(q.get("type"), ["all", "perp", "swap"] as const, "all");
  list.fresh = q.get("new") === "1";
  list.map = q.get("view") === "map";
  list.size = q.get("size") === "vol" ? "vol" : "oi";
  list.q = q.get("q") ?? "";
  const v = Number(q.get("vol"));
  list.minVol = [10_000, 100_000, 1_000_000].includes(v) ? v : 0;
  list.sort = q.get("sort") && SORTERS[q.get("sort")!] ? q.get("sort")! : "vol";
  list.dir = q.get("dir") === "asc" ? 1 : -1;
}
function listHash(): string {
  const q = new URLSearchParams();
  if (list.cls && list.cls !== "all") q.set("c", list.cls);
  if (list.sub) q.set("sub", list.sub);
  if (list.type !== "all") q.set("type", list.type);
  if (list.fresh) q.set("new", "1");
  if (list.map) q.set("view", "map");
  if (list.map && list.size === "vol") q.set("size", "vol");
  if (list.q) q.set("q", list.q);
  if (list.minVol) q.set("vol", String(list.minVol));
  if (list.sort !== "vol" || list.dir !== -1) {
    q.set("sort", list.sort);
    q.set("dir", list.dir === 1 ? "asc" : "desc");
  }
  const qs = q.toString();
  return qs ? `#/?${qs}` : "#/";
}
function writeList(push: boolean) {
  const h = listHash();
  const cur = location.hash || "#/";
  if (h === cur) return;
  if (push) history.pushState(null, "", h);
  else history.replaceState(null, "", h);
}

function classBar(): string {
  const all = snap?.markets ?? [];
  // Counts follow the contract type, volume and search filters, so each button says what it would show.
  const base = filtered({ ...list, cls: "all", sub: "", fresh: list.fresh });
  const n = (f: (m: MarketRow) => boolean) => base.filter(f).length;
  // New markets per class, whatever the New filter says, so every button shows where the new listings are.
  const baseNew = filtered({ ...list, cls: "all", sub: "", fresh: true });
  const nNew = (f: (m: MarketRow) => boolean) => baseNew.filter(f).length;
  const newBit = (k: number) => (k ? ` <span class="new-n">· ${k} new</span>` : "");
  const seg = (k: "all" | "crypto" | "tradfi", label: string, count: number, fresh: number) =>
    `<button type="button" data-cls="${k}" class="${list.cls === k ? "on" : ""}" aria-pressed="${list.cls === k}">${label} <span class="muted">${count}</span>${list.fresh ? "" : newBit(fresh)}</button>`;
  const subs = TRADFI.map((c) => [c, n((m) => clsOf(m) === c), nNew((m) => clsOf(m) === c)] as const).filter(([c, k]) => k > 0 || list.sub === c);
  const newCount = filtered({ ...list, fresh: true }).length;
  const unc = all.filter((m) => clsOf(m) === "unclassified").length;
  return `<div class="clsbar" role="group" aria-label="Asset class">
  ${seg("all", "All", base.length, baseNew.length)}${seg("crypto", "Crypto", n((m) => clsOf(m) === "crypto"), nNew((m) => clsOf(m) === "crypto"))}${seg("tradfi", "TradFi", n((m) => isTradfi(clsOf(m))), nNew((m) => isTradfi(clsOf(m))))}
  <button type="button" data-fresh class="fresh-btn ${list.fresh ? "on" : ""}" aria-pressed="${list.fresh}">New · 7d <span class="muted">${newCount}</span></button>
</div>
${
  list.cls === "tradfi"
    ? `<div class="clsbar sub" role="group" aria-label="TradFi class"><button type="button" data-sub="" class="${!list.sub ? "on" : ""}">All TradFi</button>${subs.map(([c, k, f]) => `<button type="button" data-sub="${c}" class="${list.sub === c ? "on" : ""}">${CLASS_LABEL[c]} <span class="muted">${k}</span>${list.fresh ? "" : newBit(f)}</button>`).join("")}</div>`
    : ""
}${unc && list.cls !== "all" ? `<p class="muted small">${unc} market${unc === 1 ? "" : "s"} could not be classified and ${unc === 1 ? "shows" : "show"} only under All. <a href="#/sources">How classes are set</a></p>` : ""}`;
}

/** TradFi selected: how much of Omni's volume the matching markets carry, with the denominator shown. */
function tradfiSummary(rows: MarketRow[]): string {
  if (list.cls !== "tradfi" || !snap) return "";
  const vol = rows.reduce((a, m) => a + (m.vol ?? 0), 0);
  const total = snap.markets.reduce((a, m) => a + (m.vol ?? 0), 0);
  const what = list.sub ? CLASS_LABEL[list.sub] : "TradFi";
  return `<section class="kpis small tradfi-kpis">
  <div><span>${esc(what)} markets</span><b>${rows.length}</b><small>matching the filters above</small></div>
  <div><span>Their 24h volume</span><b>${usd(vol)}</b></div>
  <div><span>Share of Omni's 24h volume</span><b>${total > 0 ? `${((vol / total) * 100).toFixed(vol / total < 0.01 ? 2 : 1)}%` : DASH}</b><small>${usd(vol)} of ${usd(total)}, the sum of all ${snap.markets.length} markets' 24h volume at ${when(snap.t)}</small></div>
</section>`;
}

/** New listings of the last 7 days, grouped by class; each group label filters the table to it. */
function newBand(fresh: MarketRow[]): string {
  if (!fresh.length) return "";
  const groups = CLASSES.map((c) => [c, fresh.filter((m) => clsOf(m) === c)] as const).filter(([, ms]) => ms.length);
  return `<div class="newbar grouped"><span class="muted">New on Omni in the last 7 days:</span>${groups
    .map(
      ([c, ms]) =>
        `<span class="newgrp"><a href="${classLink(c, true)}" class="grp-label" title="Show new ${esc(CLASS_LABEL[c])} only">${CLASS_LABEL[c]}</a>${ms.map((m) => `<a href="#/m/${encodeURIComponent(m.tk)}" class="chip-link" title="${esc(m.name)} · first seen on Omni Tape ${when(m.listed!)}">${esc(m.tk)}</a>`).join("")}</span>`,
    )
    .join("")}<a href="#/?new=1" class="muted small">all new →</a></div>`;
}

// ---------- today's standouts and the Arc notice (markets page) ----------

function highlightBand(): string {
  if (!snap) return "";
  const h = highlights(snap.markets);
  const card = (title: string, why: string, rows: Highlight[], fmt: (v: number) => string, href: string) =>
    rows.length
      ? `<section class="hl-card"><h3 title="${esc(why)}">${title}</h3><ol>${rows
          .map((r) => `<li><a href="#/m/${encodeURIComponent(r.tk)}" title="${esc(r.name)}">${esc(r.tk)}</a><b class="${r.value > 0 ? "pos" : "neg"}">${fmt(r.value)}</b></li>`)
          .join("")}</ol><a class="hl-all" href="${href}">See all →</a></section>`
      : "";
  const vol = `vol=${HL_MIN_VOL}`;
  const cards = [
    card("Top gainers", "Largest rise in mark price over the last 24 hours", h.up, (v) => chg(v, 1), `#/?${vol}&sort=chg24&dir=desc`),
    card("Top losers", "Largest fall in mark price over the last 24 hours", h.down, (v) => chg(v, 1), `#/?${vol}&sort=chg24&dir=asc`),
    card("Open interest rising", "Largest growth in total open interest over the last 24 hours; markets with at least $1M open now and $250K a day ago", h.oi, (v) => chg(v, 0), `#/?${vol}&sort=oi24&dir=desc`),
    card("Widest funding gaps", "Omni's next funding rate minus the median of the other venues, annualized", h.gap, (v) => chg(v, 1), "#/funding"),
  ].join("");
  return cards ? `<section class="hl" aria-label="Last 24 hours on Omni"><div class="hl-head"><h2>Last 24 hours on Omni</h2><span class="muted">markets with at least ${usd(HL_MIN_VOL).replace(".00", "")} 24h volume</span></div><div class="hl-cards">${cards}</div></section>` : "";
}

/** Variational, 22 Dec 2026: Omni moves to Arc. Update the text when the migration steps are published. */
const ARC_POST = "https://www.variational.io/blog/circle-partnership";
const ARC_KEY = "omnitape:arc-notice-1"; // raise the number when the text changes, so it shows again
function arcNotice(): string {
  try {
    if (localStorage.getItem(ARC_KEY)) return "";
  } catch {
    /* storage unavailable: just show it */
  }
  return `<aside class="notice" id="arc-notice"><div><b>Omni is moving to Arc.</b> Variational <a href="${ARC_POST}" target="_blank" rel="noopener">announced it on 22 December 2026</a>: new accounts start settling on Arc in the coming weeks, and existing users will get a migration process later. As of 23 December it had not published any migration steps; when it does, follow them only from variational.io.</div><button type="button" id="arc-close" aria-label="Hide this notice" title="Hide">×</button></aside>`;
}

/** Phones: one compact card per market instead of a wide table. The whole card opens the market. */
function card(m: MarketRow, leftSub: string, right: string, rightSub: string, attrs = ""): string {
  return `<li class="mcard" ${attrs}>${star(m.tk)}<div class="mc-l"><a href="#/m/${encodeURIComponent(m.tk)}" class="tk">${esc(m.tk)}</a>${newTag(m)}<div class="mc-s">${leftSub}</div></div>
<div class="mc-r"><div>${right}</div><div class="mc-s">${rightSub}</div></div></li>`;
}
const tone = (x: number | null | undefined) => (x === null || x === undefined ? "muted" : x > 0 ? "pos" : x < 0 ? "neg" : "");
const shortName = (m: MarketRow) => esc(m.name.replace(/^Swap on /, ""));
const priceLine = (m: MarketRow) => `<b>${price(m.mark)}</b> <span class="mc-c ${tone(m.d24?.mark)}">${chg(m.d24?.mark)}</span>`;

function marketCard(m: MarketRow): string {
  return card(m, `${CLASS_ONE[clsOf(m)]} · ${shortName(m)}`, priceLine(m), `Vol ${usd(m.vol)} · Fund. ${apr(m.fNext)}`);
}

/** How long the gap has held, in words short enough for a card. */
function persText(m: MarketRow): string {
  const p = m.p24;
  if (!p || p.n < MIN_PERSIST) return "24 h: not enough data";
  const k = Math.max(p.above, p.below);
  return k / p.n < 0.6 ? "24 h: mixed" : `24 h: ${p.above >= p.below ? "higher" : "lower"} ${k}/${p.n}`;
}
function fundingCard(m: MarketRow): string {
  const g = gap(m);
  return card(m, persText(m), `<span class="mc-k">Gap</span> <b class="${tone(g)}">${g === null ? DASH : chg(g, Math.abs(g) >= 1 ? 0 : 1)}</b>`, `Omni ${apr(m.fNext)} · others ${apr(venueMedian(m.v))}`);
}
function costCard(m: MarketRow): string {
  const d = diff(m.h100k, m.o100k);
  const who =
    d === null
      ? m.o100k !== null && (m.h100k === null || m.h100k === undefined)
        ? `<span class="tag omni">Omni</span> <span class="muted">only quote</span>`
        : DASH
      : Math.abs(d) < 0.5
        ? `<span class="muted">about even</span>`
        : `<span class="tag ${d > 0 ? "omni" : "hl"}">${d > 0 ? "Omni" : "HL"}</span> by ${bps(Math.abs(d))} bps`;
  const pair = (o: number | null | undefined, h: number | null | undefined, none: string) => `Omni ${bps(o)} · HL ${h === null || h === undefined ? none : bps(h)}`;
  return card(m, `$1K: ${pair(m.o1k, m.h1k, DASH)}`, who, `$100K: ${pair(m.o100k, m.h100k, "thin")}`);
}

type CardSort = [key: string, dir: 1 | -1, label: string];
const FUNDING_SORTS: CardSort[] = [
  ["gapAbs", -1, "Widest gap"],
  ["gap", -1, "Omni highest above others"],
  ["gap", 1, "Omni furthest below others"],
  ["pers", -1, "Steadiest over 24 h"],
  ["f", -1, "Highest Omni funding"],
  ["f", 1, "Lowest Omni funding"],
  ["vol", -1, "Highest volume"],
  ["tk", 1, "Name, A to Z"],
];
const COST_SORTS: CardSort[] = [
  ["vol", -1, "Highest volume"],
  ["d100k", -1, "Omni cheaper by most, $100K"],
  ["d100k", 1, "Hyperliquid cheaper by most, $100K"],
  ["d1k", -1, "Omni cheaper by most, $1K"],
  ["o100k", 1, "Lowest Omni cost, $100K"],
  ["tk", 1, "Name, A to Z"],
];
const CARD_SORTS: CardSort[] = [
  ["vol", -1, "Highest volume"],
  ["chg24", -1, "Biggest gain, 24 h"],
  ["chg24", 1, "Biggest fall, 24 h"],
  ["oi", -1, "Largest open interest"],
  ["oi24", -1, "Open interest rising"],
  ["f", -1, "Highest funding"],
  ["f", 1, "Lowest funding"],
  ["imp", 1, "Cheapest to buy $100K"],
  ["tk", 1, "Name, A to Z"],
];
/** The cards have no column headers to click, so phones get the sort as a menu. */
function cardSort(st: ListState, sorts: CardSort[]): string {
  const cur = `${st.sort}:${st.dir}`;
  const known = sorts.some(([k, d]) => `${k}:${d}` === cur);
  return `<label class="card-sort">Sort <select id="card-sort">${known ? "" : `<option value="${cur}" selected>Custom</option>`}${sorts.map(([k, d, l]) => `<option value="${k}:${d}" ${`${k}:${d}` === cur ? "selected" : ""}>${l}</option>`).join("")}</select></label>`;
}

// ---------- heatmap (markets page) ----------

const HEAT_MAX = 60; // smaller boxes would be unreadable slivers
const heatSize = (m: MarketRow) => (list.size === "vol" ? m.vol : oi(m)) ?? 0;
const heatWord = () => (list.size === "vol" ? "24h volume" : "open interest");
const heatRows = (rows: MarketRow[]) => rows.filter((m) => heatSize(m) > 0).sort((a, b) => heatSize(b) - heatSize(a)).slice(0, HEAT_MAX);

function viewSwitch(rows: MarketRow[]): string {
  const seg = (on: boolean, attr: string, label: string) => `<button type="button" ${attr} class="${on ? "on" : ""}" aria-pressed="${on}">${label}</button>`;
  return `<div class="viewbar"><div class="seg" role="group" aria-label="View">${seg(!list.map, 'data-view="list"', PHONE.matches ? "List" : "Table")}${seg(Boolean(list.map), 'data-view="map"', "Heatmap")}</div>${
    list.map
      ? `<div class="seg" role="group" aria-label="Box size">${seg(list.size !== "vol", 'data-size="oi"', "Size: open interest")}${seg(list.size === "vol", 'data-size="vol"', "Size: 24h volume")}</div>${heatRows(rows).length ? `<button type="button" class="link" id="heat-save">Save as image</button>` : ""}`
      : ""
  }</div>`;
}

function heatBox(rows: MarketRow[]): string {
  const top = heatRows(rows);
  if (!top.length) return `<p class="muted">No market matches these filters.</p>`;
  const all = rows.reduce((a, m) => a + heatSize(m), 0);
  const part = top.reduce((a, m) => a + heatSize(m), 0);
  return `<div class="heat" id="heat"></div>
<div class="heat-key"><span>−${HEAT_FULL * 100}%</span><i style="background:linear-gradient(90deg, ${heatColor(-1)}, ${heatColor(0)}, ${heatColor(1)})"></i><span>+${HEAT_FULL * 100}%</span><span>24 h price change; stronger moves keep the end colour</span></div>
<p class="note">Box size = ${heatWord()}. ${top.length < rows.length ? `The ${top.length} largest of ${rows.length} markets, ${((part / all) * 100).toFixed(0)}% of their ${heatWord()}.` : ""} The same numbers are in the ${PHONE.matches ? "list" : "table"} view.</p>`;
}

/** The heatmap as SVG text: on the page with links, in the saved image without. Colours are inline so the image needs no stylesheet. */
function heatSvg(rows: MarketRow[], box: { x: number; y: number; w: number; h: number }, links: boolean): string {
  const top = heatRows(rows);
  const groups = CLASSES.map((c) => ({ c, ms: top.filter((m) => clsOf(m) === c) }))
    .filter((g) => g.ms.length)
    .map((g) => ({ ...g, sum: g.ms.reduce((a, m) => a + heatSize(m), 0) }))
    .sort((a, b) => b.sum - a.sum);
  const single = groups.length === 1;
  const HEAD = 17;
  return squarify(groups.map((g) => g.sum), box)
    .map((r, i) => {
      const g = groups[i];
      const head = !single && r.h > 50 && r.w > 44 ? HEAD : 0;
      const label = head ? `<text x="${(r.x + 4).toFixed(1)}" y="${(r.y + 12.5).toFixed(1)}" class="heat-g" font-size="11" font-weight="600">${fitText(CLASS_LABEL[g.c], r.w - 6, 11)}</text>` : "";
      const cells = squarify(g.ms.map(heatSize), { x: r.x, y: r.y + head, w: r.w, h: r.h - head })
        .map((q, k) => heatCell(g.ms[k], q, links))
        .join("");
      return label + cells;
    })
    .join("");
}

/** Text cut to a width, at about 0.62 em a character; "" when not even three letters fit. */
function fitText(s: string, w: number, size: number): string {
  const n = Math.floor(w / (size * 0.62));
  return s.length <= n ? esc(s) : n >= 4 ? `${esc(s.slice(0, n - 1))}…` : "";
}

function heatCell(m: MarketRow, q: { x: number; y: number; w: number; h: number }, links: boolean): string {
  const w = Math.max(0, q.w - 2); // a 2 px gap keeps neighbours apart
  const h = Math.max(0, q.h - 2);
  if (w < 1 || h < 1) return "";
  const c = m.d24?.mark ?? null;
  // The largest name size that fits; the full ticker only where it fits whole.
  const short = m.tk.replace(/-(PERP|SWAP)$/, "");
  const at = (s: string) => Math.min(26, (w - 8) / (s.length * 0.7), h / 2.7);
  const full = at(m.tk) >= 12;
  const name = full ? m.tk : short;
  const fs = at(name);
  const pc = c !== null && Math.abs(c) < 0.0005 ? "0.0%" : chg(c, 1);
  const ps = Math.max(9, Math.min(fs * 0.72, (w - 6) / (pc.length * 0.6)));
  const cx = (q.x + 1 + w / 2).toFixed(1);
  const cy = q.y + 1 + h / 2;
  const two = fs >= 8.5 && h >= fs + ps + 6;
  const text =
    fs >= 8.5
      ? `<text x="${cx}" y="${(cy + (two ? -1 : fs * 0.35)).toFixed(1)}" text-anchor="middle" font-size="${fs.toFixed(1)}" font-weight="600" fill="#fff">${esc(name)}</text>${two ? `<text x="${cx}" y="${(cy + ps + 1).toFixed(1)}" text-anchor="middle" font-size="${ps.toFixed(1)}" fill="#fff">${pc}</text>` : ""}`
      : "";
  const rect = `<rect x="${(q.x + 1).toFixed(1)}" y="${(q.y + 1).toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" rx="3" fill="${heatColor(c)}"/>${text}`;
  return links ? `<a href="#/m/${encodeURIComponent(m.tk)}" data-heat="${esc(m.tk)}" aria-label="${esc(m.tk)}, ${pc} in 24 hours, ${heatWord()} ${usd(heatSize(m))}">${rect}</a>` : rect;
}

let heatWatch: ResizeObserver | null = null;
function fillHeat() {
  heatWatch?.disconnect();
  heatWatch = null;
  const host = document.getElementById("heat");
  if (!host) return;
  const rows = filtered(list);
  let drawn = 0;
  const redraw = () => {
    const w = Math.round(host.clientWidth);
    if (w < 40 || w === drawn) return;
    drawn = w;
    const h = PHONE.matches ? 540 : Math.round(Math.min(600, Math.max(420, w * 0.5)));
    host.innerHTML = `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="group" aria-label="Heatmap of Omni markets by ${heatWord()}">${heatSvg(rows, { x: 0, y: 0, w, h }, true)}</svg><div class="tip" hidden></div>`;
  };
  redraw();
  heatWatch = new ResizeObserver(redraw);
  heatWatch.observe(host);

  const show = (a: Element | null | undefined) => {
    const tip = host.querySelector<HTMLElement>(".tip");
    if (!tip) return;
    const m = a && snap?.markets.find((x) => x.tk === (a as SVGAElement).dataset.heat);
    if (!a || !m) return void (tip.hidden = true);
    const row = (k: string, v: string) => `<div>${k}<b>${v}</b></div>`;
    tip.innerHTML = `<div class="tip-t">${esc(m.tk)} · ${shortName(m)}</div>${row("Mark", price(m.mark))}${row("24 h", chg(m.d24?.mark))}${row("24h volume", usd(m.vol))}${row("Open interest", usd(oi(m)))}${row("Funding", apr(m.fNext))}`;
    tip.hidden = false;
    const r = a.getBoundingClientRect();
    const b = host.getBoundingClientRect();
    const right = r.right - b.left + 6;
    tip.style.left = `${Math.max(0, right + tip.offsetWidth <= b.width ? right : r.left - b.left - tip.offsetWidth - 6)}px`;
    tip.style.top = `${Math.max(0, Math.min(r.top - b.top, b.height - tip.offsetHeight))}px`;
  };
  host.onpointermove = (ev) => ev.pointerType === "mouse" && show((ev.target as Element).closest("[data-heat]"));
  host.onpointerleave = () => show(null);
  host.addEventListener("focusin", (ev) => show((ev.target as Element).closest("[data-heat]")));
  host.addEventListener("focusout", () => show(null));
}

/** 1200 × 675 PNG of the current heatmap, titled and dated, for posting. */
async function saveHeat(btn: HTMLButtonElement) {
  if (!snap) return;
  const W = 1200;
  const H = 675;
  const what = list.sub ? CLASS_LABEL[list.sub] : list.cls === "crypto" ? "Crypto" : list.cls === "tradfi" ? "TradFi" : "All markets";
  const kx = W - 24 - 200;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W * 2}" height="${H * 2}" font-family="system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif"><style>.heat-g{fill:#b6b9c4}</style>
<defs><linearGradient id="k"><stop offset="0" stop-color="${heatColor(-1)}"/><stop offset=".5" stop-color="${heatColor(0)}"/><stop offset="1" stop-color="${heatColor(1)}"/></linearGradient></defs>
<rect width="${W}" height="${H}" fill="#0f1014"/>
<text x="24" y="40" font-size="24" font-weight="700" fill="#fff">Variational Omni, last 24 hours</text>
<text x="24" y="62" font-size="14" fill="#b6b9c4">${esc(what)} · box size = ${heatWord()} · ${when(snap.t)}</text>
<rect x="${kx}" y="30" width="200" height="10" rx="5" fill="url(#k)"/>
<text x="${kx}" y="58" font-size="12" fill="#b6b9c4">−${HEAT_FULL * 100}%</text><text x="${W - 24}" y="58" font-size="12" text-anchor="end" fill="#b6b9c4">+${HEAT_FULL * 100}%</text><text x="${kx + 100}" y="58" font-size="12" text-anchor="middle" fill="#b6b9c4">24 h price</text>
${heatSvg(filtered(list), { x: 23, y: 78, w: W - 46, h: H - 78 - 36 }, false)}
<text x="24" y="${H - 13}" font-size="13" fill="#b6b9c4">omni-tape.vercel.app</text><text x="${W - 24}" y="${H - 13}" font-size="13" text-anchor="end" fill="#b6b9c4">Unofficial. Not trading advice.</text></svg>`;
  const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const cv = document.createElement("canvas");
    cv.width = W * 2;
    cv.height = H * 2;
    cv.getContext("2d")!.drawImage(img, 0, 0, W * 2, H * 2);
    const png = await new Promise<Blob | null>((ok) => cv.toBlob(ok, "image/png"));
    if (!png) throw new Error("no image");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(png);
    a.download = `omni-heatmap-${when(snap.t).slice(0, 16).replace(/[ :]/g, "-")}.png`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
    btn.textContent = "Saved";
  } catch {
    btn.textContent = "Could not make the image";
  } finally {
    URL.revokeObjectURL(url);
    setTimeout(() => (btn.textContent = "Save as image"), 2500);
  }
}

// ---------- 7-day price lines (markets table) ----------

let sparks: Promise<Sparks | null> | null = null;
async function fillSparks() {
  const cells = document.querySelectorAll<HTMLElement>("[data-sp]");
  if (!cells.length) return;
  sparks ??= getJson<Sparks>("sparks.json").catch(() => null);
  const s = await sparks;
  cells.forEach((el) => {
    const x = s?.m[el.dataset.sp!];
    if (!x) return void (el.innerHTML = `<span class="muted">${DASH}</span>`);
    const span = x.d >= 6.5 ? "7 days" : `${x.d < 1.5 ? "1 day" : `${Math.round(x.d)} days`}, all the history there is`;
    el.innerHTML = `<svg class="spark" width="96" height="26" viewBox="0 0 96 26" role="img" aria-label="${chg(x.c, 1)} over ${span}"><title>${chg(x.c, 1)} over ${span}</title><path d="${sparkPath(x.y, 96, 26)}" fill="none" stroke="var(${x.c >= 0 ? "--pos" : "--neg"})" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round"/></svg>`;
  });
}

function viewMarkets(): string {
  readList();
  const rows = filtered(list);
  const phone = PHONE.matches;
  const body = phone || list.map ? "" : rows
    .slice(0, 400)
    .map((m) => {
      const ls = longShare(m);
      const o24 = m.d24?.oi;
      const vo = volOi(m);
      return `<tr>
  <td class="mk">${star(m.tk)}<a href="#/m/${encodeURIComponent(m.tk)}" class="tk">${esc(m.tk)}</a> ${classTag(m)}${newTag(m)}<div class="nm">${esc(m.name)}</div></td>
  <td class="sp" data-sp="${esc(m.tk)}"></td>
  <td class="num">${price(m.mark)}</td>
  ${chgCell(m.d24?.mark)}
  <td class="num">${usd(m.vol)}<div class="nm">${vo === null ? DASH : `${vo.toFixed(vo < 10 ? 1 : 0)}× OI`}</div></td>
  <td class="num">${usd(oi(m))}<div class="nm ${o24 ? (o24 > 0 ? "pos" : "neg") : ""}">${chg(o24, 1)}</div></td>
  <td class="num"><span class="skew" style="--l:${ls === null ? 0.5 : ls}" title="long ${pct(ls)} / short ${ls === null ? DASH : pct(1 - ls)}"></span>${pct(ls)}</td>
  ${omniFundCell(m)}
  ${fcell(venueMedian(m.v))}
  <td class="num">${bps(m.spread)}</td>
  ${bpsUsdCell(m.imp100k)}
</tr>`;
    })
    .join("");
  const fresh = (snap?.markets ?? []).filter((m) => m.listed).sort((a, b) => b.listed! - a.listed!);
  return `<div class="mk-page${list.q ? " searching" : ""}">
${arcNotice()}
<div class="mk-find">${controls(list, "list")}<a href="#/watch" class="chip-link watch-link">★ Watchlist${watch.size ? ` (${watch.size})` : ""}</a></div>
<details class="pwrap" id="pwrap" open><summary>Platform charts: TVL, open interest, volume</summary><section class="platform" id="platform"></section></details>
${highlightBand()}
${newBand(fresh)}
${classBar()}
${tradfiSummary(rows)}
<p class="count">${rows.length} market${rows.length === 1 ? "" : "s"}${rows.length > 400 && !list.map ? " (first 400 shown)" : ""}${list.fresh ? " · new = first seen on Omni Tape in the last 7 days (Omni publishes no listing date)" : ""}</p>
${viewSwitch(rows)}
${list.map ? heatBox(rows) : phone ? `${cardSort(list, CARD_SORTS)}<ul class="mcards">${rows.slice(0, 400).map(marketCard).join("")}</ul>` : `<div class="table-wrap"><table class="mk-table">
<thead><tr>
  ${th(list, "tk", "Market", "", "")}
  <th title="Mark price over the last 7 days, one point per 4 hours">Last 7 days</th>
  ${th(list, "mark", "Mark")}
  ${th(list, "chg24", "24 h", "Mark price change over the last 24 hours")}
  ${th2(list, ["vol", "24h vol", "24h volume"], ["voi", "vs OI", "24h volume divided by open interest: how many times the open positions turned over in a day"])}
  ${th2(list, ["oi", "Open int.", "Open interest, long plus short"], ["oi24", "24 h change", "Change in total open interest over the last 24 hours"])}
  ${th(list, "long", "Long share", "Share of open interest that is long")}
  ${th(list, "f", "Funding", "Omni's next funding rate, annualized")}
  ${th(list, "med", "Elsewhere", "Median annualized funding on Hyperliquid, dYdX, Binance, Bybit and Lighter")}
  ${th(list, "spread", "Spread", "Base bid/ask spread in basis points")}
  ${th(list, "imp", "Buy $100K", "Price impact of buying $100K on Omni: its indicative $100K ask versus mid, in basis points (1 bps = $10 on $100K). Buy side only; selling and the round trip are on the Trade cost page.")}
</tr></thead><tbody>${body}</tbody></table></div>`}
</div>`;
}

function viewFunding(): string {
  const rows = filtered(gaps, (m) => m.fNext !== null && Object.keys(m.v).length > 0);
  const body = rows
    .slice(0, 300)
    .map(
      (m) => `<tr>
  <td class="mk">${star(m.tk)}<a href="#/m/${encodeURIComponent(m.tk)}" class="tk">${esc(m.tk)}</a><div class="nm">${usd(m.vol)} / 24h</div></td>
  ${fcell(m.fNext)}
  ${VENUES.map((v) => fcell(m.v[v])).join("")}
  ${fcell(gap(m))}
  ${persCell(m)}
</tr>`,
    )
    .join("");
  return `<div class="lede"><h1>Funding gaps</h1><p>Omni's next funding rate next to the same market on other venues, all annualized. <b>Gap</b> is Omni minus the median of the others. Rates move every interval, venues pay on different schedules (Omni: 1–8 h), and a gap says nothing about fees, spread or the cost of holding both sides. <b>Last 24 h</b> tells a one-off spike from a gap that has held for hours: "higher 89/96" means Omni was above the others in 89 of the last 96 snapshots.</p></div>
${controls(gaps, "gaps")}
<p class="count">${rows.length} markets listed on Omni and at least one other venue${gaps.steady ? ", with a gap that held one way in at least 80% of the last 24 h" : ""}</p>
${PHONE.matches ? `${cardSort(gaps, FUNDING_SORTS)}<ul class="mcards">${rows.slice(0, 300).map(fundingCard).join("")}</ul>` : `<div class="table-wrap"><table>
<thead><tr>
  ${th(gaps, "tk", "Market", "", "")}
  ${th(gaps, "f", "Omni")}
  ${VENUES.map((v) => th(gaps, v, VENUE_LABEL[v])).join("")}
  ${th(gaps, "gapAbs", "Gap", "Omni minus the median of the other venues; sorted by size")}
  ${th(gaps, "pers", "Last 24 h", "How often Omni's funding sat above (or below) the other venues' median over the last 24 h of 15-minute snapshots; sorted by how one-sided it was")}
</tr></thead><tbody>${body}</tbody></table></div>`}`;
}

function costCell(x: number | null | undefined, thin = false): string {
  if (x === null || x === undefined) return `<td class="num muted">${thin ? '<span title="Hyperliquid\'s visible book cannot fill this size">thin</span>' : DASH}</td>`;
  return `<td class="num">${bps(x)}</td>`;
}

function winner(d: number | null, h: number | null | undefined, o: number | null | undefined): string {
  if (d === null) {
    if ((h === null || h === undefined) && o !== null && o !== undefined) return `<td><span class="tag omni">Omni</span> <span class="muted">only quote</span></td>`;
    return `<td class="muted">${DASH}</td>`;
  }
  if (Math.abs(d) < 0.5) return `<td class="muted">about even</td>`;
  return d > 0
    ? `<td><span class="tag omni">Omni</span> by ${bps(d)} bps</td>`
    : `<td><span class="tag hl">Hyperliquid</span> by ${bps(-d)} bps</td>`;
}

function viewCost(): string {
  const rows = filtered(costs, (m) => m.o1k !== null && m.h1k !== undefined && m.h1k !== null);
  const omniWins = rows.filter((m) => (diff(m.h100k, m.o100k) ?? 0) > 0).length;
  const compared = rows.filter((m) => diff(m.h100k, m.o100k) !== null).length;
  const body = rows
    .slice(0, 300)
    .map(
      (m) => `<tr>
  <td class="mk">${star(m.tk)}<a href="#/m/${encodeURIComponent(m.tk)}" class="tk">${esc(m.tk)}</a><div class="nm">${usd(m.vol)} / 24h on Omni</div></td>
  ${costCell(m.o1k)}${costCell(m.h1k)}${winner(diff(m.h1k, m.o1k), m.h1k, m.o1k)}
  ${costCell(m.o100k)}${costCell(m.h100k, true)}${winner(diff(m.h100k, m.o100k), m.h100k, m.o100k)}
</tr>`,
    )
    .join("");
  return `<div class="lede"><h1>Trade cost</h1><p>What a market order costs, in basis points of each venue's own mid price, averaged over buying and selling, fees included. Omni charges no trading fee and earns on the spread; Hyperliquid's base-tier taker fee is 4.5 bps. Omni's numbers are its <b>indicative</b> quotes: the firm quote you get on submit can be better or worse. Hyperliquid's come from its order book at the same moment. Each market's page also checks Lighter's book live.</p></div>
${controls(costs, "costs")}
<p class="count">${rows.length} markets on both venues${compared ? ` · at $100K Omni is cheaper on ${omniWins} of ${compared} where both can fill` : ""}</p>
${PHONE.matches ? `${cardSort(costs, COST_SORTS)}<ul class="mcards">${rows.slice(0, 300).map(costCard).join("")}</ul>` : `<div class="table-wrap"><table>
<thead><tr>
  ${th(costs, "tk", "Market", "", "")}
  ${th(costs, "o1k", "Omni $1K", "Omni one-way cost for $1K, bps")}
  ${th(costs, "h1k", "Hyperliquid $1K", "Hyperliquid one-way cost for $1K incl. 4.5 bps taker fee, bps")}
  ${th(costs, "d1k", "Cheaper at $1K", "Sorted by Hyperliquid minus Omni", "")}
  ${th(costs, "o100k", "Omni $100K", "Omni one-way cost for $100K, bps")}
  ${th(costs, "h100k", "Hyperliquid $100K", "Hyperliquid one-way cost for $100K incl. fee, bps")}
  ${th(costs, "d100k", "Cheaper at $100K", "Sorted by Hyperliquid minus Omni", "")}
</tr></thead><tbody>${body}</tbody></table></div>`}`;
}

/** Every number on the site: what it is, where it comes from, and how it is worked out. */
function viewSources(): string {
  const raw = (f: string) => `<a href="https://github.com/${REPO}/blob/data/${f}" target="_blank" rel="noopener"><code>${f}</code></a>`;
  const ms = snap?.markets ?? [];
  const bySrc = new Map<string, number>();
  for (const m of ms) {
    const k = m.cs ?? "computed in the browser";
    bySrc.set(k, (bySrc.get(k) ?? 0) + 1);
  }
  const doc = (path: string, label: string) => `<a href="https://docs.variational.io/${path}" target="_blank" rel="noopener">${label}</a>`;
  const row = (what: string, src: string, how: string) => `<tr><td><b>${what}</b></td><td>${src}</td><td>${how}</td></tr>`;
  return `<article class="prose wide">
<h1>Data &amp; sources</h1>
<p>Where each number on Omni Tape comes from and how it is worked out. Everything is read from public APIs every 15 minutes and kept on the ${raw("")} data branch, so any figure can be checked against the file it came from. Snapshot shown: ${snap ? when(snap.t) : DASH}.</p>
<h2>Markets</h2>
<div class="table-wrap flat"><table class="src-table"><thead><tr><th>Number</th><th>Source</th><th>How</th></tr></thead><tbody>
${row("Mark, 24h volume, open interest", `Omni ${doc("technical-documentation/api", "/metadata/v2/stats")}`, "As published. Long share = long OI ÷ (long + short OI). Vol/OI = 24h volume ÷ total OI.")}
${row("Funding (perps)", "Omni stats: <code>funding.next.annualized_rate</code>, <code>interval_rate</code>, <code>interval_seconds</code>", `Annualized for the table. One payment = annual × interval ÷ 365 days (${doc("omni/trading/funding-rates", "funding docs")}); positive means longs pay.`)}
${row("Funding (swaps)", "Omni stats: <code>interval_long_rate</code>, <code>interval_short_rate</code>, <code>next_timestamp</code>", `Separate long and short rates, one payment per trading day at the 17:00 ET close; positive long = longs pay, positive short = shorts receive (${doc("omni/trading/swaps", "swaps docs")}). Never derived from each other.`)}
${row("Elsewhere", "Hyperliquid and dYdX APIs; Binance, Bybit and Lighter via Lighter's funding feed", "Median of the venues that list the same base symbol, annualized.")}
${row("Last 7 days, heatmap", `Omni Tape's own archive (${raw("sparks.json")}, ${raw("latest.json")})`, `The small line is the last mark price in each 4 hours, scaled to that market's own low and high; green or red by the change over the window. Heatmap boxes are sized by open interest or 24h volume and coloured by the 24 h price change, with full colour from ±${HEAT_FULL * 100}%.`)}
${row("Spread, buy $100K, cost", `Omni quotes (base, $1K, $100K, $1M on major markets) with <code>quotes.updated_at</code>; Hyperliquid order books`, "One-way cost = average of buying and selling the size against the base mid, fee included (Omni charges none; Hyperliquid 4.5 bps). Between quoted sizes the cost is interpolated and labelled; above the largest quote it is not priced.")}
${row("New · 7d", "Omni Tape's own archive (" + raw("listings.json") + ")", "Omni publishes no listing date, so a market is new when Omni Tape first saw it in the last 7 days. Markets present on the archive's first day are not new, and a market that comes back after a gap keeps its first date.")}
</tbody></table></div>
<h2>Asset classes</h2>
<p>Omni's API has no asset-class field, so each market gets one from a short list of rules, in this order, kept in ${raw("classes.json")} with the rule that set it. Contract type (perp or swap) is a separate filter.</p>
<ol>
<li><b>Omni's docs:</b> the ${doc("omni/trading/swaps#instrument-reference", "swaps instrument reference")} (commodities, indices, FX), the ${doc("omni/trading/tradfi", "TradFi perps underlying table")} (BZ, CL, COPPER, NATGAS, XAU, XAG, XPD, XPT, US500) and the ${doc("omni/trading/pre-ipo-perpetuals", "pre-IPO page")} (OPENAI, ANT).</li>
<li><b>The market's name:</b> fund wording (ETF, iShares, SPDR, ProShares, Direxion, Invesco…) means an ETF; a company suffix (Inc., Corp., Ltd, plc, N.V., Holdings…) or a company listed by hand because its name has none (Johnson &amp; Johnson) means a stock. A swap whose ticker is two currency codes (GBPUSD) is FX.</li>
<li><b>Crypto evidence:</b> listed on a crypto perp venue we read, or its name or ticker matches a coin on <a href="https://docs.coingecko.com/reference/coins-list" target="_blank" rel="noopener">CoinGecko's coin list</a>.</li>
<li>Anything else is <b>Unclassified</b> and shows only under All.</li>
</ol>
<p>Now: ${[...bySrc.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${esc(SOURCE_LABEL[k as ClassSource] ?? k)} ${n}`).join(" · ")}. TradFi volume share = the matching markets' 24h volume ÷ the sum of all markets' 24h volume in the same snapshot.</p>
<h2>Calculator: perp vs swap</h2>
<p>Pairs are listed by hand from Omni's docs, never matched by ticker: ${PAIRS.map((p) => `${p.perp} vs ${p.swap} (${MATCH_LABEL[p.match].toLowerCase()})`).join("; ")}. Not paired: ${NOT_PAIRED.map((x) => `${x.tk} (${esc(x.why)})`).join("; ")}.</p>
<p>Open and close use the one-way cost at the position size from that moment's quotes. Perp funding counts each payment inside the hold at the current rate and, separately, at the last 24 hours' average. Swap funding counts the published next payment for the chosen side, once; later payments are shown as not published yet, and no difference is shown while a total is partial. Swap hours follow the docs' New York schedule (DST handled by the browser's time-zone data); exchange holidays are not checked. Quotes older than 30 minutes at snapshot time are not priced.</p>
<h2>Weekly</h2>
<p>The TradFi cost check takes every 15-minute snapshot of the week in which both XAU-PERP and XAU-SWAP had quotes and the swap's next rate, and the swap was open at entry and 24 hours later, and prices a 24 h long with what was known at that moment. It reports medians, the count and the time range. Swap rates are recorded from 2 Dec 2026. Omni's share of on-chain perp volume adds each venue's own 24h figure: Omni stats, Hyperliquid <code>metaAndAssetCtxs</code> (main dex), Lighter <code>orderBookDetails</code>, dYdX indexer; Binance and Bybit are left out. Files: ${raw("digest/latest.json")} and one per ISO week, ${raw("volumes.json")}.</p>
<h2>VAR page</h2>
<p>Your drop = your points ÷ total points × FDV × airdrop share. The 32% share and the 150K weekly points are official; the 11.1M total is our estimate (see the page's Assumptions). Prediction-market figures come from Polymarket's public Gamma API (${raw("polymarket.json")}): "Yes" prices of the FDV markets, with the 50% point interpolated on a log scale between strikes.</p>
<h2>Files</h2>
<p>${["latest.json", "meta.json", "platform.csv", "m/BTC-PERP.csv", "sparks.json", "listings.json", "classes.json", "volumes.json", "polymarket.json", "digest/latest.json"].map(raw).join(" · ")}</p>
</article>`;
}

function viewAbout(): string {
  return `<article class="prose">
<h1>About Omni Tape</h1>
<p><a href="https://omni.variational.io">Variational Omni</a> publishes one read-only endpoint, <code>/metadata/v2/stats</code>, with the current state of every market: mark price, 24h volume, long and short open interest, funding, and quotes at three sizes. It has no history.</p>
<p>Omni Tape keeps one. A GitHub Actions job takes a snapshot every 15 minutes and stores it as plain CSV on the <a href="https://github.com/bars26/omni-tape/tree/data"><code>data</code> branch</a>, one file per market. The last 7 days keep every snapshot, the last 30 days keep one per hour, and older history one per 4 hours.</p>
<p>Each snapshot also records the same market's funding on Hyperliquid and dYdX (from their public APIs) and on Binance, Bybit and Lighter (from Lighter's public funding feed, which reports 8-hour rates). Every rate is converted to an annual percentage so they compare directly. Small coins listed in multiples (kPEPE, 1000PEPE) are matched to their base symbol: a funding rate does not depend on the multiple.</p>
<h2>Use the data</h2>
<p>Everything is public and needs no key:</p>
<ul>
<li><code>${DATA}/latest.json</code>: the newest snapshot</li>
<li><code>${DATA}/m/BTC-PERP.csv</code>: one market's history</li>
<li><code>${DATA}/platform.csv</code>: platform totals</li>
</ul>
<h2>Limits</h2>
<ul>
<li>A missing value means the source did not report it; it is never filled with zero.</li>
<li>Omni's API sometimes leaves out part of its market list. Such an answer is asked for again and, if still partial, not recorded; the one stored before this check (21 Dec 2026, 22:00 UTC) is in the CSVs but left out of the platform charts.</li>
<li>Omni swaps (indices, commodities) are not compared with other venues.</li>
<li>Trade cost: Omni's quotes are indicative, not firm. Hyperliquid shows only 20 price levels at full precision; when that cannot fill $100K the cost is read from its grouped book, whose prices are rounded away from mid, so it can overstate the cost slightly but never understate it. "Thin" means even the grouped book could not fill the size. Fees are base tier (Hyperliquid 4.5 bps taker) and standard account (Lighter 0).</li>
<li>Unofficial and unaffiliated. Not trading advice.</li>
</ul>
<h2>Visit counts</h2>
<p>To see which pages are used, the site counts page views with <a href="https://vercel.com/docs/analytics/privacy-policy" target="_blank" rel="noopener">Vercel Web Analytics</a>: no cookies, and only the page's name (for example <code>/var</code> or <code>/m/BTC-PERP</code>), the referring site, country and device type. The points, volumes and filters in your link are never sent, and the watchlist stays in your browser.</p>
</article>`;
}

/** "Compare perp & swap" on markets with a verified counterpart in the snapshot. */
function comparePairLink(tk: string): string {
  const p = pairOf(tk);
  if (!p || !livePairs(snap?.markets ?? []).includes(p)) return "";
  return ` · <a href="${compareLink(p.key, "long", 10_000, 24, "h")}">Compare perp &amp; swap: ${esc(p.perp)} vs ${esc(p.swap)} →</a>`;
}

/** A market's address for posts: it has its own card, then opens #/m/<ticker>. */
const shareLink = (tk: string) => `${location.origin}${sharePath(tk, snap?.t ?? 0)}`;

async function viewMarket(tk: string): Promise<void> {
  const m = snap?.markets.find((x) => x.tk === tk);
  app.innerHTML = shell(
    "",
    `<div class="lede"><a href="#/" class="back">← Markets</a><h1>${m ? star(tk) : ""}${esc(tk)}</h1><p class="muted">${m ? esc(m.name) : "Not in the latest snapshot."}</p></div>
${m ? `<p class="share-row"><a class="link" id="m-x" target="_blank" rel="noopener" href="https://x.com/intent/post?text=${encodeURIComponent(shareText(m))}&url=${encodeURIComponent(shareLink(tk))}">Share on X</a><button type="button" class="link" id="m-copy">Copy link</button><span class="muted">posts with a picture of these numbers</span></p>` : ""}
${m ? `<section class="kpis small">
  <div><span>Mark</span><b>${price(m.mark)}</b></div>
  <div><span>24h volume</span><b>${usd(m.vol)}</b></div>
  <div><span>Open interest</span><b>${usd(oi(m))}</b><small>${pct(longShare(m))} long</small></div>
  ${
    m.type === "swap"
      ? `<div><span>Funding (ann.)</span><b>L ${apr(m.sw?.next?.al ?? m.sw?.last?.al)} · S ${apr(m.sw?.next?.as ?? m.sw?.last?.as)}</b><small>${m.fAt && m.sw?.next ? `next ${payTime(m.fAt)}` : "once per trading day"}</small></div>`
      : `<div><span>Funding (ann.)</span><b>${apr(m.fNext)}</b><small>${m.intS ? `every ${m.intS / 3600} h` : ""}${m.fAt ? ` · next ${untilText(m.fAt)}` : ""}</small></div>`
  }
  <div><span>Spread · buy $100K</span><b>${bps(m.spread)} · ${bps(m.imp100k)} bps</b><small>buying $100K: ${costUsd(m.imp100k === null ? null : orderUsd(m.imp100k))} vs mid</small></div>
</section>
${m.p24 && m.p24.n >= MIN_PERSIST ? `<p class="fresh">Last 24 h: Omni's funding was above the other venues' median in <b>${m.p24.above}</b> of ${m.p24.n} snapshots and below it in <b>${m.p24.below}</b> (average gap ${apr(m.p24.avg)}).</p>` : ""}` : ""}
${m && m.type === "swap" ? swapFundingBox(m) : ""}
${m ? `<p class="fresh"><a href="#/calc?m=${encodeURIComponent(tk)}">Estimate a trade on ${esc(tk)} in dollars →</a>${comparePairLink(tk)}</p>` : ""}
<div class="range" role="group" aria-label="Range">${["1D", "3D", "7D", "30D", "All"].map((r) => `<button data-range="${r}">${r}</button>`).join("")}</div>
<div id="c-f"></div><section class="chart" id="live-cost"><div class="chart-head"><h3>Cost to trade now</h3><button class="link" id="live-refresh">Refresh</button></div><p class="muted empty">Loading order books…</p></section><div id="c-c"></div><div id="c-hour"></div><div id="c-oi"></div><div id="c-p"></div><div id="c-v"></div>`,
  );
  bindShell();
  document.getElementById("m-copy")?.addEventListener("click", (ev) => {
    const b = ev.currentTarget as HTMLButtonElement;
    const url = shareLink(tk);
    const done = () => {
      b.textContent = "Link copied";
      setTimeout(() => (b.textContent = "Copy link"), 2500);
    };
    // Without clipboard access, show the link so it can be copied by hand.
    const byHand = () => b.replaceWith(Object.assign(document.createElement("input"), { readOnly: true, value: url, className: "copy-hand" }));
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText(url).then(done, byHand);
    else byHand();
  });
  if (m) liveCost(m);
  let rows: HistRow[] = [];
  try {
    rows = await getCsv(marketFile(tk));
  } catch (e) {
    document.getElementById("c-f")!.innerHTML = `<p class="warn">Could not load history: ${esc(String(e))}</p>`;
    return;
  }
  renderHours(document.getElementById("c-hour")!, rows);
  const draw = (range: string) => {
    document.querySelectorAll<HTMLButtonElement>("[data-range]").forEach((b) => b.classList.toggle("on", b.dataset.range === range));
    const last = rows.length ? rows[rows.length - 1].t! : 0;
    const from = range === "1D" ? last - 86400 : range === "3D" ? last - 3 * 86400 : range === "7D" ? last - 7 * 86400 : range === "30D" ? last - 30 * 86400 : -Infinity;
    const r = rows.filter((x) => x.t! >= from);
    const s = (k: string): [number, number | null][] => r.map((x) => [x.t!, x[k] ?? null]);
    const isSwap = m?.type === "swap";
    const fund: Series[] = isSwap
      ? [
          { label: "Long (+ = pays)", color: COLOR.omni, points: s("fo"), width: 2.4 },
          { label: "Short (+ = receives)", color: "var(--c2)", points: s("fs") },
        ]
      : [{ label: "Omni", color: COLOR.omni, points: s("fo"), width: 2.4 }, ...VENUES.map((v) => ({ label: VENUE_LABEL[v], color: COLOR[v], points: s(v) }))];
    renderChart(document.getElementById("c-f")!, { title: isSwap ? "Swap funding, annualized (recorded from 2 Dec 2026)" : "Funding, annualized", series: fund, fmt: apr, zeroLine: true, ...(isSwap ? {} : { focus: "Omni" }) });
    renderChart(document.getElementById("c-oi")!, {
      title: "Open interest",
      series: [
        { label: "Long", color: "var(--pos)", points: s("oiL") },
        { label: "Short", color: "var(--neg)", points: s("oiS") },
      ],
      fmt: usd,
    });
    renderChart(document.getElementById("c-p")!, { title: "Mark price", series: [{ label: "Mark", color: COLOR.omni, points: s("mark") }], fmt: price });
    renderChart(document.getElementById("c-c")!, {
      title: "Cost of a $100K market order (bps, one way)",
      series: [
        { label: "Omni (indicative)", color: COLOR.omni, points: s("o100k"), width: 2.4 },
        { label: "Hyperliquid", color: COLOR.hl, points: s("h100k") },
      ],
      fmt: (v) => `${bps(v)} bps`,
    });
    renderChart(document.getElementById("c-v")!, { title: "24h volume (rolling)", series: [{ label: "Volume", color: "var(--c1)", points: s("vol") }], fmt: usd });
  };
  document.querySelectorAll<HTMLButtonElement>("[data-range]").forEach((b) => b.addEventListener("click", () => draw(b.dataset.range!)));
  const span = rows.length ? rows[rows.length - 1].t! - rows[0].t! : 0;
  draw(span > 7 * 86400 ? "7D" : span > 3 * 86400 ? "3D" : "All");
}

// ---------- platform history (markets page) ----------

async function fillPlatform() {
  const host = document.getElementById("platform");
  if (!host) return;
  let rows: HistRow[] = [];
  try {
    rows = withoutPartial(await getCsv("platform.csv"));
  } catch {
    host.remove();
    return;
  }
  if (rows.length < 4) return host.remove();
  host.innerHTML = `<div class="pcharts"><div id="pc-tvl"></div><div id="pc-oi"></div><div id="pc-vol"></div></div>`;
  const s = (k: string): [number, number | null][] => rows.map((r) => [r.t!, r[k] ?? null]);
  renderChart(document.getElementById("pc-tvl")!, { title: "Omni TVL", series: [{ label: "TVL", color: COLOR.omni, points: s("tvl") }], fmt: usd, height: 110 });
  renderChart(document.getElementById("pc-oi")!, { title: "Open interest", series: [{ label: "OI", color: "var(--c1)", points: s("oi") }], fmt: usd, height: 110 });
  renderChart(document.getElementById("pc-vol")!, { title: "24h volume (rolling)", series: [{ label: "Volume", color: "var(--c4)", points: s("vol24") }], fmt: usd, height: 110 });
}

// ---------- weekly digest ----------

let digestCache = new Map<string, Digest | null>();

async function loadDigest(name: string): Promise<Digest | null> {
  if (!digestCache.has(name)) digestCache.set(name, await getJson<Digest>(`digest/${name}.json`).catch(() => null));
  return digestCache.get(name)!;
}

function digestList(title: string, note: string, rows: DigestRow[], cell: (r: DigestRow) => string, head: string): string {
  return `<section class="chart"><div class="chart-head"><h3>${title}</h3></div><p class="note">${note}</p>${
    rows.length
      ? `<div class="table-wrap flat"><table><thead><tr><th>Market</th>${head}</tr></thead><tbody>${rows
          .map((r) => `<tr><td class="mk">${star(r.tk)}<a class="tk" href="#/m/${encodeURIComponent(r.tk)}">${esc(r.tk)}</a><div class="nm">${esc(r.name)}</div></td>${cell(r)}</tr>`)
          .join("")}</tbody></table></div>`
      : `<p class="muted empty">Nothing this week.</p>`
  }</section>`;
}

const COST_HEAD = `<th class="num">Omni</th><th class="num">Hyperliquid</th><th class="num" title="15-minute snapshots where both venues had a $100K cost">Snapshots</th>`;
function costCells(r: DigestRow): string {
  const x = r.detail!;
  const cell = (v: number | null | undefined) => `<td class="num">${v === null || v === undefined ? DASH : `${costUsd(orderUsd(v))}<div class="nm">${bps(v)} bps</div>`}</td>`;
  return `${cell(x.omni)}${cell(x.hl)}<td class="num muted">${x.n ?? DASH}</td>`;
}

/** The week's $100K cost in dollars: the busiest market each way, from the digest's unrounded medians. */
function weekCost(d: Digest): string {
  const ex = costExamples(d);
  if (!ex.length) return "";
  return `<section class="chart week-cost"><div class="chart-head"><h3>What a $100K market order cost · ${esc(d.week)}</h3></div>
<div class="cost-ex">${ex
    .map(
      (e) => `<div class="cost-card"><div><a class="tk" href="#/m/${encodeURIComponent(e.tk)}">${esc(e.tk)}</a> <span class="muted">${esc(e.name)}</span></div>
<div class="cost-pair"><span>Omni <b>${costUsd(e.omni)}</b></span><span>Hyperliquid <b>${costUsd(e.hl)}</b></span></div>
<small><b>${e.cheaper}</b> cheaper by ${costUsd(Math.abs(e.hl - e.omni))} · median of ${e.n} matched snapshots, ${when(d.from).slice(0, 10)} to ${when(d.t).slice(0, 10)}</small></div>`,
    )
    .join("")}</div>
<p class="note">One-way cost of a $100K market order (buy and sell averaged), the median of the week's 15-minute snapshots in which both venues had a figure. Omni: its indicative quote for $100K, with no trading fee; the firm quote on submit can differ. Hyperliquid: its order book plus the 4.5 bps taker fee. Dollars are worked out from the unrounded medians. Shown: the busiest market where each venue was cheaper; full lists below.</p></section>`;
}

/** Omni's share of 24h perp volume among the on-chain venues, at the digest's time. */
function weekShare(d: Digest): string {
  const v = d.volumes;
  if (!v) return "";
  const sh = omniShare(v.vol);
  if (!sh) return "";
  const label: Record<VolumeVenue, string> = { omni: "Omni", hl: "Hyperliquid", lighter: "Lighter", dydx: "dYdX" };
  return `<p class="fresh">Omni's share of on-chain perp volume: <b>${(sh.share * 100).toFixed(1)}%</b> of ${usd(sh.total)} (${sh.venues.map((k) => `${label[k]} ${usd(v.vol[k])}`).join(", ")}), 24h volume read ${when(v.t)} from each venue's own API. Hyperliquid's main dex only; centralized exchanges not included. <a href="#/sources">Sources</a></p>`;
}

/** Weekly TradFi cost check: a 24 h gold long, perp vs swap, at three sizes. */
function weekTradfi(d: Digest): string {
  const head = `<div class="chart-head"><h3>Weekly TradFi cost check · ${esc(d.week)}</h3></div><p class="note"><b>What did a 24-hour gold long cost at $10K, $25K and $50K?</b> XAU-PERP vs XAU-SWAP, both tracking spot gold.</p>`;
  const c = d.tradfi;
  if (!c) return `<section class="chart">${head}<p class="muted empty">Not in this week's archive: the check runs from week 2026-W49 on.</p></section>`;
  if (!c.n) return `<section class="chart">${head}<p class="muted empty">No matched observations in this window yet${c.since ? ` (swap rates recorded since ${when(c.since).slice(0, 10)})` : ""}.</p></section>`;
  const diff = (x: number | null) => (x === null ? DASH : Math.abs(x) < 0.005 ? "same" : `${x > 0 ? "swap" : "perp"} ${money(Math.abs(x))} less`);
  return `<section class="chart week-tradfi">${head}<div class="table-wrap flat"><table class="calc-table">
<thead><tr><th>Position</th><th class="num">${esc(c.perp)}<small>perp, median</small></th><th class="num">${esc(c.swap)}<small>swap, median</small></th><th class="num">Difference<small>median per observation</small></th></tr></thead>
<tbody>${c.sizes.map((x) => `<tr><td>${money(x.size)} long, 24 h</td><td class="num">${money(x.perp)}</td><td class="num">${money(x.swap)}</td><td class="num">${diff(x.diff)}</td></tr>`).join("")}</tbody></table></div>
<p class="note">Median over <b>${c.n}</b> matched 15-minute snapshots, ${when(c.first!)} to ${when(c.last!)}. Each snapshot is one observation: open and close from that moment's quotes, plus 24 hours of funding as known then (the perp's current rate held for the day; the swap's published next payment if it fell inside, at the long rate). Snapshots are used only when both contracts had quotes and the swap's next rate at the same moment, and when the swap was open at both entry and exit (New York hours, weekends excluded). Estimates from snapshots, not actual trade bills; price moves are not included. Swap rates are recorded from ${c.since ? when(c.since).slice(0, 10) : DASH}, so weeks before that have no check. <a href="${compareLink("XAU", "long", 10_000, 24, "h")}">Run the same comparison now →</a></p></section>`;
}

async function viewWeek(which: string) {
  app.innerHTML = shell("week", `<p class="loading">Loading the weekly digest…</p>`);
  bindShell();
  const d = await loadDigest(which === "latest" ? "latest" : which);
  if (!d) {
    app.innerHTML = shell("week", `<div class="lede"><h1>Weekly digest</h1><p class="warn">No digest for ${esc(which)} yet.</p></div>`);
    bindShell();
    return;
  }
  const prevWeek = isoWeek(d.t - WEEK);
  const hasPrev = which === "latest" || which === d.week ? !!(await loadDigest(prevWeek)) : false;
  const p = d.platform;
  const pc = (k: "tvl" | "oi" | "vol24") => (p.then && p.then[k] && p.now[k] ? chg(p.now[k]! / p.then[k]! - 1, 1) : DASH);
  const days = Math.max(1, Math.round((d.t - d.from) / 86400));
  const steadyCell = (r: DigestRow) => {
    const x = r.detail!;
    const hi = x.above! >= x.below!;
    return `<td class="num"><span class="${hi ? "pos" : "neg"}">${hi ? "higher" : "lower"}</span> ${Math.round(r.value * 100)}% of the time</td><td class="num">${apr(x.avg)}</td>`;
  };
  const body = `<div class="lede"><h1>Weekly digest · ${esc(d.week)}</h1><p>What changed on Variational Omni over the ${days === 7 ? "last 7 days" : `last ${days} days (history starts ${when(d.from).slice(0, 10)})`}, from the 15-minute snapshots. Updated with every snapshot; the page for a week stays as it was when the week ended. ${when(d.t)}.</p>
<div class="week-nav">${hasPrev && which !== prevWeek ? `<a href="#/week/${prevWeek}">← ${prevWeek}</a>` : ""}${which !== "latest" ? `<a href="#/week">This week →</a>` : ""}<button class="link" id="copy-x">Copy summary for X</button><span class="muted" id="copied"></span></div></div>
<section class="kpis small four">
  <div><span>TVL</span><b>${usd(p.now.tvl)}</b><small>${pc("tvl")} vs start</small></div>
  <div><span>Open interest</span><b>${usd(p.now.oi)}</b><small>${pc("oi")} vs start</small></div>
  <div><span>24h volume</span><b>${usd(p.now.vol24)}</b><small>${pc("vol24")} vs start</small></div>
  <div><span>Markets</span><b>${p.now.markets}</b><small>${d.newListings.length} new · ${d.gone.length} gone</small></div>
</section>
${
  d.newListings.length || d.gone.length
    ? `<section class="chart"><div class="chart-head"><h3>Listings</h3></div><div class="newbar">${d.newListings
        .map((x) => `<a href="#/m/${encodeURIComponent(x.tk)}" class="chip-link" title="${esc(x.name)}">+ ${esc(x.tk)} <span class="muted">${when(x.first).slice(5, 10)}</span></a>`)
        .join("")}${d.gone.map((x) => `<span class="chip-link gone" title="last seen ${when(x.last)}">− ${esc(x.tk)}</span>`).join("")}</div></section>`
    : ""
}
${weekShare(d)}
${weekCost(d)}
${weekTradfi(d)}
${digestList("Steadiest funding gaps", "Markets with $100K+ daily volume where Omni's funding stayed on one side of the other venues' median for most of the week.", d.steadyGaps, steadyCell, `<th class="num">Omni vs others</th><th class="num">Avg gap</th>`)}
<div class="two">
${digestList("Open interest up", "Markets with $1M+ open interest, change over the window.", d.oiUp, (r) => `<td class="num pos">${chg(r.value, 0)}</td><td class="num">${usd(r.detail!.oiNow)}</td>`, `<th class="num">Change</th><th class="num">OI now</th>`)}
${digestList("Open interest down", "Same, largest falls.", d.oiDown, (r) => `<td class="num neg">${chg(r.value, 0)}</td><td class="num">${usd(r.detail!.oiNow)}</td>`, `<th class="num">Change</th><th class="num">OI now</th>`)}
</div>
${digestList("Biggest shifts in positioning", "Change in the share of open interest that is long.", d.longShift, (r) => `<td class="num ${r.value > 0 ? "pos" : "neg"}">${pts(r.value)}</td><td class="num">${pct(r.detail!.longNow)}</td>`, `<th class="num">Long share change</th><th class="num">Long now</th>`)}
<div class="two">
${digestList("Omni cheaper to trade", "Median one-way cost of a $100K market order over the week, Omni's indicative quote vs Hyperliquid's book + fee, in dollars (bps below). Busiest markets first.", d.omniCheaper, costCells, COST_HEAD)}
${digestList("Hyperliquid cheaper to trade", "Same comparison, the other way round.", d.omniDearer, costCells, COST_HEAD)}
</div>`;
  app.innerHTML = shell("week", body);
  bindShell();
  document.getElementById("copy-x")?.addEventListener("click", async () => {
    const out = document.getElementById("copied")!;
    try {
      await navigator.clipboard.writeText(digestText(d));
      out.textContent = "copied";
    } catch {
      out.textContent = digestText(d);
    }
  });
}

// ---------- watchlist view ----------

function spark(points: [number, number][]): string {
  if (points.length < 2) return "";
  const W = 84, H = 22;
  const t0 = points[0][0], t1 = points[points.length - 1][0];
  const vs = points.map((p) => p[1]);
  const lo = Math.min(...vs), hi = Math.max(...vs);
  const d = points
    .map(([t, v], i) => `${i ? "L" : "M"}${(((t - t0) / Math.max(1, t1 - t0)) * W).toFixed(1)},${(H - 2 - ((v - lo) / (hi - lo || 1)) * (H - 4)).toFixed(1)}`)
    .join("");
  const up = vs[vs.length - 1] >= vs[0];
  return `<svg class="spark" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" aria-hidden="true"><path d="${d}" fill="none" stroke="var(${up ? "--pos" : "--neg"})" stroke-width="1.5"/></svg>`;
}

function viewWatch(): string {
  const tks = [...watch];
  if (!tks.length) {
    const sugg = SUGGESTED.filter((tk) => snap?.markets.some((m) => m.tk === tk));
    return `<div class="lede"><h1>Watchlist</h1><p>Star markets (☆) in any table or on a market's page and they collect here: price over the last 24 h, funding against other venues, how long the gap has held, and what $100K costs to trade. The list is kept in this browser only; there is no account.</p></div>
<p class="count">Start with a few:</p><div class="suggest">${sugg.map((tk) => `<button class="chip-btn" data-star="${tk}">☆ ${tk}</button>`).join("")}</div>`;
  }
  const lede = `<div class="lede"><h1>Watchlist</h1><p>Kept in this browser only. Click ★ to remove a market.</p></div>`;
  if (PHONE.matches) {
    return `${lede}<ul class="mcards">${tks
      .map((tk) => {
        const m = snap?.markets.find((x) => x.tk === tk);
        if (!m) return `<li class="mcard">${star(tk)}<div class="mc-l"><b>${esc(tk)}</b><div class="mc-s">Not in the latest snapshot</div></div></li>`;
        return card(m, "<span data-spark></span>", `<b>${price(m.mark)}</b> <span class="mc-c ${tone(m.d24?.mark)}" data-chg>${chg(m.d24?.mark)}</span>`, `Fund. ${apr(m.fNext)} · others ${apr(venueMedian(m.v))}<br>$100K cost ${bps(m.o100k)} bps · Vol ${usd(m.vol)}`, `data-tk="${esc(tk)}"`);
      })
      .join("")}</ul>`;
  }
  const rows = tks.map((tk) => {
    const m = snap?.markets.find((x) => x.tk === tk);
    if (!m) return `<tr><td class="mk">${star(tk)}<span class="tk">${esc(tk)}</span></td><td colspan="8" class="muted">Not in the latest snapshot</td></tr>`;
    const ls = longShare(m);
    return `<tr data-tk="${esc(tk)}">
  <td class="mk">${star(tk)}<a href="#/m/${encodeURIComponent(tk)}" class="tk">${esc(tk)}</a><div class="nm">${esc(m.name)}</div></td>
  <td class="num">${price(m.mark)}<div class="nm" data-chg>${DASH}</div></td>
  <td class="num" data-spark></td>
  <td class="num">${usd(m.vol)}</td>
  <td class="num"><span class="skew" style="--l:${ls === null ? 0.5 : ls}"></span>${pct(ls)}</td>
  ${omniFundCell(m)}
  ${fcell(venueMedian(m.v))}
  ${persCell(m)}
  ${bpsUsdCell(m.o100k)}
</tr>`;
  });
  return `${lede}
<div class="table-wrap"><table>
<thead><tr><th>Market</th><th class="num">Mark · 24 h</th><th class="num">24 h</th><th class="num">24h vol</th><th class="num">Long share</th><th class="num" title="Omni's next funding, annualized">Funding</th><th class="num" title="Median funding on the other venues">Elsewhere</th><th class="num" title="How the funding gap behaved over the last 24 h">Last 24 h</th><th class="num" title="Omni one-way cost of a $100K market order (buy and sell averaged), in basis points; dollars on $100K below">$100K cost, bps</th></tr></thead>
<tbody>${rows.join("")}</tbody></table></div>`;
}

/** Fill 24 h price change and sparklines from each watched market's history. */
async function fillWatch() {
  const now = snap?.t ?? Date.now() / 1000;
  await Promise.all(
    [...document.querySelectorAll<HTMLElement>("[data-tk]")].map(async (tr) => {
      const tk = tr.dataset.tk!;
      try {
        const rows = (await getCsv(marketFile(tk))).filter((r) => r.t !== null && now - r.t! <= 86400 && r.mark !== null);
        const pts = rows.map((r) => [r.t!, r.mark!] as [number, number]);
        tr.querySelector("[data-spark]")!.innerHTML = spark(pts);
        if (pts.length >= 2 && pts[0][1] > 0) {
          const chg = pts[pts.length - 1][1] / pts[0][1] - 1;
          const el = tr.querySelector<HTMLElement>("[data-chg]")!;
          el.textContent = `${chg > 0 ? "+" : chg < 0 ? "−" : ""}${Math.abs(chg * 100).toFixed(2)}%`;
          el.className = `${el.classList.contains("mc-c") ? "mc-c" : "nm"} ${chg > 0 ? "pos" : chg < 0 ? "neg" : ""}`;
        }
      } catch {
        /* leave the dash */
      }
    }),
  );
}

// ---------- cost by hour of day (market page) ----------

function renderHours(host: HTMLElement, rows: HistRow[]) {
  const now = rows.length ? rows[rows.length - 1].t! : 0;
  const span = rows.length ? now - rows[0].t! : 0;
  const series: [string, string, (number | null)[]][] = [
    ["Omni", "o100k", byHour(rows, "o100k", now)],
    ["Hyperliquid", "h100k", byHour(rows, "h100k", now)],
  ];
  const have = series.filter(([, , xs]) => xs.filter((x) => x !== null).length >= 12);
  const title = `<div class="chart-head"><h3>$100K market order by hour of day (UTC), median of the last 7 days</h3></div>`;
  if (span < 2 * 86400 || !have.length) {
    host.innerHTML = `<section class="chart">${title}<p class="muted empty">Needs at least two days of history.</p></section>`;
    return;
  }
  const cells = (xs: (number | null)[]) => {
    const vals = xs.filter((x): x is number => x !== null);
    const lo = Math.min(...vals);
    const hi = Math.max(...vals);
    const best = xs.indexOf(lo);
    return xs
      .map((x, i) => {
        if (x === null) return `<td class="hcell muted">·</td>`;
        const k = hi > lo ? (x - lo) / (hi - lo) : 0; // 0 = cheapest
        return `<td class="hcell${i === best ? " hbest" : ""}" style="--k:${k.toFixed(2)}" title="${String(i).padStart(2, "0")}:00 UTC: ${bps(x)} bps">${bps(x)}</td>`;
      })
      .join("");
  };
  const summary = have
    .map(([name, , xs]) => {
      const vals = xs.filter((x): x is number => x !== null);
      const lo = Math.min(...vals);
      const hi = Math.max(...vals);
      return `${name} is cheapest around <b>${String(xs.indexOf(lo)).padStart(2, "0")}:00 UTC</b> (${bps(lo)} bps) and dearest around ${String(xs.indexOf(hi)).padStart(2, "0")}:00 (${bps(hi)} bps)`;
    })
    .join("; ");
  host.innerHTML = `<section class="chart">${title}<p class="note">${summary}.</p><div class="table-wrap flat hours"><table>
<thead><tr><th></th>${Array.from({ length: 24 }, (_, i) => `<th class="num">${String(i).padStart(2, "0")}</th>`).join("")}</tr></thead>
<tbody>${have.map(([name, , xs]) => `<tr><td><b>${name}</b></td>${cells(xs)}</tr>`).join("")}</tbody></table></div>
<p class="note">One-way cost in bps, fees included; greener is cheaper within each row. Hours with fewer than 3 snapshots are left blank.</p></section>`;
}

// ---------- calculator ----------

type CalcVenue = "omni" | "hl" | "lighter";
const CALC_VENUES: CalcVenue[] = ["omni", "hl", "lighter"];
const CALC_LABEL: Record<CalcVenue, string> = { omni: "Omni", hl: "Hyperliquid", lighter: "Lighter" };

interface CalcState {
  mode: "one" | "pair" | "compare";
  a: string; // compare: pair key, e.g. "XAU"
  m: string;
  side: Side;
  size: number;
  hold: number;
  unit: "h" | "d";
  longOn: CalcVenue;
  shortOn: CalcVenue;
}

function readCalc(): CalcState {
  const q = new URLSearchParams(location.hash.split("?")[1] ?? "");
  const pick = <T extends string>(v: string | null, ok: readonly T[], d: T): T => (v && (ok as readonly string[]).includes(v) ? (v as T) : d);
  const num = (v: string | null, d: number) => (v !== null && Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);
  const mode = pick(q.get("mode"), ["one", "pair", "compare"] as const, "one");
  const cmp = mode === "compare"; // the comparison defaults to the gold example: $10K long for 24 hours
  return {
    mode,
    a: pairByKey(q.get("a"))?.key ?? "XAU",
    m: q.get("m") ?? "BTC-PERP",
    side: pick(q.get("side"), ["long", "short"] as const, "long"),
    size: num(q.get("size"), 10_000),
    hold: num(q.get("hold"), cmp ? 24 : 3),
    unit: pick(q.get("unit"), ["h", "d"] as const, cmp ? "h" : "d"),
    longOn: pick(q.get("long"), CALC_VENUES, "omni"),
    shortOn: pick(q.get("short"), CALC_VENUES, "hl"),
  };
}

function calcHash(st: CalcState): string {
  if (st.mode === "compare") {
    return `#/calc?${new URLSearchParams({ mode: "compare", a: st.a, side: st.side, size: String(st.size), hold: String(st.hold), unit: st.unit })}`;
  }
  const q = new URLSearchParams({ mode: st.mode, m: st.m, size: String(st.size), hold: String(st.hold), unit: st.unit });
  if (st.mode === "one") q.set("side", st.side);
  else {
    q.set("long", st.longOn);
    q.set("short", st.shortOn);
  }
  return `#/calc?${q}`;
}

/** A new calculation gets its own history entry, so Back returns to the previous inputs. */
function writeCalc(st: CalcState, push = false) {
  const h = calcHash(st);
  if (h === location.hash) return;
  if (push) history.pushState(null, "", h);
  else history.replaceState(null, "", h);
}

function moneyCell(x: number | null | undefined, cls = ""): string {
  return `<td class="num ${cls} ${x !== null && x !== undefined && x < 0 ? "pos" : ""}">${money(x)}</td>`;
}
function hoursText(h: number | null): string {
  if (h === null || !Number.isFinite(h)) return "never at this rate";
  if (h < 1) return `${Math.max(1, Math.round(h * 60))} min`;
  if (h < 48) return `${h.toFixed(1)} h`;
  return `${(h / 24).toFixed(1)} days`;
}

function viewCalc(): string {
  const st = readCalc();
  const opts = (snap?.markets ?? []).map((m) => `<option value="${esc(m.tk)}">${esc(m.name)}</option>`).join("");
  const venueSel = (k: string, v: CalcVenue) => `<select data-c="${k}">${CALC_VENUES.map((x) => `<option value="${x}" ${x === v ? "selected" : ""}>${CALC_LABEL[x]}</option>`).join("")}</select>`;
  const sideSel = `<label>Side<select data-c="side"><option value="long" ${st.side === "long" ? "selected" : ""}>Long</option><option value="short" ${st.side === "short" ? "selected" : ""}>Short</option></select></label>`;
  const pairs = livePairs(snap?.markets ?? []);
  const cmp = st.mode === "compare";
  const lede = cmp
    ? `<p>The same position on an Omni perp and on the Omni swap for the same underlying, side by side: what opening it, closing it and holding it through funding would cost in dollars. Enter it once. Price moves are not included. An estimate, not a quote and not advice.</p>`
    : `<p>What a position costs in dollars: opening and closing it (spread, slippage and taker fee) plus funding over the time you hold it, on Omni, Hyperliquid and Lighter. Funding is shown at the current rate and at the average of the last 24 hours, since it changes every interval. Price moves are not included. An estimate, not a quote and not advice.</p>`;
  const fields = cmp
    ? `<label>Underlying<select data-c="a">${(pairs.length ? pairs : PAIRS).map((p) => `<option value="${p.key}" ${p.key === st.a ? "selected" : ""}>${esc(p.label)} · ${p.perp} vs ${p.swap}</option>`).join("")}</select></label>
  ${sideSel}
  <label>Position size (USD)<input type="number" min="10" step="any" data-c="size" value="${st.size}"><span class="chips">${[10_000, 25_000, 50_000].map((x) => `<button type="button" data-size="${x}" class="${x === st.size ? "on" : ""}">$${x / 1000}K</button>`).join("")}</span><small class="muted">The position's notional value, not your margin.</small></label>`
    : `<label>Market<input list="calc-markets" data-c="m" value="${esc(st.m)}" autocomplete="off" spellcheck="false"><datalist id="calc-markets">${opts}</datalist></label>
  ${st.mode === "one" ? sideSel : `<label>Long on${venueSel("long", st.longOn)}</label><label>Short on${venueSel("short", st.shortOn)}</label>`}
  <label>Size (USD)<input type="number" min="10" step="any" data-c="size" value="${st.size}"></label>`;
  return `<div class="lede"><h1>Trade calculator</h1>${lede}</div>
<div class="calc-tabs" role="tablist">
  <button data-mode="one" class="${st.mode === "one" ? "on" : ""}">One position</button>
  <button data-mode="pair" class="${st.mode === "pair" ? "on" : ""}">Long one venue, short another</button>
  <button data-mode="compare" class="${cmp ? "on" : ""}">Compare perp &amp; swap</button>
</div>
<form class="calc" id="calc-form">
  ${fields}
  <label>Hold<span class="pair"><input type="number" min="0.1" step="any" data-c="hold" value="${st.hold}"><select data-c="unit"><option value="h" ${st.unit === "h" ? "selected" : ""}>hours</option><option value="d" ${st.unit === "d" ? "selected" : ""}>days</option></select></span></label>
  <button type="submit" class="go">Calculate</button>
</form>
<div id="calc-out"></div>`;
}

function bindCalc() {
  const form = document.getElementById("calc-form") as HTMLFormElement | null;
  if (!form) return;
  const collect = (): CalcState => {
    const st = readCalc();
    const get = (k: string) => form.querySelector<HTMLInputElement | HTMLSelectElement>(`[data-c="${k}"]`)?.value ?? "";
    if (st.mode === "compare") st.a = pairByKey(get("a"))?.key ?? st.a;
    else st.m = get("m").trim().toUpperCase() || st.m;
    st.size = Number(get("size")) > 0 ? Number(get("size")) : st.size;
    st.hold = Number(get("hold")) > 0 ? Number(get("hold")) : st.hold;
    st.unit = get("unit") === "h" ? "h" : "d";
    if (st.mode !== "pair") st.side = get("side") === "short" ? "short" : "long";
    else {
      st.longOn = (get("long") as CalcVenue) || st.longOn;
      st.shortOn = (get("short") as CalcVenue) || st.shortOn;
    }
    return st;
  };
  document.querySelectorAll<HTMLButtonElement>("[data-mode]").forEach((b) =>
    b.addEventListener("click", () => {
      const st = collect();
      const mode = b.dataset.mode === "pair" ? "pair" : b.dataset.mode === "compare" ? "compare" : "one";
      if (mode === st.mode) return;
      st.mode = mode;
      if (mode === "compare") {
        // Start from the market's pair when there is one, and the defaults the comparison is built around.
        st.a = pairOf(st.m)?.key ?? st.a;
        if (st.unit === "d" && st.hold === 3) {
          st.hold = 24; // the untouched default becomes the comparison's 24 hours
          st.unit = "h";
        }
      }
      writeCalc(st, true);
      route();
    }),
  );
  form.querySelectorAll<HTMLButtonElement>("[data-size]").forEach((b) =>
    b.addEventListener("click", () => {
      const inp = form.querySelector<HTMLInputElement>('[data-c="size"]')!;
      inp.value = b.dataset.size!;
      form.querySelectorAll("[data-size]").forEach((x) => x.classList.toggle("on", x === b));
      form.requestSubmit();
    }),
  );
  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    const st = collect();
    writeCalc(st, true);
    runCalc(st);
  });
  runCalc(readCalc());
}

let calcRun = 0;
async function runCalc(st: CalcState) {
  const out = document.getElementById("calc-out")!;
  const run = ++calcRun;
  if (st.mode === "compare") return runCompare(st, out, run);
  const m = snap?.markets.find((x) => x.tk === st.m);
  if (!m) {
    out.innerHTML = `<p class="warn">No market called ${esc(st.m)} in the latest snapshot. Pick one from the list.</p>`;
    return;
  }
  if (st.mode === "pair" && m.type === "swap") {
    out.innerHTML = `<p class="warn">${esc(m.tk)} is a swap and trades only on Omni, so there is no other venue to pair it with. Use "One position".</p>`;
    return;
  }
  if (st.mode === "pair" && st.longOn === st.shortOn) {
    out.innerHTML = `<p class="warn">Pick two different venues for the long and the short.</p>`;
    return;
  }
  out.innerHTML = `<p class="muted">Reading order books and the last 24 hours of funding…</p>`;
  const hours = st.unit === "d" ? st.hold * 24 : st.hold;
  const perp = m.type === "perp";
  const settle = (p: Promise<(number | null)[] | string>) => p.catch(() => "unavailable" as const);
  const [rows, hl, lt] = await Promise.all([
    getCsv(marketFile(m.tk)).catch(() => []),
    perp ? settle(hlCosts(m.base, [st.size])) : Promise.resolve("not compared" as const),
    perp ? settle(lighterCosts(m.base, [st.size])) : Promise.resolve("not compared" as const),
  ]);
  if (run !== calcRun) return; // a newer calculation started
  const now = snap?.t ?? Date.now() / 1000;
  const omniPart = costPart(st.size, m, now);
  const cost: Record<CalcVenue, number | null> = {
    omni: omniPart.bps,
    hl: typeof hl === "string" ? null : hl[0],
    lighter: typeof lt === "string" ? null : lt[0],
  };
  const why: Record<CalcVenue, string> = {
    omni: costNote(omniPart),
    hl: typeof hl === "string" ? hl : cost.hl === null ? "book too thin for this size" : "live book + 4.5 bps fee",
    lighter: typeof lt === "string" ? lt : cost.lighter === null ? "book too thin for this size" : "live book, no fee",
  };
  const rateNow: Record<CalcVenue, number | null> = { omni: m.fNext, hl: m.v.hl ?? null, lighter: m.v.lighter ?? null };
  const rateAvg: Record<CalcVenue, number | null> = {
    omni: trailingMean(rows, "fo", now),
    hl: trailingMean(rows, "hl", now),
    lighter: trailingMean(rows, "lighter", now),
  };
  const head = `<p class="count">${esc(m.tk)} · ${usd(st.size)} · held ${st.hold} ${st.unit === "d" ? (st.hold === 1 ? "day" : "days") : st.hold === 1 ? "hour" : "hours"} · negative amounts (green) are money you receive</p>`;
  const foot = `<p class="note">Entry and exit each use the one-way cost of a market order of this size (buy and sell averaged), so the exit is assumed to cost what the entry did. Funding assumes the rate holds for the whole hold; positive rates mean longs pay shorts on all three venues. Omni's numbers come from its indicative quotes ${ago(m ? (snap?.t ?? now) : now)}; its firm quote on submit can differ.</p>`;

  if (st.mode === "one" && m.type === "swap") {
    out.innerHTML = head + swapCalc(m, st, hours, why.omni);
    return;
  }

  if (st.mode === "one") {
    // Omni perps pay once per interval: count the payments inside the hold, the same way the perp & swap comparison does.
    const omniLeg = perpLeg(m, st.size, st.side, Date.now() / 1000, hours, now, rateAvg.omni);
    const omniEst = { entry: omniLeg.open.usd, exit: omniLeg.close.usd, fundingNow: omniLeg.fund.kind === "perp" ? omniLeg.fund.now : null, fundingAvg: omniLeg.fund.kind === "perp" ? omniLeg.fund.avg : null, totalNow: omniLeg.total, totalAvg: omniLeg.totalAvg };
    const est = CALC_VENUES.map((v) => ({ v, e: v === "omni" ? omniEst : legEstimate(st.size, hours, st.side, cost[v], rateNow[v], rateAvg[v]) }));
    const best = est.filter((x) => x.e.totalNow !== null).sort((a, b) => a.e.totalNow! - b.e.totalNow!)[0]?.v;
    out.innerHTML = `${head}<div class="table-wrap"><table class="calc-table">
<thead><tr><th>Venue</th><th class="num">Open</th><th class="num">Close</th><th class="num">Funding now</th><th class="num">Funding 24 h avg</th><th class="num">Total now</th><th class="num">Total 24 h avg</th></tr></thead>
<tbody>${est
      .map(
        ({ v, e }) => `<tr class="${v === best ? "best" : ""}"><td><b>${CALC_LABEL[v]}</b>${v === best ? ' <span class="tag omni">lowest</span>' : ""}<div class="nm">${esc(why[v])}</div></td>
${moneyCell(e.entry)}${moneyCell(e.exit)}${moneyCell(e.fundingNow)}${moneyCell(e.fundingAvg)}${moneyCell(e.totalNow, "strong")}${moneyCell(e.totalAvg, "strong")}</tr>`,
      )
      .join("")}</tbody></table></div>${foot}`;
    return;
  }

  const leg = (v: CalcVenue) => ({ bps: cost[v], rateNow: rateNow[v], rateAvg: rateAvg[v] });
  const p = pairEstimate(st.size, hours, leg(st.longOn), leg(st.shortOn));
  const line = (label: string, a: string, b: string) => `<tr><td>${label}</td><td class="num">${a}</td><td class="num">${b}</td></tr>`;
  out.innerHTML = `${head}<div class="table-wrap"><table class="calc-table">
<thead><tr><th>Long ${CALC_LABEL[st.longOn]} · short ${CALC_LABEL[st.shortOn]}</th><th class="num">At current funding</th><th class="num">At 24 h average</th></tr></thead>
<tbody>
${line(`Funding rate, long leg (${CALC_LABEL[st.longOn]})`, apr(rateNow[st.longOn]), apr(rateAvg[st.longOn]))}
${line(`Funding rate, short leg (${CALC_LABEL[st.shortOn]})`, apr(rateNow[st.shortOn]), apr(rateAvg[st.shortOn]))}
${line("Trading cost, 4 fills", money(p.trading), money(p.trading))}
${line("Net funding per day", `<span class="${(p.fundingPerDayNow ?? 0) < 0 ? "pos" : ""}">${money(p.fundingPerDayNow)}</span>`, `<span class="${(p.fundingPerDayAvg ?? 0) < 0 ? "pos" : ""}">${money(p.fundingPerDayAvg)}</span>`)}
${line("<b>Total over the hold</b>", `<b class="${(p.totalNow ?? 0) < 0 ? "pos" : ""}">${money(p.totalNow)}</b>`, `<b class="${(p.totalAvg ?? 0) < 0 ? "pos" : ""}">${money(p.totalAvg)}</b>`)}
${line("Hold needed to cover trading cost", hoursText(p.breakEvenHoursNow), hoursText(p.breakEvenHoursAvg))}
</tbody></table></div>
<p class="note">Cost notes: ${CALC_LABEL[st.longOn]}: ${esc(why[st.longOn])}; ${CALC_LABEL[st.shortOn]}: ${esc(why[st.shortOn])}. The two legs offset price moves only while both stay open; each venue margins its leg separately, and venues settle funding on different schedules (Omni 1–8 h, Hyperliquid and Lighter hourly).</p>${foot}`;
}

/** One swap position on Omni: open and close, plus only the funding payment Omni has published. */
function swapCalc(m: MarketRow, st: CalcState, hours: number, costNoteText: string): string {
  const now = Date.now() / 1000;
  const leg = swapLeg(m, st.size, st.side, now, hours, snap?.t ?? now);
  const f = leg.fund as Extract<Leg["fund"], { kind: "swap" }>;
  const h = f.hold;
  const fundLine = swapFundLine(h, st.side, f.rate, now);
  const fundCell = h.status === "no-rate" ? `<td class="num muted">${RATE_MISSING}</td>` : moneyCell(h.known);
  return `<div class="table-wrap"><table class="calc-table">
<thead><tr><th>Venue</th><th class="num">Open</th><th class="num">Close</th><th class="num">Funding (published)</th><th class="num">Total known</th></tr></thead>
<tbody><tr class="best"><td><b>Omni</b> <span class="muted">swap, ${st.side}</span><div class="nm">${esc(costNoteText)}</div></td>${moneyCell(leg.open.usd)}${moneyCell(leg.close.usd)}${fundCell}${moneyCell(leg.total, "strong")}</tr></tbody></table></div>
<p class="swap-calc-line">${fundLine}</p>${sessionLine(leg, m.base)}
${pairOf(m.tk) ? `<p class="fresh"><a href="${compareLink(pairOf(m.tk)!.key, st.side, st.size, st.hold, st.unit)}">Compare ${esc(m.tk)} with ${esc(pairOf(m.tk)!.perp)} →</a></p>` : ""}
<p class="note">Swaps pay funding once per trading day at the daily close (about 17:00 New York), with separate long and short rates; only the next payment is published. A payment that covers a weekend or holiday already includes those days, so nothing is multiplied again. Holding through a payment means being open at that close. Swaps trade only on Omni, so Hyperliquid and Lighter are not compared. Omni's open/close cost comes from its indicative quotes; its firm quote on submit can differ.</p>`;
}

// ---------- compare perp & swap ----------

function compareLink(a: string, side: Side, size: number, hold: number, unit: "h" | "d"): string {
  return `#/calc?${new URLSearchParams({ mode: "compare", a, side, size: String(size), hold: String(hold), unit })}`;
}

/** Quoted sizes as Omni names them: $1K, $100K, $1M. */
function sizeLabel(x: number | null): string {
  if (x === null) return DASH;
  return x >= 1e6 ? `$${x / 1e6}M` : `$${x / 1e3}K`;
}

function costNote(c: CostPart): string {
  if (c.stale) return "quote older than 30 min at snapshot time, not priced";
  switch (c.basis) {
    case "quoted":
      return `Omni quote at ${sizeLabel(c.lo)}, no fee`;
    case "below":
      return "Omni's $1K quote (its smallest size), no fee";
    case "between":
      return `Estimated between quoted sizes (${sizeLabel(c.lo)} and ${sizeLabel(c.hi)}), no fee`;
    case "above":
      return "above Omni's largest quoted size, not priced";
    default:
      return "no quote";
  }
}

const SESSION_WORD = { open: "open", "closed-weekend": "closed (weekend)", "closed-hours": "closed (outside its hours)", unknown: "hours not listed" } as const;

function sessionLine(leg: Leg, base: string): string {
  if (leg.type !== "swap") return "";
  const bad = leg.sessionOpen !== "open" || leg.sessionClose !== "open";
  if (!bad) return "";
  const parts: string[] = [];
  if (leg.sessionOpen !== "open") parts.push(`at entry the swap is ${SESSION_WORD[leg.sessionOpen]}`);
  if (leg.sessionClose !== "open") parts.push(`at exit it is ${SESSION_WORD[leg.sessionClose]}`);
  return `<p class="warn">${esc(leg.tk)}: ${parts.join(", and ")}. Orders do not fill while a swap is closed; standard hours are ${esc(sessionHours(base))}. Exchange holidays are not checked.</p>`;
}

async function runCompare(st: CalcState, out: HTMLElement, run: number) {
  const p = pairByKey(st.a);
  const perpM = snap?.markets.find((x) => x.tk === p?.perp);
  const swapM = snap?.markets.find((x) => x.tk === p?.swap);
  if (!p || !perpM || !swapM) {
    out.innerHTML = `<p class="warn">${p ? `${esc(p.perp)} or ${esc(p.swap)} is not in the latest snapshot.` : "Unknown underlying."} Pick another underlying.</p>`;
    return;
  }
  out.innerHTML = `<p class="muted">Reading the last 24 hours of perp funding…</p>`;
  const rows = await getCsv(marketFile(perpM.tk)).catch(() => []);
  if (run !== calcRun) return;
  const snapT = snap?.t ?? Date.now() / 1000;
  const start = Date.now() / 1000;
  const hours = st.unit === "d" ? st.hold * 24 : st.hold;
  const avg = trailingMean(rows, "fo", snapT);
  const c = compare(perpLeg(perpM, st.size, st.side, start, hours, snapT, avg), swapLeg(swapM, st.size, st.side, start, hours, snapT));
  out.innerHTML = compareHtml(p, perpM, swapM, c, st, start, hours);
  out.querySelector<HTMLButtonElement>("#cmp-copy")?.addEventListener("click", () => {
    const url = location.origin + location.pathname + calcHash(st);
    const note = out.querySelector<HTMLElement>("#cmp-copied")!;
    const fallback = () => (note.innerHTML = `<input readonly value="${esc(url)}" onfocus="this.select()">`);
    if (!navigator.clipboard?.writeText) return fallback();
    navigator.clipboard.writeText(url).then(() => (note.textContent = "Link copied"), fallback);
  });
}

function compareHtml(p: PairDef, perpM: MarketRow, swapM: MarketRow, c: Comparison, st: CalcState, start: number, hours: number): string {
  const { perp, swap } = c;
  const pf = perp.fund as Extract<Leg["fund"], { kind: "perp" }>;
  const sf = swap.fund as Extract<Leg["fund"], { kind: "swap" }>;
  const holdText = `${st.hold} ${st.unit === "d" ? (st.hold === 1 ? "day" : "days") : st.hold === 1 ? "hour" : "hours"}`;
  const cell = (x: string, cls = "") => `<td class="num ${cls}">${x}</td>`;
  const payCell = (usdV: number | null, sub = "", cls = "") => cell(`${payText(usdV)}${sub ? `<small>${sub}</small>` : ""}`, cls);
  const costCell = (part: CostPart) => cell(`${part.usd === null ? "Unknown" : money(part.usd)}<small>${esc(costNote(part))}</small>`);
  const ratePct = (r: number | null) => (r === null ? DASH : payRate(r));
  // Perp funding at the current rate, and at the trailing 24 h average.
  const perpNowSub = pf.payments ? `${pf.payments} payment${pf.payments === 1 ? "" : "s"} × ${ratePct(pf.rateNow)} (every ${(pf.intS ?? 0) / 3600} h), if the current rate holds` : "no payment inside the hold";
  const perpAvgSub = pf.rateAvg === null ? "no 24 h history yet" : `${pf.payments} × ${ratePct(pf.rateAvg)}, the last 24 h average`;
  const h = sf.hold;
  let swapSub: string;
  let swapUsd: number | null = h.known;
  if (h.status === "unpublished") {
    swapSub = "Not published yet: Omni publishes the next payment's rates after each payment";
    swapUsd = null;
  } else if (h.status === "no-rate") swapSub = RATE_MISSING;
  else if (h.status === "after-hold") swapSub = `no payment inside the hold; the next is ${nyText(h.nextAt!)}`;
  else swapSub = `1 payment, ${nyText(h.nextAt!)}, at the published ${st.side} rate of ${ratePct(sf.rate)}${h.later ? `; ${h.later} later payment${h.later === 1 ? "" : "s"}: Not published yet` : ""}`;
  const swapFundCell = h.status === "unpublished" ? cell(`Not published yet<small>${swapSub}</small>`, "muted") : payCell(swapUsd, esc(swapSub));
  const totalCell = (l: Leg, t: number | null) =>
    cell(`<b>${t === null ? "Unknown" : payText(t)}</b>${l.complete ? "" : `<small>${l.total === null ? "a part is unknown" : "known part only: later payments not published yet"}</small>`}`, "strong");
  const swapPartial = swap.total !== null && !swap.complete;
  const swapTotalCell = swapPartial ? cell(`<b>${payText(swap.total)}</b><small>Known part only: ${h.later} later payment${h.later === 1 ? "" : "s"} not published yet</small>`, "strong") : totalCell(swap, swap.total);

  // Why the two differ: trading cost and funding, each perp minus swap, only when both are known.
  const tradeDiff = perp.open.usd !== null && swap.open.usd !== null ? 2 * (perp.open.usd - swap.open.usd) : null;
  const fundDiff = pf.now !== null && swap.complete && h.known !== null ? pf.now - h.known : null;
  const diffWords = (d: number | null, basis: string) => {
    if (d === null) return "";
    if (Math.abs(d) < 0.005) return `<li>${basis}: the two cost the same, to the cent.</li>`;
    return `<li>${basis}: the <b>${d > 0 ? "swap" : "perp"}</b> costs <b>${money(Math.abs(d))}</b> less than the ${d > 0 ? "perp" : "swap"}.</li>`;
  };
  const why: string[] = [];
  if (tradeDiff !== null) why.push(`opening and closing: ${money(Math.abs(tradeDiff))} ${tradeDiff > 0 ? "more on the perp" : tradeDiff < 0 ? "more on the swap" : "either way"} (each side's quoted spread at this size)`);
  if (fundDiff !== null) why.push(`funding: ${money(Math.abs(fundDiff))} ${fundDiff > 0 ? "more on the perp" : fundDiff < 0 ? "more on the swap" : "either way"} (perp: ${pf.payments} payment${pf.payments === 1 ? "" : "s"} at its current rate; swap: ${h.status === "in-hold" ? "one daily payment at the published rate" : "no payment in the hold"})`);
  const verdict =
    c.diffNow === null
      ? `<p class="warn">No difference shown: ${!swap.complete && swap.total !== null ? `the swap total covers only the payment Omni has published (${h.later} later payment${h.later === 1 ? " is" : "s are"} not published yet), so the two totals do not cover the same hold. Shorten the hold to compare like for like.` : "one of the totals is unknown (see the cells marked Unknown or Not published yet)."}</p>`
      : `<ul class="cmp-verdict">${diffWords(c.diffNow, "At the perp's current funding rate")}${diffWords(c.diffAvg, "At the perp's last-24 h average rate")}</ul>${why.length ? `<p class="note">Where the gap comes from: ${why.join("; ")}.</p>` : ""}`;

  const qWhen = (l: Leg) => (l.qAt ? `${when(l.qAt)}` : "time not recorded");
  return `<p class="count">${esc(p.label)} · ${st.side === "long" ? "Long" : "Short"} · ${money(st.size)} position · held ${holdText} from now (${nyText(start)}) · price moves not included</p>
<div class="table-wrap"><table class="calc-table cmp-table">
<thead><tr><th></th><th class="num">${esc(perp.tk)}<small>perpetual</small></th><th class="num">${esc(swap.tk)}<small>swap</small></th></tr></thead>
<tbody>
<tr><td>Tracks</td>${cell(`<small>${esc(p.perpRef)}</small>`)}${cell(`<small>${esc(p.swapRef)}</small>`)}</tr>
<tr><td>Open <small>estimated</small></td>${costCell(perp.open)}${costCell(swap.open)}</tr>
<tr><td>Close <small>estimated from today's quote</small></td>${costCell(perp.close)}${costCell(swap.close)}</tr>
<tr><td>Funding <small>at the perp's current rate</small></td>${payCell(pf.now, esc(perpNowSub))}${swapFundCell}</tr>
<tr><td>Funding <small>at the perp's 24 h average</small></td>${payCell(pf.avg, esc(perpAvgSub))}${cell(`<small>same as above: swap rates are published, not averaged</small>`, "muted")}</tr>
<tr class="cmp-rehead" aria-hidden="true"><td></td><td class="num">${esc(perp.tk)}</td><td class="num">${esc(swap.tk)}</td></tr>
<tr class="best"><td><b>Total</b> <small>current perp rate</small></td>${totalCell(perp, perp.total)}${swapTotalCell}</tr>
<tr><td><b>Total</b> <small>perp 24 h average</small></td>${totalCell(perp, perp.totalAvg)}${swapPartial ? cell(`<small>known part only, as above</small>`, "muted") : cell(`<small>same as above</small>`, "muted")}</tr>
<tr><td>Trading hours</td>${cell("<small>24/7</small>")}${cell(`<small>${esc(sessionHours(swapM.base))}; ${SESSION_WORD[swap.sessionOpen]} now</small>`)}</tr>
<tr><td>Quote time</td>${cell(`<small>${qWhen(perp)}</small>`)}${cell(`<small>${qWhen(swap)}</small>`)}</tr>
</tbody></table></div>
${sessionLine(swap, swapM.base)}
${verdict}
<p class="note"><b>${MATCH_LABEL[p.match]}.</b> ${esc(p.why)} Sources: Omni's <a href="https://docs.variational.io/omni/trading/tradfi" target="_blank" rel="noopener">TradFi perps</a> and <a href="https://docs.variational.io/omni/trading/swaps#instrument-reference" target="_blank" rel="noopener">swaps instrument reference</a>.${p.key === "XAU" ? ` ${NOT_PAIRED.map((x) => `${x.tk} is not used: ${x.why}.`).join(" ")}` : ""}</p>
<p class="note">How it is counted: open and close each use the one-way cost of a market order of this size (buy and sell averaged) from Omni's indicative quotes, so the close is estimated from today's quote and can differ when you actually close. Omni charges no trading fee. Perp funding is paid every ${(perpM.intS ?? 0) / 3600} h; a positive rate means longs pay. The swap pays once per trading day at the daily close (17:00 New York), with separate published long and short rates; a payment that covers a weekend or holiday already includes those days and is counted once. A payment counts when the position is open at that moment.</p>
<p class="note"><b>Hyperliquid and Lighter: No verified match.</b> We have not confirmed that a market there tracks the same reference, so none is shown; that does not mean ${esc(p.label.toLowerCase())} is not traded there.</p>
<p class="fresh">Data: Omni snapshot ${snap ? `${when(snap.t)} (${ago(snap.t)})` : DASH}. <button type="button" class="link" id="cmp-copy">Copy link to this comparison</button> <span class="muted" id="cmp-copied" aria-live="polite"></span></p>`;
}

// ---------- live order books (market page) ----------

const LIVE_SIZES = [1_000, 10_000, 100_000];
const LIGHTER = "https://mainnet.zklighter.elliot.ai/api/v1";
let lighterMarkets: Promise<Map<string, number>> | null = null;

async function hlBook(coin: string, nSigFigs?: number): Promise<{ bids: Level[]; asks: Level[] }> {
  const res = await fetch("https://api.hyperliquid.xyz/info", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(nSigFigs ? { type: "l2Book", coin, nSigFigs } : { type: "l2Book", coin }),
  });
  if (!res.ok) throw new Error(`Hyperliquid HTTP ${res.status}`);
  return parseHlBook(await res.json());
}

async function hlCoin(base: string): Promise<string | null> {
  const res = await fetch("https://api.hyperliquid.xyz/info", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "meta" }) });
  if (!res.ok) return null;
  const meta = await res.json();
  const want = normalizeSymbol(base);
  const names: string[] = (meta?.universe ?? []).filter((u: { isDelisted?: boolean }) => !u.isDelisted).map((u: { name: string }) => u.name);
  return names.find((n) => n.toUpperCase() === want) ?? names.find((n) => normalizeSymbol(n) === want) ?? null;
}

async function hlCosts(base: string, sizes: number[] = LIVE_SIZES): Promise<(number | null)[] | string> {
  const coin = await hlCoin(base);
  if (!coin) return "not listed";
  const full = await hlBook(coin);
  const mid = midOf(full.bids, full.asks) ?? undefined;
  const out: (number | null)[] = [];
  for (const size of sizes) {
    let c = bookCost(full.bids, full.asks, size, TAKER_FEE.hl);
    for (const n of [5, 4, 3]) {
      if (c !== null) break;
      const agg = await hlBook(coin, n);
      c = bookCost(agg.bids, agg.asks, size, TAKER_FEE.hl, mid);
    }
    out.push(c);
  }
  return out;
}

async function lighterCosts(base: string, sizes: number[] = LIVE_SIZES): Promise<(number | null)[] | string> {
  lighterMarkets ??= fetch(`${LIGHTER}/orderBooks`)
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`Lighter HTTP ${r.status}`))))
    .then((d) => {
      const map = new Map<string, number>();
      for (const o of d?.order_books ?? []) if (o?.market_type === "perp" && o?.status === "active") map.set(normalizeSymbol(String(o.symbol)), Number(o.market_id));
      return map;
    });
  const id = (await lighterMarkets).get(normalizeSymbol(base));
  if (id === undefined) return "not listed";
  const res = await fetch(`${LIGHTER}/orderBookOrders?market_id=${id}&limit=250`);
  if (!res.ok) throw new Error(`Lighter HTTP ${res.status}`);
  const { bids, asks } = parseLighterBook(await res.json());
  return sizes.map((size) => bookCost(bids, asks, size, TAKER_FEE.lighter));
}

async function liveCost(m: MarketRow) {
  const host = document.getElementById("live-cost");
  if (!host) return;
  const head = host.querySelector(".chart-head")!.outerHTML;
  const row = (name: string, note: string, vals: (number | null)[] | string) => {
    const cells =
      typeof vals === "string"
        ? `<td class="num muted" colspan="${LIVE_SIZES.length}">${esc(vals)}</td>`
        : vals.map((v) => (v === null ? `<td class="num muted" title="Visible book cannot fill this size">thin</td>` : `<td class="num">${bps(v)}</td>`)).join("");
    return `<tr><td><b>${name}</b><div class="nm">${note}</div></td>${cells}</tr>`;
  };
  const settle = async (p: Promise<(number | null)[] | string>) => p.catch((e: unknown) => `unavailable (${e instanceof Error ? e.message : String(e)})`);
  host.innerHTML = `${head}<p class="muted empty">Loading order books…</p>`;
  const [hl, lt] = m.type === "perp" ? await Promise.all([settle(hlCosts(m.base)), settle(lighterCosts(m.base))]) : ["swap: not compared", "swap: not compared"];
  const omni = LIVE_SIZES.map((s) => (s === 1_000 ? m.o1k : s === 100_000 ? m.o100k : undefined));
  host.innerHTML = `${head}<div class="table-wrap flat"><table>
<thead><tr><th>Venue</th>${LIVE_SIZES.map((s) => `<th class="num">${usd(s)}</th>`).join("")}</tr></thead>
<tbody>
${`<tr><td><b>Omni</b><div class="nm">indicative quote, ${snap ? ago(snap.t) : ""} · no fee</div></td>${omni.map((v) => (v === undefined ? `<td class="num muted" title="Omni quotes only $1K and $100K">${DASH}</td>` : v === null ? `<td class="num muted">${DASH}</td>` : `<td class="num">${bps(v)}</td>`)).join("")}</tr>`}
${row("Hyperliquid", "live order book · 4.5 bps taker fee", hl)}
${row("Lighter", "live order book · standard account, no fee", lt)}
</tbody></table></div><p class="note">Basis points of each venue's own mid, one way (buy and sell averaged), fee included. Omni's firm quote on submit can differ from its indicative quote.</p>`;
  document.getElementById("live-refresh")?.addEventListener("click", () => liveCost(m));
}

// ---------- wiring ----------

function bindShell() {
  document.getElementById("theme")?.addEventListener("click", () => {
    const cur = document.documentElement.dataset.theme ?? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
    const next = cur === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    try {
      localStorage.setItem("omnitape:theme", next);
    } catch {
      /* private mode: theme just won't persist */
    }
  });
}

function bindList(st: ListState, rerender: () => void) {
  // On Markets every change goes into the address; typing replaces the entry, clicks add one.
  const isList = st === list;
  const commit = (push: boolean) => {
    if (isList) writeList(push);
    rerender();
  };
  document.querySelectorAll<HTMLButtonElement>("[data-cls]").forEach((b) =>
    b.addEventListener("click", () => {
      st.cls = b.dataset.cls as ListState["cls"];
      st.sub = "";
      commit(true);
    }),
  );
  document.querySelectorAll<HTMLButtonElement>("[data-sub]").forEach((b) =>
    b.addEventListener("click", () => {
      st.sub = (b.dataset.sub ?? "") as AssetClass | "";
      commit(true);
    }),
  );
  document.querySelector<HTMLButtonElement>("[data-fresh]")?.addEventListener("click", () => {
    st.fresh = !st.fresh;
    commit(true);
  });
  document.querySelectorAll<HTMLElement>(".controls [data-k]").forEach((el) => {
    const k = el.dataset.k as "q" | "type" | "minVol" | "steady";
    el.addEventListener(k === "q" ? "input" : "change", () => {
      const v = (el as HTMLInputElement).value;
      if (k === "minVol") st.minVol = Number(v);
      else if (k === "steady") st.steady = v === "1";
      else if (k === "type") st.type = v as ListState["type"];
      else st.q = v;
      if (isList) writeList(k !== "q");
      rerender();
      if (k === "q") {
        const inp = document.querySelector<HTMLInputElement>('.controls [data-k="q"]')!;
        inp.focus();
        inp.setSelectionRange(v.length, v.length);
      }
    });
  });
  document.querySelectorAll<HTMLButtonElement>("[data-view]").forEach((b) =>
    b.addEventListener("click", () => {
      st.map = b.dataset.view === "map";
      commit(true);
    }),
  );
  document.querySelectorAll<HTMLButtonElement>("[data-size]").forEach((b) =>
    b.addEventListener("click", () => {
      st.size = b.dataset.size === "vol" ? "vol" : "oi";
      commit(true);
    }),
  );
  const save = document.getElementById("heat-save") as HTMLButtonElement | null;
  save?.addEventListener("click", () => void saveHeat(save));
  document.getElementById("card-sort")?.addEventListener("change", (ev) => {
    const [key, dir] = (ev.target as HTMLSelectElement).value.split(":");
    st.sort = key;
    st.dir = dir === "1" ? 1 : -1;
    commit(false);
  });
  // "See all" filters the table below the cards: bring it into view as well.
  document.querySelectorAll<HTMLAnchorElement>(".hl-all").forEach((a) =>
    a.addEventListener("click", () => {
      if (!a.getAttribute("href")!.startsWith("#/?")) return;
      if (a.getAttribute("href") === location.hash) showList();
      else jumpToList = true;
    }),
  );
  document.getElementById("arc-close")?.addEventListener("click", () => {
    document.getElementById("arc-notice")?.remove();
    try {
      localStorage.setItem(ARC_KEY, "1");
    } catch {
      /* private mode: it comes back next time */
    }
  });
  document.querySelectorAll<HTMLButtonElement>("[data-sort]").forEach((b) =>
    b.addEventListener("click", () => {
      const key = b.dataset.sort!;
      if (st.sort === key) st.dir = st.dir === 1 ? -1 : 1;
      else {
        st.sort = key;
        st.dir = key === "tk" || key === "cls" ? 1 : -1; // names and classes read A→Z first
      }
      commit(false);
    }),
  );
}

// ---------- VAR points -> airdrop ----------

/** Variational on X, 24 Sep 2026: VAR tokenomics, 150K points a week, 1-point minimum. */
const VAR_ANNOUNCEMENT = "https://x.com/variational_io/status/2102929439063765192";
/** Variational on X, 1 Dec 2026: airdrop registration open. */
const VAR_REG_POST = "https://x.com/variational_io/status/2127836109665353740";
const VAR_TERMS = "https://docs.variational.io/token/airdrop-terms-and-conditions";
const VAR_TOKEN_DOC = "https://docs.variational.io/token/usdvar";
const pctRange = (r: { lo: number; hi: number }) => (r.lo === r.hi ? sharePctLabel(r.lo) : `${+(r.lo * 100).toFixed(2)}–${+(r.hi * 100).toFixed(2)}%`);
const mcapRange = (fdv: number, r: { lo: number; hi: number } | null) =>
  !r ? DASH : r.lo === r.hi ? fdvLabel(fdv * r.lo) : `${fdvLabel(fdv * r.lo)}–${fdvLabel(fdv * r.hi)}`;

/** Registration countdown text; the TGE-wave cutoff joins it once announced. */
function regLeft(now = Date.now()): string {
  const final = `Final deadline in <b>${timeLeftLabel(REG_DEADLINE, now)}</b>`;
  return TGE_CUTOFF === null ? `${final} · TGE-wave cutoff not announced yet` : `TGE-wave cutoff in <b>${timeLeftLabel(TGE_CUTOFF, now)}</b> · ${final}`;
}

function regBox(): string {
  return `<section class="chart reg-box" aria-labelledby="reg-h"><div class="chart-head"><h3 id="reg-h">Register to claim: open until 27 Feb 2027, 00:00 UTC</h3></div>
<p class="reg-left" id="reg-left" aria-live="off">${regLeft()}</p>
<p>Points only turn into VAR for wallets that register and sign the airdrop terms. Variational <a href="${VAR_REG_POST}" target="_blank" rel="noopener">opened registration on 1 December 2026</a>; allocations of wallets that never register are forfeited.</p>
<details class="reg-more"><summary>What registering involves: two waves, official app only, who is excluded</summary><ul class="reg-list">
<li><b>Two waves.</b> Register before the first cutoff and the tokens arrive at TGE; register after it and they come in a later distribution. Variational has not announced that cutoff yet and says it will come with the TGE and tokenomics details in the coming weeks, so registering early is the safe choice.</li>
<li><b>Only in the official app.</b> Register at <a href="https://omni.variational.io" target="_blank" rel="noopener">omni.variational.io</a>: connect the wallet that holds your points and sign the terms. You pay any gas. No other site, form or DM is part of it.</li>
<li><b>Never an exchange deposit address.</b> Tokens go to the wallet that registered, once, and cannot be redirected.</li>
<li><b>Excluded:</b> people in or from the US, Canada, Taiwan, mainland China and sanctioned regions; anyone under 18. VPNs, proxies and Tor are not allowed, and Variational may ask some wallets for KYC.</li>
<li><b>One person, one share.</b> Wallets Variational judges to be under common control may be merged, cut or voided.</li>
</ul></details>
<p class="note">A summary of the <a href="${VAR_TERMS}" target="_blank" rel="noopener">VAR Airdrop Terms</a> (updated 1 December 2026), not legal advice; the terms decide. The deadline may be extended by Variational.</p>
</section>`;
}

const perPtText = (x: number) =>
  !Number.isFinite(x) ? DASH : x === 0 ? "$0" : x >= 1000 ? `$${Math.round(x).toLocaleString("en-US")}` : x >= 10 ? `$${x.toFixed(1)}` : x >= 1 ? `$${x.toFixed(2)}` : `$${x.toPrecision(2)}`;
const timesText = (x: number) => (x >= 100 ? Math.round(x).toLocaleString("en-US") : x.toFixed(1));
const pointWord = (x: number) => (x === 1 ? "point" : "points");

/** Volume-weighted typical Omni one-way cost at $1K across liquid markets, in bps; null without market data. */
function typicalOmniBps(): number | null {
  const ms = (snap?.markets ?? []).filter((m) => m.o1k !== null && (m.vol ?? 0) >= 1_000_000);
  const w = ms.reduce((a, m) => a + m.vol!, 0);
  return w > 0 ? ms.reduce((a, m) => a + m.o1k! * m.vol!, 0) / w : null;
}

/** "Points for $X" in a card or a table cell, with one rule everywhere. */
function needText(st: DropState, fdv: number, short = false): string {
  const n = targetNeed(st.target, fdv, st.total, st.share);
  if (!n) return DASH;
  if (!n.reachable) return `<span class="neg" title="The whole airdrop is worth ${fdvLabel(n.pool)} at this FDV">${short ? "Not reachable" : "Not reachable at this FDV"}</span>`;
  return pointsLabel(n.points);
}

/** Polymarket's prices for VAR's FDV and launch date, as market prices with their time and source. */
function pmBox(): string {
  const p = pmData;
  if (!p || (!p.fdv && !p.launch)) return "";
  const parts: string[] = [];
  const f = p.fdv;
  if (f && f.median !== null) {
    const use = Math.max(FDV_MIN, Math.round(f.median / 1e7) * 1e7);
    const hi = f.strikes.find((s) => s.yes <= 0.5);
    const lo = [...f.strikes].reverse().find((s) => s.yes >= 0.5);
    parts.push(`traders put about even odds on VAR's FDV one day after launch being above <b>${fdvLabel(f.median)}</b> (between the ${lo ? fdvLabel(lo.fdv) : DASH} market at ${lo ? +(lo.yes * 100).toFixed(1) : DASH}% and the ${hi ? fdvLabel(hi.fdv) : DASH} market at ${hi ? +(hi.yes * 100).toFixed(1) : DASH}%) <button type="button" class="use" data-pmfdv="${use}">Use ${fdvLabel(use)}</button>`);
  }
  const l = p.launch?.open[0];
  if (l) parts.push(`"${esc(l.q)}" trades at <b>${Math.round(l.yes * 100)}%</b> Yes`);
  if (!parts.length) return "";
  return `<p class="pm-line"><b>Prediction market</b> · <a href="${esc(f?.url ?? p.launch!.url)}" target="_blank" rel="noopener">Polymarket</a>, read ${when(p.t)}: ${parts.join("; ")}.<br><small class="muted">What traders paid${f?.vol ? ` (${usd(f.vol)} traded across the FDV markets)` : ""}, interpolated on a log scale between strikes; not a forecast by Omni Tape and not advice.${l ? ` See also <a href="${esc(p.launch!.url)}" target="_blank" rel="noopener">the launch-date market</a>.` : ""}</small></p>`;
}

function viewDrop(): string {
  const st = readDrop(location.hash.split("?")[1] ?? "");
  const num = (k: string, v: number | null, extra = "") =>
    `<input type="number" step="any" data-d="${k}" value="${v === null || !Number.isFinite(v) ? "" : v}" ${extra}>`;
  const err = (k: string) => `<small class="field-err" data-err="${k}" role="alert"></small>`;
  return `<div class="lede"><h1>VAR points → airdrop estimate</h1><p>Type your Variational points and pick an FDV to see what they might be worth at TGE, next to where HYPE and LIT traded at launch, at their lows and at their peaks. Arithmetic on public numbers, not a prediction and not advice.</p></div>
${regBox()}
<form class="calc" id="drop-form" onsubmit="return false">
  <label>Your points${num("pts", st.points)}${err("pts")}</label>
  <label>Target (USD, optional)${num("target", st.target || null, 'placeholder="e.g. 5000"')}${err("target")}</label>
  <label>Total points at TGE${num("total", st.total)}<small class="muted" id="total-kind"></small>${err("total")}</label>
  <label>TGE date<input type="date" data-d="tge" id="tge-date" min="${new Date().toISOString().slice(0, 10)}" max="${TGE_MAX}" value="${esc(st.tge ?? (Date.now() < Date.parse(DROPS_END) + 86_400_000 ? DROPS_END : ""))}"><small class="muted" id="tge-hint"></small>${err("tge")}</label>
  <label>Airdrop share (%)${num("share", Number.isFinite(st.share) ? +(st.share * 100).toPrecision(15) : null)}${err("share")}</label>
  <label class="tge-cont" id="tge-cont" hidden><input type="checkbox" data-d="cont" ${st.cont ? "checked" : ""}><span>Weekly drops go on after 2026, until this TGE date<small class="muted">Variational's <a href="https://docs.variational.io/omni/rewards/points" target="_blank" rel="noopener">points docs</a> end them by 31 December 2026; its <a href="https://www.variational.io/blog/var-tokenomics-and-tge-timing" target="_blank" rel="noopener">TGE post</a> says they run until TGE. It has not said what happens if TGE slips.</small></span></label>
</form>
<details class="note total-meaning"><summary>Which "total points"?</summary><ul class="drop-notes">
<li><b>Estimated total points at TGE</b> (the default, ${totalLabel(DEFAULT_TOTAL_POINTS)}): every point expected to exist when the airdrop is split, our estimate (see Assumptions). This is the number the formula needs.</li>
<li><b>Your custom total:</b> type any other number; the result then says "a custom total".</li>
<li><b>Announced points to date</b> is not offered. Variational has published no cumulative total, and public tallies we found add up the weekly drops but leave out some weeks and the referral and boost points, so none can be checked against a source, a date and its coverage. A total to date would also undercount the drops still to come before TGE.</li>
</ul></details>
<section class="drop-fdv">
  <div class="drop-fdv-head"><span>FDV <small class="muted" id="drop-fdv-hint"></small></span><b id="drop-fdv-val"></b></div>
  <input type="range" id="drop-slider" min="0" max="1000" step="1" value="${sliderFromFdv(st.fdv)}" aria-label="FDV">
  <div class="drop-chips">${SCENARIOS.map((f) => `<button type="button" data-fdv="${f}">${fdvLabel(f)}</button>`).join("")}</div>
  ${err("fdv")}
  <p class="pm-line"><b>Last funding round</b> · <a href="https://www.variational.io/blog/series-b" target="_blank" rel="noopener">Variational, 18 November 2026</a>: $110M raised at a <b>${fdvLabel(SERIES_B)}</b> valuation <button type="button" class="use" data-pmfdv="${SERIES_B}">Use ${fdvLabel(SERIES_B)}</button><br><small class="muted">What investors paid for a share of the company, not a price for VAR; a token can open above or below it.</small></p>
  <div id="pm-box">${pmBox()}</div>
</section>
<div id="drop-out"></div>
<section class="chart"><div class="chart-head"><h3>What did your points cost?</h3></div>
<p class="note">Omni charges <a href="https://docs.variational.io/omni/trading/fees" target="_blank" rel="noopener">no trading fees</a>; you pay the spread, which goes to the OLP market maker, with 20% of it to the protocol treasury. A referrer receives 5% of the spread their referrals pay, in USDC; that does not lower the referred trader's own cost. This is an estimate: it applies a one-way cost per fill to the volume you enter, and that volume counts every fill, opens and closes alike. Leave the cost blank to use the volume-weighted Omni cost for a $1K order across markets with $1M+ daily volume; larger orders cost more (see Trade cost). Funding and price moves are not included.</p>
<form class="calc" id="cost-form" onsubmit="return false">
  <label>Your Omni volume (USD)${num("vol", st.vol || null, 'placeholder="e.g. 250000"')}<small class="muted">Opened $10K and closed $10K? Enter $20K total volume.</small>${err("vol")}</label>
  <label>Cost per fill (bps)${num("cbps", st.cbps, 'placeholder="auto"')}<small class="muted" id="cbps-hint"></small>${err("cbps")}</label>
</form>
<div id="cost-out"></div>
</section>
<section class="drop-share"><button type="button" class="go" id="drop-copy">Copy link to my scenario</button><a class="go" id="drop-x" target="_blank" rel="noopener">Share on X</a><span class="muted" id="drop-copied" aria-live="polite"></span></section>
<section class="chart"><div class="chart-head"><h3>Assumptions</h3></div><ul class="note drop-notes">
<li><b>Airdrop share 32% (official):</b> the genesis distribution in <a href="${VAR_ANNOUNCEMENT}" target="_blank" rel="noopener">Variational's 24 September 2026 VAR announcement</a> and the <a href="${VAR_TOKEN_DOC}" target="_blank" rel="noopener">$VAR token page</a>, proportional to points and fully unlocked at TGE. The airdrop terms let Variational add lock-ups later. Total supply is not public, so the math uses FDV directly.</li>
<li><b>Supply at TGE (official split):</b> the <a href="${VAR_TOKEN_DOC}" target="_blank" rel="noopener">token page</a> gives 32% genesis airdrop, 18% ecosystem reserve (released at the Foundation's discretion) and 50% team and investors (locked 12 months after TGE, then unlocking over at least three years). The airdrop share you enter drives the per-point value and your estimate. The day-one market cap is shown only with the official 32% airdrop, as a conditional example: 32% of supply trading (the airdrop alone) to 50% (the airdrop plus the whole 18% reserve). With any other share the day-one circulating supply is left unspecified. The token page also says treasury revenue will buy back and burn VAR.</li>
<li><b>Weekly points (official):</b> the same announcement says 150,000 points are distributed each week until TGE, which is set for Q4 2026. The <a href="https://docs.variational.io/omni/rewards/points" target="_blank" rel="noopener">points docs</a> add that drops land every Friday at 00:00 UTC and end no later than the end of Q4 2026.</li>
<li><b>Estimated total ${pointsLabel(DEFAULT_TOTAL_POINTS)} (our estimate, not official):</b> starts from "at least 10.2 million points" after the 13 November 2026 distribution, as counted by <a href="https://beincrypto.com/variational-airdrop-point-worth-after-raise/" target="_blank" rel="noopener">BeInCrypto (19 Nov 2026)</a> from the 3M retroactive points plus 150K each Friday. Adding the official 150K for the six Fridays left in 2026 (20 Nov – 25 Dec) gives ~11.1M. An earlier TGE means fewer points and more per point. If TGE moves into 2027, the docs' end date still stops the drops with 2026, so the total stays at 11.1M; tick "Weekly drops go on" to add 150K for each further Friday instead. The separate <a href="https://docs.variational.io/omni/trader-rewards" target="_blank" rel="noopener">trader rewards campaign</a> (from 12 August 2026, capped at 150,000 campaign points) is not counted here; if its points come on top of the weekly drops, the real total is higher. Change it if you have a better number.</li>
<li><b>Minimum balance and registration (official):</b> the announcement says an account needs at least ${MIN_POINTS} point to sign the VAR terms and claim the genesis airdrop; below that the page shows no personal estimate. The estimate assumes your wallet registers by the deadline above; points are not an entitlement, and Variational may adjust them or the allocation.</li>
<li><b>Boosts and referrals (official, <a href="https://docs.variational.io/omni/rewards/points" target="_blank" rel="noopener">points docs</a>):</b> pre-launch traders earn 10% more points, reward tiers add 0–5%, and a referrer earns 1 point for every 10 points their referrals earn. Enter your balance as shown in the app; these are already in it.</li>
<li><b>Benchmarks:</b> daily UTC closes, scanned from each token's launch through ${BENCH_SCANNED_THROUGH}, from <a href="https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint" target="_blank" rel="noopener">Hyperliquid's candle API</a> (HYPE/USDC spot) and <a href="https://apidocs.lighter.xyz/" target="_blank" rel="noopener">Lighter's candle API</a> (LIT/USDC spot). CoinGecko lists intraday extremes outside these (HYPE $3.81 low on launch day, LIT $7.86 in its first minutes), which were thin. Market cap uses <a href="https://www.coingecko.com/" target="_blank" rel="noopener">CoinGecko</a>'s circulating supply for that day (HYPE ~222M at its peak, LIT 250M); CoinGecko's free history starts 365 days back, so HYPE's 2024 rows show none.</li>
<li>Any sybil filtering or later rule changes (Variational reserves the right to modify points) change the real numbers. This page keeps nothing: your inputs live only in the link, and the <a href="#/about">visit count</a> never sees them.</li>
</ul></section>`;
}

function dropOut(st: DropState, errs: DropErrors): string {
  if (coreError(errs)) {
    return `<p class="warn drop-blocked">${[errs.pts, errs.total, errs.share, errs.fdv].filter(Boolean).map((x) => esc(x!)).join(". ")}. The estimate and sharing are paused until this is fixed.</p>`;
  }
  const per = perPoint(st.fdv, st.total, st.share);
  const eligible = st.points >= MIN_POINTS;
  const tgt = st.target > 0 && !errs.target;
  const mine = (x: number) => (eligible ? money(x) : DASH);
  const flt = tgeFloat(st.share);
  const cards = `<section class="drop-result" aria-label="Estimate">
<p class="drop-assume"><b>Scenario, not a forecast:</b> ${esc(dropAssumption(st))}.</p>
<div class="drop-used"><span>FDV <b>${fdvLabel(st.fdv)}</b></span><span>Airdrop share <b>${sharePctLabel(st.share)}</b></span><span>Total points <b>${totalLabel(st.total)}</b> <small>${totalKind(st.total, st.tge, st.cont) === "estimate" ? "estimated at TGE" : "your custom total"}</small></span></div>
<p class="drop-formula"><span class="muted">Your points ÷ total points × FDV × airdrop share</span><br><code>${esc(formulaText(st))}</code><br><small class="muted">The airdrop is a fixed slice of the FDV shared by every point, so a larger total leaves less per point: double the total and the estimate halves.</small></p>
<div class="kpis drop-kpis">
  <div><span>One point at ${fdvLabel(st.fdv)}</span><b>${perPtText(per)}</b><small>estimate</small></div>
  <div><span>Your drop · ${pointsLabel(st.points)} ${pointWord(st.points)}</span>${eligible ? `<b>${money(per * st.points)}</b><small>estimate, if split by points</small>` : `<b class="neg">Not eligible</b><small>Variational's minimum to claim is ${MIN_POINTS} point</small>`}</div>
  <div><span>${tgt ? `Points for ${money(st.target)}` : "Your share of the drop"}</span><b>${tgt ? needText(st, st.fdv) : eligible ? shareLabel(st.points, st.total) : DASH}</b><small>of ${totalLabel(st.total)} points</small></div>
  ${
    flt
      ? `<div><span>Day-one market cap · example</span><b>${mcapRange(st.fdv, flt)}</b><small>if ${pctRange(flt)} of supply trades on day one</small></div>`
      : `<div><span>Day-one market cap</span><b class="muted">${DASH}</b><small>${FLOAT_UNSPECIFIED} (custom ${sharePctLabel(st.share)} airdrop).</small></div>`
  }
</div></section>`;

  const cells = (fdv: number) => {
    const p = perPoint(fdv, st.total, st.share);
    return `<td class="num">${fdvLabel(fdv)}</td><td class="num">${perPtText(p)}</td><td class="num strong">${mine(p * st.points)}</td>${tgt ? `<td class="num">${needText(st, fdv, true)}</td>` : ""}`;
  };
  const tgtTh = tgt ? `<th class="num">Points for ${money(st.target)}</th>` : "";
  const scen = `<section class="chart"><div class="chart-head"><h3>FDV scenarios</h3></div><p class="note">Every row assumes the ${sharePctLabel(st.share)} airdrop is split in proportion to points among ${totalLabel(st.total)} total points. ${
   flt
     ? `The day-one market cap is a conditional example, not a known number. The official split is 32% genesis airdrop (unlocked at TGE), 18% ecosystem reserve (released at the Foundation's discretion) and 50% team and investors (locked for 12 months). The range runs from only the airdrop trading (32%) to the airdrop plus the whole reserve (32% + 18% = 50%).`
     : `${FLOAT_UNSPECIFIED}: a custom airdrop share changes the dollar estimate only, and the page does not guess how much VAR would trade on day one. With the official 32% airdrop the table shows an example day-one market cap.`
 }</p><div class="table-wrap flat"><table class="calc-table">
<thead><tr><th class="num">FDV</th><th class="num">Per point</th><th class="num">Your drop</th>${tgtTh}${flt ? `<th class="num">Day-one market cap (example)</th>` : ""}</tr></thead>
<tbody>${[...new Set([...SCENARIOS, st.fdv])].sort((a, b) => a - b).map((f) => `<tr class="${f === st.fdv ? "best" : ""}">${cells(f)}${flt ? `<td class="num muted">${mcapRange(f, flt)}</td>` : ""}</tr>`).join("")}</tbody></table></div></section>`;

  const PEAK = BENCHMARKS.find(isOutlier) ?? BENCHMARKS[0];
  const mcapCell = (x: (typeof BENCHMARKS)[number]) => {
    const m = benchMcap(x);
    if (m == null) return `<td class="num muted" title="CoinGecko's free history covers the last 365 days only">${DASH}</td>`;
    return `<td class="num">${fdvLabel(m)}<small class="muted"> ${Math.round((x.circ! / 1e9) * 100)}% trading</small></td>`;
  };
  const bench = `<section class="chart"><div class="chart-head"><h3>If VAR traded where HYPE and LIT did</h3></div>
<p class="note">VAR's FDV set equal to each token's FDV on that day: price × 1B max supply, daily UTC close on the token's own spot market, scanned from launch through ${BENCH_SCANNED_THROUGH} (sources under Assumptions). The ${sharePctLabel(st.share)} VAR share is applied, not HYPE's ${BENCH_AIRDROP.HYPE * 100}% or LIT's ${BENCH_AIRDROP.LIT * 100}%. Launch days come first; lows are the lowest daily close after launch day. "Use" applies that FDV above, including values past the slider's $10B end.</p>
<p class="note">Market cap counts only the tokens trading that day, the figure most price lists show. At its peak HYPE had ${fdvLabel(PEAK.fdv)} FDV but about ${fdvLabel(benchMcap(PEAK) ?? 0)} market cap: roughly three quarters of its supply was not trading yet. Rows tagged <span class="tag outlier">outlier</span> sit above the slider's $10B end, a valuation only a few tokens have reached; read them as a ceiling, not a typical launch. The drop still uses FDV, because VAR's share is a share of the whole supply. ${
   flt
     ? `Under the official split VAR would open with ${pctRange(flt)} of its supply trading in the example range, close to LIT's 25% and HYPE's ~22%, so these FDVs compare fairly.`
     : `${FLOAT_UNSPECIFIED} (custom ${sharePctLabel(st.share)} airdrop), so compare FDVs only, not market caps.`
 }</p>
<div class="table-wrap flat"><table class="calc-table">
<thead><tr><th>Token</th><th>Moment</th><th>Date</th><th class="num">Price</th><th class="num">Market cap</th><th class="num">FDV</th><th class="num">Per point</th><th class="num">Your drop</th>${tgtTh}<th></th></tr></thead>
<tbody>${BENCHMARKS.map(
    (x) =>
      `<tr class="bench pick ${x.fdv === st.fdv ? "best" : ""}" data-bfdv="${x.fdv}"><td><b>${x.token}</b></td><td class="nm" ${x.note ? `title="${esc(x.note)}"` : ""}>${x.label}${isOutlier(x) ? ` <span class="tag outlier" title="FDV above $10B: a valuation only a few tokens have reached">outlier</span>` : ""}</td><td>${x.date}</td><td class="num">$${x.price}</td>${mcapCell(x)}${cells(x.fdv)}<td><button type="button" class="use" data-bfdv="${x.fdv}" aria-label="Use ${x.token} ${esc(x.label.toLowerCase())} FDV, ${fdvLabel(x.fdv)}">${x.fdv === st.fdv ? "In use" : "Use this FDV"}</button></td></tr>`,
  ).join("")}</tbody></table></div></section>`;

  return cards + scen + bench;
}

/** Results of the points-cost section only; its inputs stay put so typing is never interrupted. */
function costOut(st: DropState, errs: DropErrors, live: number | null): string {
  if (coreError(errs)) return `<p class="muted">Fix the inputs above to see this.</p>`;
  if (errs.vol || errs.cbps) return `<p class="muted">Fix the cost inputs above to see this.</p>`;
  if (!(st.vol > 0)) return `<p class="muted">Enter your volume to see it.</p>`;
  const used = effectiveBps(st, live);
  if (used === null && dataLoading) return `<p class="muted">Loading the live spread… enter your own cost per fill to skip the wait.</p>`;
  if (used === null) return `<p class="warn">Spread unavailable — enter your own cost per fill.</p>`;
  const per = perPoint(st.fdv, st.total, st.share);
  const cost = (st.vol * used) / 1e4;
  const cpp = costPerPoint(st.vol, used, st.points);
  const be = breakEvenFdv(cpp, st.total, st.share);
  // Below the claim minimum the points pay nothing back, so only the cost side is shown.
  const eligible = st.points >= MIN_POINTS;
  const payback = !eligible
    ? `Below ${MIN_POINTS} point there is no claim, so no break-even FDV or payback multiple.`
    : cpp === 0
      ? `At 0 bps your points cost nothing in spread, so there is no payback multiple.`
      : `At ${fdvLabel(st.fdv)} a point is worth ${perPtText(per)}, ${per >= cpp ? `<b class="pos">${timesText(per / cpp)}×</b> what it cost` : `<b class="neg">less than</b> it cost`}.`;
  return `<section class="kpis drop-kpis">
  <div><span>Estimated spread cost</span><b>${money(cost)}</b><small>at ${+used.toPrecision(4)} bps per fill</small></div>
  <div><span>Cost per point</span><b>${perPtText(cpp)}</b></div>
  <div><span>Break-even FDV</span>${eligible ? `<b>${fdvLabel(be)}</b>` : `<b>${DASH}</b><small>Needs at least ${MIN_POINTS} point to claim</small>`}</div>
</section><p class="note">${payback}</p>`;
}

/** The exact text Share on X posts; same labels as the cards. */
/** The one assumption behind every dollar figure, worded the same on the card and in the X text. */
function dropAssumption(st: DropState): string {
  return `${fdvLabel(st.fdv)} FDV, the ${sharePctLabel(st.share)} airdrop split in proportion to points among ${totalPhrase(st.total, st.tge, st.cont)}`;
}

function dropTweet(st: DropState): string {
  const per = perPoint(st.fdv, st.total, st.share);
  const value = st.points >= MIN_POINTS ? `≈ ${money(per * st.points)}` : `= not eligible (minimum ${MIN_POINTS} point)`;
  return `VAR airdrop scenario (an estimate, not a forecast): ${pointsLabel(st.points)} Variational ${pointWord(st.points)} ${value} (${perPtText(per)}/pt) at ${dropAssumption(st)}. Mine on Omni Tape:`;
}

function bindDrop() {
  const out = document.getElementById("drop-out");
  const slider = document.getElementById("drop-slider") as HTMLInputElement | null;
  if (!out || !slider) return;
  const regEl = document.getElementById("reg-left");
  const tick = window.setInterval(() => {
    if (!regEl || !document.body.contains(regEl)) return window.clearInterval(tick); // the reader has left the page
    regEl.innerHTML = regLeft();
  }, 60_000);
  let st = readDrop(location.hash.split("?")[1] ?? "");
  // One link for the address bar, Copy link and Share on X.
  const link = () => `${location.origin}/#/var?${writeDrop(st)}`;
  const tgeInput = document.getElementById("tge-date") as HTMLInputElement;
  const totalInput = document.querySelector<HTMLInputElement>('[data-d="total"]')!;
  const paint = () => {
    if (!document.body.contains(out)) return; // the reader has left the page
    const live = typicalOmniBps(); // null until market data arrives (or if it never does)
    st = pinAuto(st, live);
    const errs = dropErrors(st);
    const ok = !Object.keys(errs).length;
    document.querySelectorAll<HTMLElement>("[data-err]").forEach((el) => (el.textContent = errs[el.dataset.err as DropField] ?? ""));
    // A wrong input must not end up in a link: keep the last good URL and hide sharing.
    document.querySelector<HTMLElement>(".drop-share")!.hidden = !ok;
    if (ok) history.replaceState(null, "", `#/var?${writeDrop(st)}`);
    document.getElementById("drop-fdv-val")!.textContent = fdvLabel(st.fdv);
    document.getElementById("total-kind")!.textContent = Number.isFinite(st.total) ? (totalKind(st.total, st.tge, st.cont) === "estimate" ? "Our estimate (see Assumptions)" : "Your custom total") : "";
    const late = Boolean(st.tge && validTge(st.tge) && st.tge > DROPS_END);
    document.getElementById("tge-cont")!.hidden = !late;
    const day = st.tge ?? tgeInput.value;
    const n = validTge(day) ? dropsUntil(day, st.cont) : NaN;
    document.getElementById("tge-hint")!.textContent = !Number.isFinite(n)
      ? ""
      : totalKind(st.total, st.tge, st.cont) === "custom"
        ? "Not used: you typed your own total. Pick a date to go back to the estimate."
        : `${totalLabel(COUNTED_POINTS)} counted on 13 Nov + ${n} weekly ${n === 1 ? "drop" : "drops"} of ${(WEEKLY_POINTS / 1000).toFixed(0)}K${late && !st.cont ? ", none after 2026" : ""}`;
    const pb = document.getElementById("pm-box");
    if (pb && pmData && !pb.childElementCount) pb.innerHTML = pmBox();
    document.getElementById("drop-fdv-hint")!.textContent = st.fdv > FDV_MAX ? "from the table, above the slider's range" : "";
    document.querySelectorAll<HTMLButtonElement>("[data-fdv]").forEach((b) => b.classList.toggle("on", Number(b.dataset.fdv) === st.fdv));
    const auto = st.abps ?? live;
    document.getElementById("cbps-hint")!.textContent =
      st.cbps !== null
        ? "Your value; clear it to use the automatic cost."
        : auto === null
          ? dataLoading
            ? "Loading the live spread…"
            : "Spread unavailable — enter your own."
          : `Blank uses ${+auto.toPrecision(4)} bps${st.abps !== null && st.abps !== live ? " (saved in this link)" : " (live)"}.`;
    out.innerHTML = dropOut(st, errs);
    document.getElementById("cost-out")!.innerHTML = costOut(st, errs, live);
    (document.getElementById("drop-x") as HTMLAnchorElement).href = `https://x.com/intent/post?text=${encodeURIComponent(dropTweet(st))}&url=${encodeURIComponent(link())}`;
    document.getElementById("drop-copied")!.textContent = "";
  };
  const read = (ev: Event) => {
    const el = ev.target as HTMLInputElement;
    const k = el.dataset.d as DropField | undefined;
    if (!k) return;
    if (el.dataset.d === "tge" || el.dataset.d === "cont") {
      if (el.dataset.d === "cont") st.cont = el.checked;
      else st.tge = el.value || null;
      if (!st.tge || st.tge <= DROPS_END) {
        st.cont = false;
        document.querySelector<HTMLInputElement>('[data-d="cont"]')!.checked = false;
      }
      if (!st.tge || validTge(st.tge)) {
        st.total = st.tge ? totalAt(st.tge, st.cont) : DEFAULT_TOTAL_POINTS;
        totalInput.value = String(st.total);
      }
      return paint();
    }
    // Keep what was typed, even when wrong, so the page can say what is wrong with it.
    const v = parseNum(el.value);
    if (k === "pts") st.points = v ?? NaN;
    else if (k === "total") {
      st.total = v ?? NaN; // the reader's own total no longer follows a date
      st.tge = null;
      st.cont = false;
    }
    else if (k === "share") st.share = v === null ? NaN : v / 100;
    else if (k === "target") st.target = v ?? 0;
    else if (k === "vol") st.vol = v ?? 0;
    else if (k === "cbps") st.cbps = v;
    else return;
    paint();
  };
  document.getElementById("drop-form")!.addEventListener("input", read);
  document.getElementById("cost-form")!.addEventListener("input", read);
  const setFdv = (f: number) => {
    st.fdv = f;
    slider.value = String(sliderFromFdv(f));
    paint();
  };
  slider.addEventListener("input", () => setFdv(fdvFromSlider(Number(slider.value))));
  document.querySelectorAll<HTMLButtonElement>("[data-fdv]").forEach((b) => b.addEventListener("click", () => setFdv(Number(b.dataset.fdv))));
  document.querySelector(".drop-fdv")?.addEventListener("click", (ev) => {
    const b = (ev.target as HTMLElement).closest<HTMLElement>("[data-pmfdv]");
    if (b) setFdv(Number(b.dataset.pmfdv));
  });
  out.addEventListener("click", (ev) => {
    const r = (ev.target as HTMLElement).closest<HTMLElement>("[data-bfdv]");
    if (!r) return;
    const viaKeys = (ev as MouseEvent).detail === 0; // Enter or Space on the button
    setFdv(Number(r.dataset.bfdv));
    if (viaKeys) out.querySelector<HTMLButtonElement>(`button.use[data-bfdv="${r.dataset.bfdv}"]`)?.focus();
    else document.querySelector(".drop-fdv")?.scrollIntoView({ behavior: "smooth", block: "center" });
  });
  document.getElementById("drop-copy")!.addEventListener("click", () => {
    const url = link();
    const note = document.getElementById("drop-copied")!;
    // Without clipboard access, hand over the link in a field the reader can select.
    const fallback = () => {
      note.innerHTML = `<label class="copy-fallback">Copy this link<input readonly value="${esc(url)}"></label>`;
      const inp = note.querySelector("input")!;
      inp.focus();
      inp.select();
    };
    try {
      if (!navigator.clipboard?.writeText) return fallback();
      navigator.clipboard.writeText(url).then(() => (note.textContent = "Link copied"), fallback);
    } catch {
      fallback();
    }
  });
  dropRefresh = paint;
  paint();
}

function dataWarn(): string {
  return !dataLoading && loadError ? `<p class="warn">Market data did not load (${esc(loadError)}). The calculator works; only the automatic spread is unavailable, so enter your own cost per fill.</p>` : "";
}
let jumpToList = false;
const showList = () => document.querySelector(".clsbar")?.scrollIntoView({ block: "start" });
const onVarPage = () => /^#\/?var(\?|$)/.test(location.hash);

/** Counts a page once per visit to it; filters and typed numbers are not new pages. */
let counted = "";
function countView() {
  const p = pageName(location.hash);
  if (!import.meta.env.PROD || p === counted) return;
  counted = p;
  pageview({ route: p.startsWith("/m/") ? "/m/[market]" : p, path: p });
}
if (import.meta.env.PROD) {
  // Whatever the script reads from the address bar is replaced by the bare page name.
  inject({ disableAutoTrack: true, beforeSend: (e) => ({ ...e, url: `${location.origin}${pageName(location.hash)}` }) });
}

async function route() {
  countView();
  const h = location.hash.replace(/^#\/?/, "");
  if (!onVarPage()) dropRefresh = null;
  if (!snap && dataLoading && !onVarPage()) {
    app.innerHTML = `<p class="loading">Loading the latest snapshot…</p>`;
    return; // boot() routes again once the data is in
  }
  if (!snap && !onVarPage()) {
    app.innerHTML = shell("", `<p class="warn">Could not load data: ${esc(loadError ?? "unknown error")}. The <a href="#/var">VAR points calculator</a> still works.</p>`);
    bindShell();
    return;
  }
  if (h.startsWith("m/")) return viewMarket(decodeURIComponent(h.slice(2)));
  if (h === "week" || h.startsWith("week/")) {
    window.scrollTo(0, 0);
    return viewWeek(h === "week" ? "latest" : decodeURIComponent(h.slice(5)));
  }
  if (h === "var" || h.startsWith("var?")) {
      app.innerHTML = shell("var", `<div id="data-warn">${dataWarn()}</div>` + viewDrop());
    bindShell();
    bindDrop();
    window.scrollTo(0, 0);
    return;
  }
  if (h === "calc" || h.startsWith("calc?")) {
    app.innerHTML = shell("calc", viewCalc());
    bindShell();
    bindCalc();
    window.scrollTo(0, 0);
    return;
  }
  if (h === "sources") {
    app.innerHTML = shell("sources", viewSources());
    bindShell();
    window.scrollTo(0, 0);
    return;
  }
  const which = h === "funding" ? "funding" : h === "cost" ? "cost" : h === "about" ? "about" : h === "watch" ? "watch" : "markets";
  const sameMarkets = which === "markets" && document.querySelector(".mk-page") !== null;
  const render = () => {
    // Redrawing the page empties it for a moment, which would throw the reader to the top.
    const keep = which === "markets" && document.querySelector(".mk-page") ? window.scrollY : null;
    if (which === "watch") {
      app.innerHTML = shell(which, viewWatch());
      bindShell();
      fillWatch();
      return;
    }
    app.innerHTML = shell(which, which === "funding" ? viewFunding() : which === "cost" ? viewCost() : which === "about" ? viewAbout() : viewMarkets());
    bindShell();
    if (which !== "about") bindList(which === "funding" ? gaps : which === "cost" ? costs : list, render);
    if (which === "markets") {
      const pw = document.getElementById("pwrap") as HTMLDetailsElement | null;
      if (pw && PHONE.matches) pw.open = false;
      fillPlatform();
      fillSparks();
      fillHeat();
      if (keep !== null) window.scrollTo(0, keep);
    }
  };
  render();
  if (jumpToList) showList();
  else if (!sameMarkets) window.scrollTo(0, 0); // filter changes and Back/Forward keep the reader's place
  jumpToList = false;
}

async function boot() {
  try {
    const saved = localStorage.getItem("omnitape:theme");
    if (saved === "light" || saved === "dark") document.documentElement.dataset.theme = saved;
  } catch {
    /* ignore */
  }
  loadWatch();
  app.innerHTML = `<p class="loading">Loading the latest snapshot…</p>`;
  // The VAR calculator needs no market data: it opens at once from the link, and the
  // data loads behind it (only its automatic spread waits for it).
  const load = (async () => {
    try {
      base = await resolveBase();
      [snap, meta, pmData] = await Promise.all([
        getJson<Snapshot>("latest.json"),
        getJson<typeof meta>("meta.json").catch(() => null),
        getJson<Polymarket>("polymarket.json").catch(() => null),
      ]);
    } catch (e) {
      snap = null;
      loadError = String(e);
    }
    dataLoading = false;
  })();
  window.addEventListener("hashchange", route);
  // The platform charts fold on phones; on wide screens their toggle is hidden, so
  // widening the window must open them (and narrowing folds them again, toggle shown).
  PHONE.addEventListener("change", (e) => {
    const pw = document.getElementById("pwrap") as HTMLDetailsElement | null;
    if (pw) pw.open = !e.matches;
    // Cards on phones, tables on wide screens.
    if (pw || /^#\/?(funding|cost|watch)(\?|$)/.test(location.hash)) void route();
  });
  document.addEventListener("click", (ev) => {
    const b = (ev.target as HTMLElement | null)?.closest<HTMLButtonElement>("[data-star]");
    if (!b) return;
    ev.preventDefault();
    const tk = b.dataset.star!;
    if (watch.has(tk)) watch.delete(tk);
    else watch.add(tk);
    saveWatch();
    if (location.hash.replace(/^#\/?/, "") === "watch") return void route();
    // Elsewhere, update the stars and the nav count in place so scroll and filters stay put.
    document.querySelectorAll<HTMLElement>(`[data-star="${CSS.escape(tk)}"]`).forEach((el) => (el.outerHTML = star(tk)));
    const nav = document.getElementById("nav-watch");
    if (nav) nav.innerHTML = `★ Watchlist${watch.size ? ` <span class="badge">${watch.size}</span>` : ""}`;
    document.querySelectorAll<HTMLElement>(".watch-link").forEach((el) => (el.textContent = `★ Watchlist${watch.size ? ` (${watch.size})` : ""}`));
  });
  await route();
  await load;
  if (onVarPage() && dropRefresh) {
    const w = document.getElementById("data-warn");
    if (w) w.innerHTML = dataWarn();
    dropRefresh();
  } else await route();
}

boot();
