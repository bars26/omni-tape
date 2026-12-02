import { describe, expect, it } from "vitest";
import { swapHold, swapPaymentUsd } from "../src/lib/calc.ts";
import { payRate, payWords, RATE_MISSING, swapFundLine } from "../src/lib/swapview.ts";
import type { SwapRates } from "../src/lib/types.ts";

const text = (html: string) => html.replace(/<[^>]+>/g, "");
const NEG: SwapRates = { l: -0.000944, s: -0.000944, al: -0.34, as: -0.34 };
const POS: SwapRates = { l: 0.0001397, s: 0.00008417, al: 0.0503, as: 0.0303 };
const ZERO: SwapRates = { l: 0, s: 0, al: 0, as: 0 };

// Thu 3 Dec 2026 22:00 UTC daily close; positions opened 3 h before it.
const close = Date.UTC(2026, 11, 3, 22) / 1000;
const start = close - 3 * 3600;

describe("swap rates keep their sign; dollars stay positive", () => {
  it("negative rate: -0.0944%, long receives $9.44, short pays $9.44", () => {
    expect(payRate(NEG.l)).toBe("-0.0944%");
    expect(text(payWords(swapPaymentUsd(10_000, "long", NEG)))).toBe("receives $9.44");
    expect(text(payWords(swapPaymentUsd(10_000, "short", NEG)))).toBe("pays $9.44");
    const h = swapHold(10_000, "long", start, 24, NEG, close);
    expect(text(swapFundLine(h, "long", NEG.l, start))).toContain("long rate of -0.0944%, you receive $9.44.");
  });
  it("positive rate: long pays $1.40, short receives $0.84", () => {
    expect(payRate(POS.l)).toBe("0.0140%");
    expect(payRate(POS.s)).toBe("0.00842%");
    expect(text(payWords(swapPaymentUsd(10_000, "long", POS)))).toBe("pays $1.40");
    expect(text(payWords(swapPaymentUsd(10_000, "short", POS)))).toBe("receives $0.84");
  });
  it("zero rate: 0.00%, funding $0.00", () => {
    expect(payRate(0)).toBe("0.00%");
    expect(text(payWords(swapPaymentUsd(10_000, "short", ZERO)))).toBe("pays $0.00");
    const h = swapHold(10_000, "short", start, 24, ZERO, close);
    expect(h).toMatchObject({ status: "in-hold", known: 0 });
    expect(text(swapFundLine(h, "short", 0, start))).toContain("short rate of 0.00%, you pay $0.00.");
  });
});

describe("a missing rate is unknown, never $0", () => {
  const longMissing: SwapRates = { l: null, s: 0.00008417, al: null, as: 0.0303 };
  const shortMissing: SwapRates = { l: 0.0001397, s: null, al: 0.0503, as: null };

  it("open at the payment, long rate missing: unknown for long, known for short", () => {
    const h = swapHold(10_000, "long", start, 24, longMissing, close);
    expect(h).toMatchObject({ status: "no-rate", known: null });
    const line = text(swapFundLine(h, "long", null, start));
    expect(line).toContain("rate not published for this side");
    expect(line).toContain("Funding and the total are unknown; the open and close costs above still apply.");
    expect(line).not.toMatch(/\$0\.00|you receive|you pay/);
    expect(text(payWords(swapPaymentUsd(10_000, "long", longMissing)))).toBe(RATE_MISSING);

    const s = swapHold(10_000, "short", start, 24, longMissing, close);
    expect(s.status).toBe("in-hold");
    expect(text(swapFundLine(s, "short", longMissing.s, start))).toContain("you receive $0.84.");
  });
  it("and the reverse: short rate missing", () => {
    const h = swapHold(10_000, "short", start, 24, shortMissing, close);
    expect(h).toMatchObject({ status: "no-rate", known: null });
    expect(text(swapFundLine(h, "short", null, start))).toContain("Omni lists no short rate for it");
    const l = swapHold(10_000, "long", start, 24, shortMissing, close);
    expect(text(swapFundLine(l, "long", shortMissing.l, start))).toContain("you pay $1.40.");
  });
  it("closing before the known payment costs $0.00 even when this side's rate is missing", () => {
    const h = swapHold(10_000, "long", start, 2, longMissing, close);
    expect(h).toMatchObject({ status: "after-hold", known: 0 });
    expect(text(swapFundLine(h, "long", null, start))).toContain("after you close, so funding is $0.00.");
  });
});
