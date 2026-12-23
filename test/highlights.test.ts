import { describe, expect, it } from "vitest";
import { highlights } from "../src/lib/highlights.ts";
import type { MarketRow } from "../src/lib/types.ts";

const mk = (tk: string, o: Partial<MarketRow>): MarketRow => ({ tk, base: tk, type: "perp", name: tk, mark: 1, vol: 5e6, oiL: 1e6, oiS: 1e6, fNext: 0.1, fLast: 0.1, intS: 28800, fAt: null, spread: 1, imp100k: 1, o1k: 1, o100k: 1, v: {}, ...o }) as MarketRow;
const d = (mark: number | null, oi: number | null) => ({ mark, oi, long: null });

describe("highlights", () => {
  it("ranks gainers and losers apart and leaves out thin or unknown markets", () => {
    const h = highlights([mk("A", { d24: d(0.05, 0) }), mk("B", { d24: d(0.2, 0) }), mk("C", { d24: d(-0.1, 0) }), mk("THIN", { vol: 1000, d24: d(0.9, 0) }), mk("NEW", {}), mk("U", { d24: d(null, null) })]);
    expect(h.up.map((x) => x.tk)).toEqual(["B", "A"]);
    expect(h.down.map((x) => x.tk)).toEqual(["C"]);
  });
  it("ignores open interest growing from almost nothing", () => {
    const h = highlights([mk("BIG", { d24: d(0, 0.5) }), mk("TINY", { d24: d(0, 40) }), mk("SMALL", { oiL: 1e5, oiS: 1e5, d24: d(0, 0.6) })]);
    expect(h.oi.map((x) => x.tk)).toEqual(["BIG"]);
  });
  it("ranks funding gaps by size, keeps the sign, and needs another venue", () => {
    const h = highlights([mk("P", { v: { hl: 0 } }), mk("N", { v: { hl: 0.5, bybit: 0.7 } }), mk("ALONE", { fNext: 9 })]);
    expect(h.gap.map((x) => x.tk)).toEqual(["N", "P"]);
    expect(h.gap[0].value).toBeCloseTo(-0.5);
  });
});
