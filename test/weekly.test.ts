import { describe, expect, it } from "vitest";
import { isoWeek, type Digest, type DigestRow } from "../src/lib/summary.ts";
import { costExamples, costUsd, digestText, orderUsd, weekLink } from "../src/lib/weekly.ts";

const row = (tk: string, omni: number, hl: number, n: number, vol: number): DigestRow => ({ tk, name: tk, vol, value: hl - omni, detail: { omni, hl, n } });

// Shaped like the archived 2026-W48 digest (closed 29 Nov 2026), medians in bps.
const w48: Digest = {
  t: Date.UTC(2026, 10, 29, 23, 45) / 1000,
  from: Date.UTC(2026, 10, 22, 23, 45) / 1000,
  week: "2026-W48",
  platform: { now: { vol24: 1, cumVol: 1, tvl: 2e8, oi: 1, markets: 597 }, then: { vol24: 1, cumVol: 1, tvl: 1.9e8, oi: 1, markets: 590 } },
  newListings: [],
  gone: [],
  steadyGaps: [],
  oiUp: [],
  oiDown: [],
  longShift: [],
  omniCheaper: [row("BTC-PERP", 0.5812, 4.6637, 691, 8.6e8), row("ETH-PERP", 1.19, 4.91, 691, 1.4e8)],
  omniDearer: [row("WLFI-PERP", 58.43, 24.73, 691, 2.2e6)],
};

describe("weekly digest", () => {
  it("links the copied summary to the week on screen", () => {
    expect(weekLink("2026-W48")).toBe("omni-tape.vercel.app/#/week/2026-W48");
    const text = digestText(w48);
    expect(text.split("\n").at(-1)).toBe("omni-tape.vercel.app/#/week/2026-W48");
    expect(text).not.toMatch(/#\/week\n|#\/week$/);
  });
  it("names weeks across the year boundary by ISO rules", () => {
    const at = (y: number, m: number, d: number) => Date.UTC(y, m - 1, d, 12) / 1000;
    expect(isoWeek(at(2026, 12, 31))).toBe("2026-W53");
    expect(isoWeek(at(2027, 1, 3))).toBe("2026-W53"); // Sunday still belongs to 2026's last week
    expect(isoWeek(at(2027, 1, 4))).toBe("2027-W01");
    expect(digestText({ ...w48, t: at(2027, 1, 3), week: isoWeek(at(2027, 1, 3)) })).toContain("#/week/2026-W53");
  });
  it("turns raw median bps into dollars on $100K without rounding first", () => {
    expect(orderUsd(0.5812)).toBeCloseTo(5.812, 9);
    expect(orderUsd(4.6637)).toBeCloseTo(46.637, 9);
    // Rounding the bps first (0.6 / 4.7) would give $6.0 / $47; the page keeps $5.8.
    expect(costUsd(orderUsd(0.5812))).toBe("$5.8");
    expect(costUsd(orderUsd(4.6637))).toBe("$47");
    expect(costUsd(orderUsd(58.43))).toBe("$584");
    expect(costUsd(orderUsd(24.73))).toBe("$247");
  });
  it("shows the busiest market each way with its matched snapshot count", () => {
    const ex = costExamples(w48);
    expect(ex.map((e) => [e.tk, e.cheaper, e.n])).toEqual([
      ["BTC-PERP", "Omni", 691],
      ["WLFI-PERP", "Hyperliquid", 691],
    ]);
    expect(digestText(w48)).toContain("BTC $5.8 vs $47; WLFI $584 vs $247");
    expect(costExamples({ ...w48, omniDearer: [] })).toHaveLength(1);
  });
});
