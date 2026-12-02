import { describe, expect, it } from "vitest";
import { isoWeek, type Digest, type DigestRow } from "../src/lib/summary.ts";
import twitter from "twitter-text";
import { costExamples, costUsd, digestText, orderUsd, weekLink, X_MAX, xLength } from "../src/lib/weekly.ts";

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
    expect(digestText(w48)).toContain("BTC $5.8 vs $47, WLFI $584 vs $247");
    expect(costExamples({ ...w48, omniDearer: [] })).toHaveLength(1);
  });
});

// The real W48 archive lines (as copied from the live site on 2 Dec 2026).
const listing = (tk: string) => ({ tk, name: tk, first: w48.t - 86400 });
const gap = (tk: string, share: number): DigestRow => ({ tk, name: tk, vol: 1e6, value: share, detail: { above: 96, below: 1, n: 97, avg: 0.1 } });
const w48Full: Digest = {
  ...w48,
  platform: { now: { vol24: 1, cumVol: 1, tvl: 188.7e6, oi: 1, markets: 597 }, then: { vol24: 1, cumVol: 1, tvl: 186.46e6, oi: 1, markets: 590 } },
  newListings: ["PATH-PERP", "TEM-PERP", "POPMART-PERP"].map(listing),
  steadyGaps: [gap("OPENAI-PERP", 0.99), gap("QNT-PERP", 0.98), gap("DOGE-PERP", 0.98)],
  oiUp: [{ tk: "SKHY-PERP", name: "SKHY", vol: 1e6, value: 2.77, detail: { oiNow: 2e6, mark: 0 } }],
};
// Long names everywhere, to push past 280.
const longNames: Digest = {
  ...w48Full,
  week: "2027-W01",
  newListings: ["1000000MOG-PERP", "BROCCOLI714-PERP", "FARTCOIN-PERP", "USELESSCOIN-PERP", "PUDGYPENGUINS-PERP", "ANTHROPIC-PERP", "OPENAI-PERP"].map(listing),
  steadyGaps: [gap("1000000MOG-PERP", 0.99), gap("BROCCOLI714-PERP", 0.98), gap("PUDGYPENGUINS-PERP", 0.97)],
  oiUp: [{ tk: "USELESSCOIN-PERP", name: "x", vol: 1e6, value: 12.34, detail: { oiNow: 2e6, mark: 0 } }],
  omniCheaper: [row("1000000MOG-PERP", 1234.5, 2345.6, 655, 9e6)],
  omniDearer: [row("PUDGYPENGUINS-PERP", 1907.1, 557.5, 640, 8e6)],
};

describe("X length", () => {
  it("matches twitter-text's weighted count", () => {
    const samples = [
      digestText(w48Full),
      digestText(longNames),
      "Steadiest funding gaps: OPENAI ↑99%, QNT ↓98% — 漢字 😀\nomni-tape.vercel.app/#/week/2026-W48",
      "TVL $188.70M (+1.2%) · $5.8 vs $47\nhttps://omni-tape.vercel.app/#/week/2026-W53",
    ];
    for (const t of samples) expect(xLength(t)).toBe(twitter.parseTweet(t).weightedLength);
  });
  it("keeps the W48 summary within 280 and ends on that week's link", () => {
    const t = digestText(w48Full);
    expect(twitter.parseTweet(t).weightedLength).toBeLessThanOrEqual(X_MAX);
    expect(twitter.parseTweet(t).valid).toBe(true);
    expect(t.endsWith("#/week/2026-W48")).toBe(true);
    expect(t).toContain("Omni, week 2026-W48");
    expect(t).toContain("BTC $5.8 vs $47, WLFI $584 vs $247");
  });
  it("drops low-priority lines first when long names push it over", () => {
    const t = digestText(longNames);
    expect(twitter.parseTweet(t).weightedLength).toBeLessThanOrEqual(X_MAX);
    expect(t.split("\n").at(-1)).toBe("omni-tape.vercel.app/#/week/2027-W01");
    expect(t).not.toContain("New:"); // the first to go
    expect(t).toContain("$100K order"); // the last to go
    expect(t.startsWith("Omni, week 2027-W01")).toBe(true);
  });
});
