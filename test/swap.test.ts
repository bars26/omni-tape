import { describe, expect, it } from "vitest";
import { parseOmniStats } from "../src/lib/omni.ts";
import { laterCloses, swapHold, swapPaymentUsd } from "../src/lib/calc.ts";
import { appendAndCompact, MARKET_COLS, marketToCsvRow, parseCsv } from "../src/lib/history.ts";
import type { SwapRates } from "../src/lib/types.ts";

// Shape from GET /metadata/v2/stats (2026-12-02), trimmed.
const raw = {
  total_volume_24h: "1",
  listings: [
    {
      ticker: "US100-SWAP",
      contract_type: "swap",
      name: "Swap on Nasdaq 100",
      mark_price: "21000",
      funding: {
        last: { annualized_long_rate: "0.04980", annualized_short_rate: "0.02980", interval_long_rate: "0.0001383", interval_short_rate: "0.00008278" },
        next: { annualized_long_rate: "0.05030", annualized_short_rate: "0.03030", interval_long_rate: "0.0001397", interval_short_rate: "0.00008417" },
        interval_seconds: 86400,
        next_timestamp: 1796248800,
      },
    },
    { ticker: "GAP-SWAP", contract_type: "swap", name: "No next", funding: { last: { annualized_long_rate: "-0.1", annualized_short_rate: "-0.1", interval_long_rate: "-0.0002778", interval_short_rate: "-0.0002778" }, next: null, interval_seconds: 86400, next_timestamp: null } },
    { ticker: "BTC-PERP", contract_type: "perpetual", name: "Bitcoin", funding: { last: { annualized_rate: "0.1095", interval_rate: "0.0001" }, next: { annualized_rate: "0.1095", interval_rate: "0.0001" }, interval_seconds: 28800, next_timestamp: 1796227200 } },
  ],
};

const NEXT: SwapRates = { l: 0.0001397, s: 0.00008417, al: 0.0503, as: 0.0303 };

describe("swap funding: parsing", () => {
  const { markets } = parseOmniStats(raw);
  const us100 = markets.find((m) => m.tk === "US100-SWAP")!;
  it("reads long and short rates by contract_type, and the next payment time", () => {
    expect(us100.type).toBe("swap");
    expect(us100.sw?.next).toEqual(NEXT);
    expect(us100.sw?.last).toEqual({ l: 0.0001383, s: 0.00008278, al: 0.0498, as: 0.0298 });
    expect(us100.fAt).toBe(1796248800);
    expect(us100.fNext).toBe(0.0503); // the long rate drives sorting and the history's fo column
  });
  it("keeps perps on annualized_rate, without swap fields", () => {
    const btc = markets.find((m) => m.tk === "BTC-PERP")!;
    expect(btc).toMatchObject({ type: "perp", fNext: 0.1095, intS: 28800, fAt: 1796227200 });
    expect(btc.sw).toBeUndefined();
  });
  it("leaves an unpublished next payment unknown, not zero", () => {
    const g = markets.find((m) => m.tk === "GAP-SWAP")!;
    expect(g.sw?.next).toBeNull();
    expect(g.fNext).toBeNull();
    expect(g.fAt).toBeNull();
    expect(g.sw?.last?.l).toBeCloseTo(-0.0002778);
  });
});

describe("swap funding: dollars per payment", () => {
  it("long pays about $1.40 and short receives about $0.84 on $10,000", () => {
    expect(swapPaymentUsd(10_000, "long", NEXT)).toBeCloseTo(1.397, 6);
    expect(swapPaymentUsd(10_000, "short", NEXT)).toBeCloseTo(-0.8417, 6);
  });
  it("flips with negative rates: longs receive, shorts pay", () => {
    const neg: SwapRates = { l: -0.000959, s: -0.000959, al: null, as: null };
    expect(swapPaymentUsd(10_000, "long", neg)).toBeCloseTo(-9.59, 6);
    expect(swapPaymentUsd(10_000, "short", neg)).toBeCloseTo(9.59, 6);
  });
  it("treats a zero rate as nothing paid and a missing one as unknown", () => {
    const zero: SwapRates = { l: 0, s: 0, al: 0, as: 0 };
    expect(swapPaymentUsd(10_000, "long", zero)).toBe(0);
    expect(Object.is(swapPaymentUsd(10_000, "short", zero), -0)).toBe(false);
    expect(swapPaymentUsd(10_000, "long", { l: null, s: 1, al: null, as: null })).toBeNull();
    expect(swapPaymentUsd(10_000, "long", null)).toBeNull();
  });
});

describe("swap funding: what a hold includes", () => {
  // Thu 3 Dec 2026 22:00 UTC = 17:00 New York close.
  const thuClose = Date.UTC(2026, 11, 3, 22) / 1000;
  const start = thuClose - 3 * 3600;
  it("prices only the published payment and counts the unpublished ones after it", () => {
    const h = swapHold(10_000, "long", start, 72, NEXT, thuClose); // ends Sun 19:00 UTC
    expect(h.status).toBe("in-hold");
    expect(h.known).toBeCloseTo(1.397, 6);
    expect(h.later).toBe(1); // Friday's close; the weekend has none (Friday's rate covers it)
  });
  it("a hold that ends before the payment pays nothing", () => {
    expect(swapHold(10_000, "short", start, 2, NEXT, thuClose)).toEqual({ status: "after-hold", nextAt: thuClose, known: 0, later: 0 });
  });
  it("no published rate, or a payment time already past, is unknown", () => {
    expect(swapHold(10_000, "long", start, 72, null, null).known).toBeNull();
    expect(swapHold(10_000, "long", thuClose + 60, 72, NEXT, thuClose).status).toBe("unpublished");
  });
  it("counts trading-day closes and skips weekends", () => {
    const friClose = thuClose + 86400;
    expect(laterCloses(friClose, friClose + 2 * 86400)).toBe(0); // Sat, Sun
    expect(laterCloses(friClose, friClose + 3 * 86400)).toBe(1); // Mon
    expect(laterCloses(thuClose, thuClose + 7 * 86400)).toBe(5);
  });
});

describe("swap funding: history", () => {
  const { markets } = parseOmniStats(raw);
  const us100 = markets.find((m) => m.tk === "US100-SWAP")!;
  it("records short and per-payment rates and the exact payment time", () => {
    const csv = appendAndCompact("", MARKET_COLS, marketToCsvRow(1796200000, us100), 1796200000);
    const [row] = parseCsv(csv);
    expect(row).toMatchObject({ fo: 0.0503, fs: 0.0303, fil: 0.0001397, fis: 0.00008417, fat: 1796248800 });
  });
  it("reads old files without the new columns and leaves them empty, not zero", () => {
    const oldHead = ["t", "mark", "vol", "oiL", "oiS", "fo", "hl", "dydx", "binance", "bybit", "lighter", "spread", "imp100k", "o1k", "o100k", "h1k", "h100k"].join(",");
    const old = `${oldHead}\n1796100000,21000,1,,,,,,,,,1,2,3,4,,\n`;
    const csv = appendAndCompact(old, MARKET_COLS, marketToCsvRow(1796200000, us100), 1796200000);
    const rows = parseCsv(csv);
    expect(csv.split("\n")[0]).toBe(MARKET_COLS.join(","));
    expect(rows[0]).toMatchObject({ t: 1796100000, mark: 21000, o1k: 3, fs: null, fil: null, fat: null });
    expect(rows[1].fat).toBe(1796248800);
    expect(parseCsv(old)[0].fs).toBeUndefined(); // the site reads an unmigrated file too
  });
});
