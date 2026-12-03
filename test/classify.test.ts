import { describe, expect, it } from "vitest";
import { classify, updateClasses, type ClassInput } from "../src/lib/classify.ts";

const mk = (tk: string, name: string, venues = 0, type: "perp" | "swap" = "perp"): ClassInput => ({ tk, base: tk.replace(/-(PERP|SWAP)$/, ""), type, name, venues });

describe("asset classes", () => {
  it("uses Omni's docs first", () => {
    expect(classify(mk("XAU-SWAP", "Swap on Gold Spot", 0, "swap"))).toEqual(["commodity", "swaps-docs"]);
    expect(classify(mk("US500-SWAP", "Swap on US 500", 0, "swap"))).toEqual(["index", "swaps-docs"]);
    expect(classify(mk("EURUSD-SWAP", "Swap on EURUSD", 0, "swap"))[0]).toBe("fx");
    expect(classify(mk("XAU-PERP", "Gold", 3))).toEqual(["commodity", "tradfi-docs"]); // even though crypto venues list gold
    expect(classify(mk("US500-PERP", "State Street SPDR S&P 500 ETF Trust", 1))).toEqual(["etf", "tradfi-docs"]);
    expect(classify(mk("OPENAI-PERP", "OpenAI"))).toEqual(["preipo", "preipo-docs"]);
    expect(classify(mk("NEWX-SWAP", "Swap on Something", 0, "swap"))).toEqual(["unclassified", "none"]);
  });
  it("then the market's name", () => {
    expect(classify(mk("QQQ-PERP", "Invesco QQQ Trust, Series 1", 3))[0]).toBe("etf");
    expect(classify(mk("AAPL-PERP", "Apple Inc.", 3))).toEqual(["stock", "name-company"]);
    expect(classify(mk("CVNA-PERP", "Carvana Co."))[0]).toBe("stock");
    expect(classify(mk("ASML-PERP", "ASML Holding N.V."))[0]).toBe("stock");
    expect(classify(mk("NOK-PERP", "Nokia Oyj", 2))[0]).toBe("stock");
  });
  it("does not take token names for funds or companies", () => {
    expect(classify(mk("TWT-PERP", "Trust Wallet"))[0]).toBe("unclassified");
    expect(classify(mk("GIGGLE-PERP", "Giggle Fund"), new Set(["giggle fund"]))).toEqual(["crypto", "coingecko"]);
    expect(classify(mk("DIA-PERP", "DIA", 2))).toEqual(["crypto", "crypto-venue"]);
    expect(classify(mk("BTC-PERP", "Bitcoin", 5))).toEqual(["crypto", "crypto-venue"]);
  });
});

describe("class cache", () => {
  it("keeps results, retries unclassified ones, and calls CoinGecko only when needed", async () => {
    let calls = 0;
    const cg = async () => {
      calls++;
      return new Set(["elsa"]);
    };
    const t0 = 1_800_000_000;
    const a = await updateClasses(null, [mk("BTC-PERP", "Bitcoin", 5), mk("ELSA-PERP", "Elsa")], t0, cg);
    expect(a.m["ELSA-PERP"]).toEqual(["crypto", "coingecko"]);
    expect(calls).toBe(1);
    const b = await updateClasses(a, [mk("BTC-PERP", "Bitcoin", 5), mk("ELSA-PERP", "Elsa")], t0 + 900, cg);
    expect(calls).toBe(1); // nothing new, nothing unclassified
    const c = await updateClasses(b, [mk("ZZZ-PERP", "Zzz")], t0 + 1800, cg);
    expect(calls).toBe(2); // a new unknown market
    expect(c.m["ZZZ-PERP"][0]).toBe("unclassified");
    await updateClasses(c, [mk("ZZZ-PERP", "Zzz")], t0 + 2700, cg);
    expect(calls).toBe(2); // retried at most once a day
    const failed = await updateClasses(null, [mk("ZZZ-PERP", "Zzz")], t0, async () => Promise.reject(new Error("429")));
    expect(failed.cgAt).toBeNull();
  });
});
