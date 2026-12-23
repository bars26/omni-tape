import { describe, expect, it } from "vitest";
import { cardSvg, cleanTicker, sharePage, sharePath, shareText } from "../src/lib/card.ts";
import { pageName } from "../src/lib/visits.ts";
import type { MarketRow } from "../src/lib/types.ts";
import { dropErrors, dropsUntil, readDrop, totalAt, totalKind, totalPhrase, validTge, writeDrop, DEFAULT_TOTAL_POINTS } from "../src/lib/airdrop.ts";

const m = {
  tk: "BTC-PERP", base: "BTC", type: "perp", name: "Bitcoin", mark: 47091.55, vol: 466e6, oiL: 48e6, oiS: 39e6, fNext: 0.1095, fLast: 0.1, intS: 28800,
  spread: 1, imp100k: 0.5, o1k: 0.5, o100k: 0.5, h100k: 4.9, v: { hl: 0.08, bybit: 0.1 }, d24: { mark: 0.0536, oi: -0.02, long: 0 },
} as MarketRow;

describe("share card", () => {
  it("says the numbers and escapes what comes from outside", () => {
    expect(shareText(m)).toBe("BTC-PERP on Variational Omni: 47,091.55 (+5.36% in 24 h), $466.00M 24h volume, funding 10.95% a year vs 9.00% median elsewhere.");
    expect(shareText({ ...m, v: { hl: 0.1095 } })).toContain("funding 10.95% a year, same as the median elsewhere.");
    const bad = { ...m, name: '<script>x</script>"' };
    expect(cardSvg(bad, null, 1_798_008_387)).not.toContain("<script");
    expect(sharePage("https://x.test", { ...m, tk: 'A"><img>' }, 1)).not.toContain("<img>");
  });
  it("draws with missing values and without a price line", () => {
    const bare = { ...m, mark: null, vol: null, oiL: null, oiS: null, fNext: null, o100k: null, h100k: null, v: {}, d24: undefined };
    const svg = cardSvg(bare, null, 1_798_008_387);
    expect(svg).not.toMatch(/NaN|undefined|null/);
    expect(cardSvg({ ...m, name: "币安人生" }, null, 1)).not.toContain("币");
  });
  it("keeps odd tickers out of the functions", () => {
    expect(cleanTicker("1000PEPE-PERP")).toBe("1000PEPE-PERP");
    for (const x of ["", null, "../x", "a b", "<b>", "x".repeat(41)]) expect(cleanTicker(x)).toBeNull();
    expect(sharePath("BTC-PERP", 1798008387)).toBe("/s/BTC-PERP?t=1798008387");
  });
});

describe("visit counts", () => {
  it("never carry what the reader typed", () => {
    expect(pageName("#/var?pts=1200&vol=50000")).toBe("/var");
    expect(pageName("#/calc?m=BTC-PERP&size=9")).toBe("/calc");
    expect(pageName("#/?q=secret")).toBe("/markets");
    expect(pageName("")).toBe("/markets");
    expect(pageName("#/m/BTC-PERP")).toBe("/m/BTC-PERP");
    expect(pageName("#/week/2026-W52")).toBe("/week/2026-W52");
    expect(pageName("#/me@example.com")).toBe("/other");
  });
});

describe("TGE date", () => {
  it("counts Friday drops up to the day, and stops with 2026 unless told otherwise", () => {
    expect(dropsUntil("2026-11-13")).toBe(0);
    expect(dropsUntil("2026-12-24")).toBe(5);
    expect(dropsUntil("2026-12-25")).toBe(6);
    expect(totalAt("2026-12-31")).toBe(DEFAULT_TOTAL_POINTS);
    expect(totalAt("2027-03-31")).toBe(DEFAULT_TOTAL_POINTS);
    expect(dropsUntil("2027-01-01", true)).toBe(7);
    expect(totalAt("2027-01-29", true)).toBe(10.2e6 + 11 * 150_000);
  });
  it("rejects days that do not exist or fall outside the range", () => {
    for (const d of ["2027-02-30", "2026-11-12", "2029-01-01", "soon", "2027-1-1"]) expect(validTge(d)).toBe(false);
    expect(dropErrors({ ...readDrop(""), tge: "2027-02-30" }).tge).toBeTruthy();
  });
  it("survives a link and names the date in the result", () => {
    const st = { ...readDrop(""), tge: "2027-01-29", cont: true, total: totalAt("2027-01-29", true) };
    expect(readDrop(writeDrop(st))).toEqual(st);
    expect(readDrop("tge=2027-01-29&cont=1").total).toBe(st.total);
    expect(totalPhrase(st.total, st.tge, st.cont)).toBe("an estimated 11.85M total points at TGE on 29 Jan 2027, weekly drops continuing");
    expect(totalKind(12e6, st.tge, st.cont)).toBe("custom");
    expect(writeDrop(readDrop(""))).not.toContain("tge");
  });
});
