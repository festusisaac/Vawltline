import { describe, expect, it } from "vitest";

import { equity, exactLovelaceFor, grossValue, scaledValue, traderShare, tusdValue, tusdValueHaircut } from "./math.js";

// The same vectors as the tests in on-chain/lib/vawltline/math.ak, so the
// off-chain maths provably matches the validators.
describe("maths mirrors math.ak", () => {
  it("values tUSD at the oracle price, rounding down", () => {
    expect(tusdValue(500_000_000n, 2n, 1n)).toBe(1_000_000_000n);
    expect(tusdValue(7n, 1n, 3n)).toBe(2n);
  });
  it("applies the haircut, rounding down", () => {
    expect(tusdValueHaircut(500_000_000n, 2n, 1n, 500n)).toBe(950_000_000n);
    expect(tusdValueHaircut(7n, 1n, 3n, 500n)).toBe(2n);
    expect(tusdValueHaircut(0n, 2n, 1n, 500n)).toBe(0n);
  });
  it("computes equity and gross value", () => {
    expect(equity(9_000_000_000n, 500_000_000n, 2n, 1n, 500n)).toBe(9_950_000_000n);
    expect(grossValue(9_000_000_000n, 500_000_000n, 2n, 1n)).toBe(10_000_000_000n);
  });
  it("rounds the trader share down", () => {
    expect(traderShare(1_000_000_000n, 8_000n)).toBe(800_000_000n);
    expect(traderShare(7n, 8_000n)).toBe(5n);
    expect(traderShare(1_234_567n, 10_000n)).toBe(1_234_567n);
  });
  it("compares exact values without rounding", () => {
    expect(scaledValue(10n, 7n, 1n, 3n)).toBe(37n);
    expect(scaledValue(99n, 3n, 1n, 3n)).toBeLessThan(scaledValue(100n, 1n, 1n, 3n));
  });
  it("refuses trade amounts with a fractional price", () => {
    expect(exactLovelaceFor(3n, 1n, 3n)).toBe(1n);
    expect(() => exactLovelaceFor(2n, 1n, 3n)).toThrow();
  });
});
