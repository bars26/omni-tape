// Seven days of mark price as a tiny line for the markets table. The collector writes
// all of them into one small file (sparks.json), so the browser need not open 600 CSVs.

import type { HistRow } from "./history.ts";

export const SPARK_BUCKET_S = 4 * 3600;
export const SPARK_BUCKETS = 42; // 7 days
const MIN_POINTS = 6; // a day of prices, before which a line says nothing

export interface Spark {
  c: number; // price change from the first point to the last
  d: number; // days between them (under 7 for a new market)
  y: (number | null)[]; // one level per 4 hours, 0 = lowest of the window, 99 = highest; null = no price
}
export interface Sparks {
  t: number;
  m: Record<string, Spark>;
}

/** The last price in each of the 42 four-hour buckets ending now, scaled to 0-99. */
export function sparkOf(rows: HistRow[], now: number): Spark | null {
  const px: (number | null)[] = Array(SPARK_BUCKETS).fill(null);
  let first: { t: number; v: number } | null = null;
  let last: { t: number; v: number } | null = null;
  for (const r of rows) {
    if (r.t === null || r.t > now || typeof r.mark !== "number" || !(r.mark > 0)) continue;
    const i = SPARK_BUCKETS - 1 - Math.floor((now - r.t) / SPARK_BUCKET_S);
    if (i < 0) continue;
    px[i] = r.mark;
    first ??= { t: r.t, v: r.mark };
    last = { t: r.t, v: r.mark };
  }
  const have = px.filter((v): v is number => v !== null);
  if (!first || !last || have.length < MIN_POINTS) return null;
  const lo = Math.min(...have);
  const hi = Math.max(...have);
  return {
    c: Number((last.v / first.v - 1).toPrecision(4)),
    d: Number(((last.t - first.t) / 86400).toFixed(1)),
    y: px.map((v) => (v === null ? null : hi === lo ? 50 : Math.round(((v - lo) / (hi - lo)) * 99))),
  };
}

/** SVG path of a spark in a w × h box; the line breaks where there was no price. */
export function sparkPath(y: (number | null)[], w: number, h: number): string {
  let pen = false;
  let d = "";
  y.forEach((v, i) => {
    if (v === null) return void (pen = false);
    const lone = !pen && (y[i + 1] ?? null) === null;
    d += `${pen ? "L" : "M"}${((i / (y.length - 1)) * (w - 2) + 1).toFixed(1)},${(h - 2 - (v / 99) * (h - 4)).toFixed(1)}${lone ? "h0" : ""}`;
    pen = true;
  });
  return d;
}
