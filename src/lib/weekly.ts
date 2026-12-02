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

/** The "Copy summary for X" text for the digest on screen. */
export function digestText(d: Digest): string {
  const p = d.platform;
  const tvl = p.then?.tvl && p.now.tvl ? ` TVL ${usd(p.now.tvl)} (${chg(p.now.tvl / p.then.tvl - 1, 1)})` : "";
  const parts = [`Omni, week ${d.week}:${tvl}`];
  if (d.newListings.length) parts.push(`New: ${d.newListings.slice(0, 5).map((x) => short(x.tk)).join(", ")}${d.newListings.length > 5 ? ` +${d.newListings.length - 5}` : ""}`);
  const g = d.steadyGaps.slice(0, 3).map((x) => `${short(x.tk)} ${x.detail!.above! >= x.detail!.below! ? "↑" : "↓"}${Math.round(x.value * 100)}%`);
  if (g.length) parts.push(`Steadiest funding gaps vs other venues: ${g.join(", ")}`);
  const up = d.oiUp[0];
  if (up) parts.push(`Biggest OI jump: ${short(up.tk)} ${chg(up.value, 0)}`);
  const ex = costExamples(d);
  if (ex.length) {
    parts.push(
      `$100K market order, weekly median (Omni quote vs Hyperliquid book + fee): ${ex.map((e) => `${short(e.tk)} ${costUsd(e.omni)} vs ${costUsd(e.hl)}`).join("; ")}`,
    );
  }
  parts.push(weekLink(d.week));
  return parts.join("\n");
}
