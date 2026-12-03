import { describe, expect, it } from "vitest";
import { coreError, dropErrors, formulaText, perPoint, readDrop, totalKind, totalPhrase } from "../src/lib/airdrop.ts";

describe("VAR result transparency", () => {
  const st = { points: 1000, total: 11_100_000, fdv: 1e9, share: 0.32 };
  it("1,000 points at $1B FDV, 32% and 11.1M total is about $28,828.83", () => {
    expect(perPoint(st.fdv, st.total, st.share) * st.points).toBeCloseTo(28_828.83, 2);
    expect(formulaText(st)).toBe("1,000 ÷ 11,100,000 × $1,000,000,000 × 32% = $28,828.83");
  });
  it("names the total for what it is", () => {
    expect(totalKind(11_100_000)).toBe("estimate");
    expect(totalPhrase(11_100_000)).toBe("an estimated 11.1M total points at TGE");
    expect(totalKind(12e6)).toBe("custom");
    expect(totalPhrase(12e6)).toBe("a custom total of 12M points");
  });
  it("zero points and an invalid total stop the estimate", () => {
    const base = { ...readDrop(""), ...st };
    expect(dropErrors({ ...base, points: 0 }).pts).toBe("Enter a point balance above 0");
    expect(coreError(dropErrors({ ...base, points: 0 }))).toBe(true);
    expect(dropErrors({ ...base, total: 0 }).total).toBe("Enter the estimated total points");
    expect(dropErrors({ ...base, total: NaN }).total).toBe("Enter the estimated total points");
    expect(dropErrors({ ...base, total: 500 }).pts).toBe("Your points cannot exceed total points");
  });
  it("old links still read: #/var?pts=1000&fdv=1000000000", () => {
    const r = readDrop("pts=1000&fdv=1000000000");
    expect(r.points).toBe(1000);
    expect(r.fdv).toBe(1e9);
    expect(r.total).toBe(11_100_000);
    expect(r.share).toBe(0.32);
  });
});
