import { describe, expect, it } from "vitest";
import { maxGap, niceTicks, segments, timeLabel, timeTicks, trimZeros, type Point } from "../src/chart.ts";
import { appendAndCompact, parseCsv } from "../src/lib/history.ts";

const H = 3600;
const D = 86400;

describe("chart line", () => {
  it("draws the whole archive after thinning, old 4-hour rows included", () => {
    // 45 days of 15-minute snapshots put through the collector's own thinning.
    const now = 1_798_000_000;
    const rows: string[] = [];
    for (let t = now - 45 * D; t < now; t += 900) rows.push(`${t},1`);
    const csv = appendAndCompact(`t,x\n${rows.join("\n")}\n`, ["t", "x"], `${now},1`, now);
    const pts = parseCsv(csv).map((r) => [r.t!, r.x] as Point);
    const segs = segments(pts, now);
    expect(segs).toHaveLength(1);
    expect(segs[0][0][0]).toBeLessThan(now - 44 * D);
  });
  it("still breaks at a real hole and at a missing value", () => {
    const end = 10 * H;
    expect(segments([[0, 1], [H, 2], [6 * H, 3], [end, null], [end, 4]], end).map((s) => s.length)).toEqual([2, 1, 1]);
    expect(maxGap(D)).toBe(3 * H);
    expect(maxGap(35 * D)).toBeGreaterThan(8 * H);
  });
});

describe("chart axes", () => {
  it("uses round values inside the range", () => {
    expect(niceTicks(-92.86, 152.4)).toEqual([-50, 0, 50, 100, 150]);
    expect(niceTicks(0.5, 7.7)).toEqual([2, 4, 6]);
    expect(niceTicks(173.75e6, 202.2e6, 2)).toEqual([180e6, 190e6, 200e6]);
    expect(niceTicks(0, 0.3)).toEqual([0, 0.1, 0.2, 0.3]);
  });
  it("drops zeros that say nothing, and only those", () => {
    expect(["$200.00M", "$1.40B", "-50.00%", "4.0 bps", "47,100", "$0", "100"].map(trimZeros)).toEqual(["$200M", "$1.4B", "-50%", "4 bps", "47,100", "$0", "100"]);
  });
  it("always gives at least one value, also for a flat or tiny range", () => {
    expect(niceTicks(5, 5)).toEqual([5]);
    for (const [a, b] of [[0.95, 1.05], [99.1, 99.9], [1.0101, 1.0109], [-3e-6, 8e-6]]) expect(niceTicks(a, b, 2).length).toBeGreaterThan(0);
  });
  it("puts times on whole UTC days or hours", () => {
    const t0 = Date.UTC(2026, 10, 14, 5) / 1000;
    const ts = timeTicks(t0, t0 + 39 * D, 6);
    expect(ts.length).toBeGreaterThan(1);
    expect(ts.length).toBeLessThanOrEqual(6);
    expect(ts.every((t) => t % D === 0)).toBe(true);
    expect(timeLabel(Date.UTC(2026, 11, 23) / 1000)).toBe("23 Dec");
    expect(timeLabel(Date.UTC(2026, 11, 23, 18) / 1000)).toBe("18:00");
  });
});
