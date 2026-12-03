// Text and numbers for the weekly digest page that are worth testing on their own:
// the share text (with a link to the exact week shown) and the $100K cost examples.

import { chg, usd } from "../format.ts";
import type { Digest, DigestRow } from "./summary.ts";

export const SITE = "omni-tape.vercel.app";
export const ORDER_USD = 100_000;

/** Link to one week's archived digest, e.g. omni-tape.vercel.app/#/week/2026-W48. */
export function weekLink(week: string): string {
  return `${SITE}/#/week/${week}`;
}

/** Dollars for a one-way cost in bps on a $100K order, from the unrounded median. */
export function orderUsd(bpsValue: number, size = ORDER_USD): number {
  return (size * bpsValue) / 1e4;
}

/** "$5.8", "$47", "$1,907": whole dollars from $10 up. */
export function costUsd(x: number | null | undefined): string {
  if (x === null || x === undefined || !Number.isFinite(x)) return "—";
  return x >= 10 ? `$${Math.round(x).toLocaleString("en-US")}` : `$${x.toFixed(1)}`;
}

export interface CostExample {
  tk: string;
  name: string;
  omni: number; // $ on a $100K one-way order, weekly median
  hl: number;
  n: number; // snapshots where both venues had a cost
  cheaper: "Omni" | "Hyperliquid";
}

function example(r: DigestRow): CostExample | null {
  const o = r.detail?.omni;
  const h = r.detail?.hl;
  if (o === null || o === undefined || h === null || h === undefined) return null;
  return { tk: r.tk, name: r.name, omni: orderUsd(o), hl: orderUsd(h), n: r.detail?.n ?? 0, cheaper: o < h ? "Omni" : "Hyperliquid" };
}

/** The busiest market where Omni was cheaper and the busiest where Hyperliquid was (each list is sorted by volume). */
export function costExamples(d: Digest): CostExample[] {
  return [d.omniCheaper[0], d.omniDearer[0]].filter((r): r is DigestRow => !!r).map(example).filter((x): x is CostExample => x !== null);
}

const short = (tk: string) => tk.replace(/-PERP$/, "");

// ---------- X's weighted length (twitter-text v3 rules) ----------

export const X_MAX = 280;
const URL_LEN = 23; // every link counts as a t.co link
// Code points in these ranges weigh 1; everything else (CJK, emoji, arrows…) weighs 2.
const LIGHT: [number, number][] = [
  [0, 4351],
  [8192, 8205],
  [8208, 8223],
  [8242, 8247],
];
// Links this site writes (scheme optional), e.g. omni-tape.vercel.app/#/week/2026-W48.
const URL_RE = /(?:https?:\/\/)?(?:[a-z0-9-]+\.)+(?:app|com|io|xyz|org|net|fun)(?:\/\S*)?/gi;

/** Length as X counts it: links 23, most Latin text 1 per character, other characters 2. Checked against twitter-text in tests. */
export function xLength(text: string): number {
  let n = 0;
  const rest = text.normalize("NFC").replace(URL_RE, () => {
    n += URL_LEN;
    return "";
  });
  for (const ch of rest) {
    const c = ch.codePointAt(0)!;
    n += LIGHT.some(([a, b]) => c >= a && c <= b) ? 1 : 2;
  }
  return n;
}

/**
 * The "Copy summary for X" text for the digest on screen. The week and its own
 * archive link always stay; when the text is over 280, lines go in this order:
 * new listings, the OI jump, the funding gaps, the cost comparison, the gold perp vs swap check.
 */
export function digestText(d: Digest): string {
  const p = d.platform;
  const tvl = p.then?.tvl && p.now.tvl ? ` TVL ${usd(p.now.tvl)} (${chg(p.now.tvl / p.then.tvl - 1, 1)})` : "";
  const head = `Omni, week ${d.week}:${tvl}`;
  const link = weekLink(d.week);
  // [text, drop order: lower goes first]
  const lines: [string, number][] = [];
  if (d.newListings.length) lines.push([`New: ${d.newListings.slice(0, 5).map((x) => short(x.tk)).join(", ")}${d.newListings.length > 5 ? ` +${d.newListings.length - 5}` : ""}`, 0]);
  const g = d.steadyGaps.slice(0, 3).map((x) => `${short(x.tk)} ${x.detail!.above! >= x.detail!.below! ? "↑" : "↓"}${Math.round(x.value * 100)}%`);
  if (g.length) lines.push([`Steadiest funding gaps: ${g.join(", ")}`, 2]);
  const up = d.oiUp[0];
  if (up) lines.push([`Biggest OI jump: ${short(up.tk)} ${chg(up.value, 0)}`, 1]);
  const ex = costExamples(d);
  if (ex.length) lines.push([`$100K order, Omni quote vs HL book+fee: ${ex.map((e) => `${short(e.tk)} ${costUsd(e.omni)} vs ${costUsd(e.hl)}`).join(", ")}`, 3]);

  const tf = d.tradfi;
  const ten = tf?.sizes[0];
  if (tf && tf.n && ten && ten.perp !== null && ten.swap !== null) {
    const to = new Date(tf.last! * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
    lines.push([`Gold 24h long, $${Math.round(ten.size / 1000)}K: perp ${costUsd(ten.perp)} vs swap ${costUsd(ten.swap)} (median of ${tf.n} checks to ${to})`, 4]);
  }
  const build = (keep: [string, number][]) => [head, ...keep.map(([t]) => t), link].join("\n");
  let keep = lines;
  for (let drop = 0; xLength(build(keep)) > X_MAX && drop <= 4; drop++) keep = keep.filter(([, pr]) => pr !== drop);
  return build(keep);
}
