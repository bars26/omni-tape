import { describe, expect, it } from "vitest";
import { isPartial, missingMarkets, withoutPartial } from "../src/lib/partial.ts";

const list = (n: number, from = 0) => Array.from({ length: n }, (_, i) => ({ tk: `M${i + from}` }));

describe("partial Omni answers", () => {
  const prev = { t: 1000, markets: list(603) };
  it("flags the 21 Dec 2026 case: 587 of 603 markets", () => {
    expect(isPartial(prev, list(587), 1900)).toBe(true);
    expect(missingMarkets(prev.markets, list(587))).toHaveLength(16);
  });
  it("counts missing names, so new listings cannot hide them", () => {
    expect(isPartial(prev, list(603, 16), 1900)).toBe(true);
  });
  it("lets ordinary delistings and the first run through", () => {
    expect(isPartial(prev, list(598), 1900)).toBe(false); // 5 gone at once, as on 11 Dec
    expect(isPartial(null, list(10), 1900)).toBe(false);
  });
  it("believes the shorter list once it has lasted two hours", () => {
    expect(isPartial(prev, list(587), 1000 + 2 * 3600)).toBe(false);
  });
  it("drops only the dip from the platform rows", () => {
    const rows = [603, 603, 587, 603, 598, 598].map((markets, t) => ({ t, markets }));
    expect(withoutPartial(rows).map((r) => r.t)).toEqual([0, 1, 3, 4, 5]);
    expect(withoutPartial([{ t: 0, markets: 603 }, { t: 1, markets: 587 }])).toHaveLength(2); // newest row: not known yet
  });
});
