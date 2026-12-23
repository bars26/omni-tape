import { describe, expect, it } from "vitest";
import { heatColor, squarify } from "../src/lib/treemap.ts";
import { sparkOf, sparkPath, SPARK_BUCKETS } from "../src/lib/spark.ts";
import type { HistRow } from "../src/lib/history.ts";

describe("treemap", () => {
  const box = { x: 10, y: 20, w: 1148, h: 560 };
  const vals = [150, 100, 86, 59, 53, 39, 35, 34, 32, 31, 26, 25, 9, 4, 1, 0.5];
  it("gives every box its share of the area, inside the frame, with no overlap", () => {
    const rs = squarify(vals, box);
    const total = vals.reduce((a, b) => a + b, 0);
    rs.forEach((r, i) => {
      expect(r.w * r.h).toBeCloseTo((vals[i] / total) * box.w * box.h, 4);
      expect(r.x).toBeGreaterThanOrEqual(box.x - 1e-6);
      expect(r.y).toBeGreaterThanOrEqual(box.y - 1e-6);
      expect(r.x + r.w).toBeLessThanOrEqual(box.x + box.w + 1e-6);
      expect(r.y + r.h).toBeLessThanOrEqual(box.y + box.h + 1e-6);
      for (const o of rs.slice(i + 1)) {
        const ox = Math.min(r.x + r.w, o.x + o.w) - Math.max(r.x, o.x);
        const oy = Math.min(r.y + r.h, o.y + o.h) - Math.max(r.y, o.y);
        expect(ox > 1e-6 && oy > 1e-6).toBe(false);
      }
    });
    expect(Math.max(...rs.map((r) => Math.max(r.w / r.h, r.h / r.w)))).toBeLessThan(4);
  });
  it("survives one value, none, and zeros", () => {
    expect(squarify([5], box)).toEqual([box]);
    expect(squarify([], box)).toEqual([]);
    expect(squarify([0, 0], box).every((r) => r.w === 0)).toBe(true);
  });
  it("is grey at zero, saturates at 6%, and marks unknown apart", () => {
    expect(heatColor(0)).toBe("#4a4d57");
    expect(heatColor(0.06)).toBe(heatColor(0.5));
    expect(heatColor(-0.06)).toBe("#c2352a");
    expect(heatColor(null)).not.toBe(heatColor(0));
  });
});

describe("7-day price line", () => {
  const now = 1_798_000_000;
  const rows = (days: number, f: (i: number) => number | null): HistRow[] => Array.from({ length: days * 24 }, (_, i) => ({ t: now - (days * 24 - 1 - i) * 3600, mark: f(i) }));
  it("covers the week, scales to 0-99 and reports the change", () => {
    const s = sparkOf(rows(10, (i) => 100 + i), now)!;
    expect(s.y).toHaveLength(SPARK_BUCKETS);
    expect(s.y[0]).toBe(0);
    expect(s.y[SPARK_BUCKETS - 1]).toBe(99);
    expect(s.d).toBeGreaterThan(6.9);
    expect(s.c).toBeCloseTo(339 / 172 - 1, 2);
  });
  it("leaves gaps empty and does not invent a line for a day-old market", () => {
    const gap = sparkOf(rows(7, (i) => (i > 60 && i < 100 ? null : 5)), now)!;
    expect(gap.y.some((v) => v === null)).toBe(true);
    expect(sparkPath(gap.y, 96, 26).match(/M/g)).toHaveLength(2);
    expect(sparkOf(rows(1, () => 5).slice(-12), now)).toBeNull();
    expect(sparkOf([], now)).toBeNull();
  });
});
