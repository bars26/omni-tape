import { describe, expect, it } from "vitest";
import { impliedMedian, parseFdvEvent, parseLaunchEvent, strikeUsd } from "../src/lib/polymarket.ts";

// Shape of GET gamma-api.polymarket.com/events?slug=… (3 Dec 2026), trimmed.
const fdvEvent = {
  slug: "variational-fdv-above-one-day-after-launch",
  title: "Variational FDV above ___ one day after launch?",
  volume: 5352629.5,
  markets: [
    { groupItemTitle: "$1B", outcomePrices: '["0.495", "0.505"]', active: true, closed: false, volumeNum: 1464323 },
    { groupItemTitle: "$800M", outcomePrices: '["0.695", "0.305"]', active: true, closed: false, volumeNum: 894527 },
    { groupItemTitle: "$1.5B", outcomePrices: '["0.215", "0.785"]', active: true, closed: false },
    { groupItemTitle: "$9B", outcomePrices: '["0.5", "0.5"]', active: true, closed: true },
  ],
};

describe("Polymarket", () => {
  it("reads strikes in order, skipping closed markets", () => {
    const f = parseFdvEvent(fdvEvent)!;
    expect(f.strikes.map((s) => s.fdv)).toEqual([8e8, 1e9, 1.5e9]);
    expect(f.url).toBe("https://polymarket.com/event/variational-fdv-above-one-day-after-launch");
  });
  it("puts the 50% point between the bracketing strikes on a log scale", () => {
    const m = parseFdvEvent(fdvEvent)!.median!;
    expect(m).toBeGreaterThan(9.9e8);
    expect(m).toBeLessThan(1e9);
    expect(impliedMedian([{ fdv: 1e9, yes: 0.4, vol: null }])).toBeNull(); // not bracketed
  });
  it("parses strike labels", () => {
    expect(strikeUsd("$1.5B")).toBe(1.5e9);
    expect(strikeUsd("$300M")).toBe(3e8);
    expect(strikeUsd("soon")).toBeNull();
  });
  it("lists only open launch-date markets", () => {
    const l = parseLaunchEvent({
      slug: "x",
      title: "Will Variational launch a token by ___ ?",
      markets: [
        { question: "Will Variational launch a token in 2025?", outcomePrices: '["0", "1"]', closed: true },
        { question: "Will Variational launch a token by December 31, 2026?", outcomePrices: '["0.656", "0.344"]', closed: false, endDate: "2026-12-31T12:00:00Z" },
      ],
    })!;
    expect(l.open).toEqual([{ q: "Will Variational launch a token by December 31, 2026?", yes: 0.656, end: "2026-12-31T12:00:00Z" }]);
  });
});
