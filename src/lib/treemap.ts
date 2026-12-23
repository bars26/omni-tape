// The heatmap's geometry and colour: a squarified treemap (Bruls, Huizing, van Wijk)
// whose boxes have areas in proportion to their values, and a red-grey-green scale.

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** One rectangle per value, in the given order; values should be sorted large to small. */
export function squarify(values: number[], box: Rect): Rect[] {
  const total = values.reduce((a, v) => a + v, 0);
  const out: Rect[] = [];
  if (!(total > 0) || box.w <= 0 || box.h <= 0) return values.map(() => ({ x: box.x, y: box.y, w: 0, h: 0 }));
  const areas = values.map((v) => (v / total) * box.w * box.h);
  let { x, y, w, h } = box;
  let i = 0;
  while (i < areas.length) {
    const side = Math.min(w, h);
    // Worst aspect ratio of a row with sum `s`, laid along the shorter side.
    const worst = (s: number, max: number, min: number) => Math.max((side * side * max) / (s * s), (s * s) / (side * side * min));
    let n = 1;
    let sum = areas[i];
    while (i + n < areas.length) {
      const next = sum + areas[i + n];
      if (areas[i + n] > 0 && worst(next, areas[i], areas[i + n]) > worst(sum, areas[i], areas[i + n - 1])) break;
      sum = next;
      n++;
    }
    const thick = side > 0 ? sum / side : 0;
    let at = 0;
    for (let k = i; k < i + n; k++) {
      const len = thick > 0 ? areas[k] / thick : 0;
      out.push(w >= h ? { x, y: y + at, w: thick, h: len } : { x: x + at, y, w: len, h: thick });
      at += len;
    }
    if (w >= h) {
      x += thick;
      w = Math.max(0, w - thick);
    } else {
      y += thick;
      h = Math.max(0, h - thick);
    }
    i += n;
  }
  return out;
}

/** A 24 h move of this size, or more, gets the full colour. */
export const HEAT_FULL = 0.06;
const FLAT = [0x4a, 0x4d, 0x57];
const UP = [0x0a, 0x7f, 0x50];
const DOWN = [0xc2, 0x35, 0x2a];

/** Grey at no change, full green or red at ±6%. White text is readable on every step. */
export function heatColor(chg: number | null | undefined): string {
  if (chg === null || chg === undefined || !Number.isFinite(chg)) return "#5c5f69";
  const k = Math.min(1, Math.abs(chg) / HEAT_FULL);
  const to = chg >= 0 ? UP : DOWN;
  return `#${FLAT.map((v, i) => Math.round(v + (to[i] - v) * k).toString(16).padStart(2, "0")).join("")}`;
}
