import { describe, expect, it } from "vitest";
import { laterCloses, omniCostQuote } from "../src/lib/calc.ts";
import {
  compare,
  costPart,
  intervalFromAnnual,
  livePairs,
  NOT_PAIRED,
  pairByKey,
  pairOf,
  payText,
  perpLeg,
  perpPayments,
  swapLeg,
  swapSession,
} from "../src/lib/compare.ts";
import { nyParts, nyToUnix } from "../src/lib/nytime.ts";
import { parseOmniStats } from "../src/lib/omni.ts";
import type { SwapRates } from "../src/lib/types.ts";

// Fixed times, never "now": Thu 3 Dec 2026 17:05 ET is 22:05 UTC (EST).
const THU_CLOSE = Date.UTC(2026, 11, 3, 22, 5) / 1000;
const START = THU_CLOSE - 2 * 3600; // Thu 15:05 ET, the swap is open
const SNAP = START; // the quotes were fetched at the start

// The spec fixture: $10,000, $0.20 to open, $0.20 to close, one swap payment in the hold.
const BPS_020 = 0.2; // 0.2 bps of $10,000 = $0.20
const RATES: SwapRates = { l: 0.000165, s: 0.00006, al: 0.000165 * 360, as: 0.00006 * 360 };

const swapRow = (over: object = {}) => ({
  tk: "XAU-SWAP",
  base: "XAU",
  type: "swap" as const,
  o1k: BPS_020,
  o100k: BPS_020,
  fNext: RATES.al,
  intS: 86400,
  fAt: THU_CLOSE,
  sw: { next: RATES, last: null },
  qAt: SNAP,
  ...over,
});
const perpRow = (over: object = {}) => ({
  tk: "XAU-PERP",
  base: "XAU",
  type: "perp" as const,
  o1k: 1,
  o100k: 1,
  fNext: 0.05475,
  fI: 0.00005,
  intS: 28800,
  fAt: Date.UTC(2026, 11, 4, 0, 0) / 1000,
  sw: undefined,
  qAt: SNAP,
  ...over,
});

describe("compare: the spec fixture", () => {
  it("long: $0.20 + $0.20 + $1.65 funding = $2.05", () => {
    const l = swapLeg(swapRow(), 10_000, "long", START, 24, SNAP);
    expect(l.open.usd).toBeCloseTo(0.2, 9);
    expect(l.close.usd).toBeCloseTo(0.2, 9);
    expect(l.fund.kind === "swap" && l.fund.hold.known).toBeCloseTo(1.65, 9);
    expect(l.total).toBeCloseTo(2.05, 9);
    expect(l.complete).toBe(true);
    expect(payText(1.65)).toBe("You pay $1.65");
  });
  it("short: receives $0.60, net -$0.20 (the short rate is used, never derived from the long one)", () => {
    const s = swapLeg(swapRow(), 10_000, "short", START, 24, SNAP);
    expect(s.fund.kind === "swap" && s.fund.hold.known).toBeCloseTo(-0.6, 9);
    expect(s.total).toBeCloseTo(-0.2, 9);
    expect(payText(-0.6)).toBe("You receive $0.60");
  });
});

describe("compare: payments at the edges of the hold", () => {
  it("closing one minute before the payment counts no funding", () => {
    const hours = (THU_CLOSE - 60 - START) / 3600;
    const l = swapLeg(swapRow(), 10_000, "long", START, hours, SNAP);
    expect(l.fund.kind === "swap" && l.fund.hold.status).toBe("after-hold");
    expect(l.total).toBeCloseTo(0.4, 9);
    expect(l.complete).toBe(true);
  });
  it("closing one minute after counts it once", () => {
    const hours = (THU_CLOSE + 60 - START) / 3600;
    const l = swapLeg(swapRow(), 10_000, "long", START, hours, SNAP);
    expect(l.fund.kind === "swap" && l.fund.hold.known).toBeCloseTo(1.65, 9);
  });
  it("a payment that covers the weekend is used as published, not multiplied again", () => {
    const fri = THU_CLOSE + 86400;
    const tripled: SwapRates = { l: 0.000495, s: 0.00018, al: null, as: null };
    const l = swapLeg(swapRow({ fAt: fri, sw: { next: tripled, last: null }, qAt: fri - 3600 }), 10_000, "long", fri - 3600, 72, fri - 3600);
    expect(l.fund.kind === "swap" && l.fund.hold.known).toBeCloseTo(4.95, 9);
    expect(l.fund.kind === "swap" && l.fund.hold.later).toBe(0); // Mon close falls after the 72 h
    expect(l.complete).toBe(true);
  });
  it("a later payment whose rate is not published leaves the total partial and the difference blank", () => {
    const s = swapLeg(swapRow(), 10_000, "long", START, 48, SNAP);
    expect(s.fund.kind === "swap" && s.fund.hold.later).toBe(1);
    expect(s.complete).toBe(false);
    const p = perpLeg(perpRow(), 10_000, "long", START, 48, SNAP, 0.05475);
    expect(compare(p, s).diffNow).toBeNull();
  });
  it("an unpublished next rate is unknown, not zero", () => {
    const s = swapLeg(swapRow({ sw: { next: null, last: RATES }, fAt: null }), 10_000, "long", START, 24, SNAP);
    expect(s.total).toBeNull();
    expect(s.complete).toBe(false);
  });
  it("a missing quote leaves the cost unknown and the difference blank", () => {
    const s = swapLeg(swapRow({ o1k: null, o100k: null }), 10_000, "long", START, 24, SNAP);
    expect(s.open.usd).toBeNull();
    expect(s.total).toBeNull();
    expect(compare(perpLeg(perpRow(), 10_000, "long", START, 24, SNAP, null), s).diffNow).toBeNull();
  });
  it("a stale quote is not priced", () => {
    const s = costPart(10_000, { o1k: 1, o100k: 2, qAt: SNAP - 3600 }, SNAP);
    expect(s.stale).toBe(true);
    expect(s.usd).toBeNull();
  });
  it("a known zero rate stays a priced $0", () => {
    const zero: SwapRates = { l: 0, s: 0, al: 0, as: 0 };
    const s = swapLeg(swapRow({ sw: { next: zero, last: null } }), 10_000, "long", START, 24, SNAP);
    expect(s.fund.kind === "swap" && s.fund.hold.known).toBe(0);
    expect(s.complete).toBe(true);
  });
});

describe("compare: sessions in New York time", () => {
  it("flags weekends and the daily break, with DST", () => {
    expect(swapSession("XAU", START)).toBe("open");
    expect(swapSession("XAU", Date.UTC(2026, 11, 5, 15, 0) / 1000)).toBe("closed-weekend"); // Sat
    expect(swapSession("XAU", Date.UTC(2026, 11, 3, 22, 30) / 1000)).toBe("closed-hours"); // 17:30 EST
    expect(swapSession("XAU", Date.UTC(2026, 6, 15, 21, 30) / 1000)).toBe("closed-hours"); // 17:30 EDT
    expect(swapSession("XAU", Date.UTC(2026, 6, 15, 22, 30) / 1000)).toBe("open"); // 18:30 EDT
    expect(swapSession("COCOA", Date.UTC(2026, 11, 3, 20, 0) / 1000)).toBe("closed-hours"); // 15:00 ET
    expect(swapSession("UKOIL", Date.UTC(2026, 11, 4, 0, 0) / 1000)).toBe("closed-hours"); // 19:00 ET
    expect(swapSession("NOPE", START)).toBe("unknown");
  });
  it("the swap leg reports the session at entry and exit", () => {
    const s = swapLeg(swapRow(), 10_000, "long", START, 24 * 2 + 2, SNAP); // exits Sat 17:05 ET
    expect(s.sessionOpen).toBe("open");
    expect(s.sessionClose).toBe("closed-weekend");
  });
  it("New York conversions follow DST", () => {
    expect(nyToUnix(2026, 12, 3, 17, 5)).toBe(THU_CLOSE);
    expect(nyToUnix(2026, 7, 15, 17, 0)).toBe(Date.UTC(2026, 6, 15, 21, 0) / 1000);
    expect(nyParts(THU_CLOSE)).toMatchObject({ wd: 4, h: 17, min: 5 });
  });
  it("counts later closes at the New York close across the DST change", () => {
    const friEdt = Date.UTC(2026, 9, 30, 21, 5) / 1000; // Fri 30 Oct 17:05 EDT
    expect(laterCloses(friEdt, Date.UTC(2026, 10, 2, 21, 30) / 1000)).toBe(0); // Mon 16:30 EST, before the close
    expect(laterCloses(friEdt, Date.UTC(2026, 10, 2, 22, 5) / 1000)).toBe(1); // Mon 17:05 EST
  });
});

describe("compare: perp funding, one payment per interval", () => {
  it("interval rate = annual × interval / 365 days (docs example)", () => {
    expect(intervalFromAnnual(0.09029, 28800)).toBeCloseTo(0.00008246, 8);
    expect(intervalFromAnnual(0.05475, 28800)).toBeCloseTo(0.00005, 12);
  });
  it("counts the payments inside the hold", () => {
    const next = Date.UTC(2026, 11, 4, 0, 0) / 1000;
    expect(perpPayments(START, 24, next, 14400)).toHaveLength(6);
    expect(perpPayments(START, 24, next, 28800)).toHaveLength(3);
    expect(perpPayments(next - 1, 0, next, 28800)).toHaveLength(0);
    // a snapshot whose next payment has already passed rolls forward
    expect(perpPayments(next + 10, 8, next, 28800)).toEqual([next + 28800]);
  });
  it("prices them at the current and at the 24 h average rate, sign by side", () => {
    const p = perpLeg(perpRow(), 10_000, "long", START, 24, SNAP, 0.1095);
    expect(p.fund.kind === "perp" && p.fund.now).toBeCloseTo(1.5, 9); // 3 × $10,000 × 0.00005
    expect(p.fund.kind === "perp" && p.fund.avg).toBeCloseTo(3, 9); // the average is twice the rate
    const s = perpLeg(perpRow(), 10_000, "short", START, 24, SNAP, null);
    expect(s.fund.kind === "perp" && s.fund.now).toBeCloseTo(-1.5, 9);
    expect(s.totalAvg).toBeNull();
  });
  it("differences only when both totals are complete", () => {
    const p = perpLeg(perpRow({ fI: 0 }), 10_000, "long", START, 24, SNAP, 0);
    const s = swapLeg(swapRow(), 10_000, "long", START, 24, SNAP);
    const c = compare(p, s);
    expect(c.diffNow).toBeCloseTo(2 - 2.05, 9); // perp $1 + $1, no funding
  });
});

describe("compare: quoted sizes", () => {
  it("uses quotes exactly, interpolates between them, and never extrapolates", () => {
    expect(omniCostQuote(1_000, 1, 2, 5)).toMatchObject({ bps: 1, basis: "quoted" });
    expect(omniCostQuote(25_000, 1, 2, 5).basis).toBe("between");
    expect(omniCostQuote(550_000, 1, 2, 5)).toMatchObject({ bps: 3.5, basis: "between", lo: 100_000, hi: 1_000_000 });
    expect(omniCostQuote(1_000_000, 1, 2, 5)).toMatchObject({ bps: 5, basis: "quoted" });
    expect(omniCostQuote(2_000_000, 1, 2, 5)).toMatchObject({ bps: null, basis: "above" });
    expect(omniCostQuote(200_000, 1, 2, null)).toMatchObject({ bps: null, basis: "above" });
    expect(omniCostQuote(500, 1, 2)).toMatchObject({ bps: 1, basis: "below" });
  });
});

describe("compare: pairs come from the docs, not from tickers", () => {
  it("gold is XAU-PERP with XAU-SWAP; PAXG and XAUT are never paired", () => {
    expect(pairByKey("xau")).toMatchObject({ perp: "XAU-PERP", swap: "XAU-SWAP", match: "same" });
    expect(pairOf("PAXG-PERP")).toBeUndefined();
    expect(pairOf("XAUT-PERP")).toBeUndefined();
    expect(NOT_PAIRED.map((x) => x.tk)).toEqual(["PAXG-PERP", "XAUT-PERP", "DIA-PERP"]);
    expect(pairOf("DIA-PERP")).toBeUndefined();
    expect(pairOf("QQQ-PERP")?.match).toBe("related");
  });
  it("offers only pairs with both markets listed", () => {
    expect(livePairs([{ tk: "XAU-PERP" }, { tk: "XAU-SWAP" }, { tk: "XPT-PERP" }]).map((p) => p.key)).toEqual(["XAU"]);
  });
});

describe("parsing the new quote fields", () => {
  it("reads $1M quotes, the quote time and the perp interval rate", () => {
    const { markets } = parseOmniStats({
      listings: [
        {
          ticker: "XAU-PERP",
          contract_type: "perpetual",
          funding: { next: { annualized_rate: "0.05475", interval_rate: "0.00005" }, interval_seconds: 28800, next_timestamp: 1 },
          quotes: {
            updated_at: "2026-12-03T21:26:44.299990359Z",
            base: { bid: "100", ask: "100" },
            size_1k: { bid: "100", ask: "100" },
            size_100k: { bid: "99.99", ask: "100.01" },
            size_1m: { bid: "99.9", ask: "100.1" },
          },
        },
      ],
    });
    const m = markets[0];
    expect(m.fI).toBe(0.00005);
    expect(m.qAt).toBe(Date.UTC(2026, 11, 3, 21, 26, 44) / 1000);
    expect(m.o1m).toBeCloseTo(10, 6);
  });
});

import { costCheck } from "../src/lib/compare.ts";

describe("weekly TradFi cost check", () => {
  const gold = pairByKey("XAU")!;
  const sw = (t: number, over: object = {}) => ({ t, o1k: 0.2, o100k: 0.2, fil: 0.000165, fis: 0.00006, fat: THU_CLOSE, ...over });
  const pp = (t: number, over: object = {}) => ({ t, o1k: 1, o100k: 1, fo: 0.0365, ...over });
  const SAT = Date.UTC(2026, 11, 5, 15, 0) / 1000;
  const EARLY = START - 3600; // Thu 14:05 ET
  const LATE = THU_CLOSE + 3600; // Thu 18:05 ET: the payment has passed and the next is not recorded
  const MISSING = START - 1800;
  const swapRows = [sw(EARLY), sw(MISSING), sw(START), sw(LATE), sw(SAT, { fat: THU_CLOSE + 4 * 86400 })];
  const perpRows = [pp(EARLY), pp(START), pp(LATE), pp(SAT)]; // no perp row at MISSING
  const c = costCheck(gold, perpRows, swapRows, EARLY - 1, SAT + 1);

  it("matches the two contracts at the same moment and skips weekends, gaps and passed payments", () => {
    expect(c.n).toBe(2); // EARLY and START
    expect(c.first).toBe(EARLY);
    expect(c.last).toBe(START);
    expect(c.since).toBe(EARLY);
  });
  it("prices each observation with what was known then", () => {
    const ten = c.sizes[0];
    expect(ten.swap).toBeCloseTo(2.05, 9); // $0.20 + $0.20 + $1.65, the spec fixture
    expect(ten.perp).toBeCloseTo(3, 9); // $1 + $1 + $10,000 × 3.65% / 365
    expect(ten.diff).toBeCloseTo(0.95, 9);
    expect(c.sizes.map((x) => x.size)).toEqual([10_000, 25_000, 50_000]);
    expect(c.sizes[1].swap).toBeCloseTo(0.5 + 0.5 + 4.125, 9);
  });
  it("has nothing to say without matched data", () => {
    const empty = costCheck(gold, [], swapRows, 0, SAT);
    expect(empty.n).toBe(0);
    expect(empty.sizes[0].perp).toBeNull();
  });
});
