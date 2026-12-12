import { describe, expect, it } from "vitest";
import type { OracleDatum, Vault } from "vawltline-app-off-chain";

import { vestedAt } from "../pages/Payouts";
import { previewTrade, snapTusd, warningLevel } from "./vaults";

const ADA = 1_000_000n;
const price = (num: bigint, den: bigint): OracleDatum => ({ priceNum: num, priceDen: den, updatedAt: Date.now() });
const vault = (ada: bigint, tusd = 0n): Vault =>
  ({
    ada,
    tusd,
    utxo: {} as never,
    datum: {
      funder: "addr_test",
      funderCredential: { kind: "key", hash: "22".repeat(28) },
      trader: "11".repeat(28),
      initialEquity: 1_000n * ADA,
      minEquity: 900n * ADA,
      restrictedEquity: 915n * ADA,
      targetEquity: 1_100n * ADA,
      traderSplitBps: 8_000n,
      expiry: Date.now() + 86_400_000,
      payoutVestDurationMs: 60_000,
      payoutRecoveryDelayMs: 60_000,
      vaultName: "ab".repeat(32),
    },
  }) as Vault;
const pool = { ada: 2_000n * ADA, tusd: 1_000n * ADA };
const HAIRCUT = 500n;
const AGE = 600_000;

describe("trade preview mirrors the vault's Trade rules", () => {
  it("snaps tUSD to amounts worth whole lovelace", () => {
    expect(snapTusd(1_234_567n, price(2n, 1n))).toBe(1_234_567n);
    expect(snapTusd(1_234_567n, price(21n, 10n))).toBe(1_234_560n);
    expect(snapTusd(1_234_567n, price(37n, 20n))).toBe(1_234_560n);
  });

  it("buys at the oracle price and values tUSD with the haircut", () => {
    const p = previewTrade(vault(1_000n * ADA), price(2n, 1n), HAIRCUT, AGE, pool, "buy", 200n * ADA);
    expect(p.tusdDelta).toBe(100n * ADA);
    expect(p.lovelace).toBe(200n * ADA);
    expect(p.adaAfter).toBe(800n * ADA);
    expect(p.equityAfter).toBe(990n * ADA); // 800 + 200 × 0.95
    expect(p.problem).toBeNull();
  });

  it("refuses a buy that would take equity below the floor (A3)", () => {
    const p = previewTrade(vault(1_000n * ADA), price(2n, 1n), HAIRCUT, AGE, { ada: pool.ada, tusd: 10_000n * ADA }, "buy", 998n * ADA);
    expect(p.equityAfter).toBeGreaterThanOrEqual(900n * ADA);
    const tight = { ...vault(1_000n * ADA), datum: { ...vault(0n).datum, minEquity: 980n * ADA, restrictedEquity: 980n * ADA } };
    expect(previewTrade(tight, price(2n, 1n), HAIRCUT, AGE, pool, "buy", 500n * ADA).problem).toMatch(/below/);
  });

  it("allows only selling in restricted mode, and refuses stale prices and overselling", () => {
    const restricted = vault(500n * ADA, 220n * ADA); // equity 500 + 440 × 0.95 = 918 ≥ 915: buying allowed
    const lower = vault(490n * ADA, 220n * ADA); // 490 + 418 = 908: above the 900 floor, below 915 restricted
    expect(previewTrade(restricted, price(2n, 1n), HAIRCUT, AGE, pool, "buy", ADA).problem).toBeNull();
    expect(previewTrade(lower, price(2n, 1n), HAIRCUT, AGE, pool, "buy", ADA).problem).toMatch(/Restricted/);
    expect(previewTrade(lower, price(2n, 1n), HAIRCUT, AGE, pool, "sell", 10n * ADA).problem).toBeNull();
    expect(previewTrade(lower, price(2n, 1n), HAIRCUT, AGE, pool, "sell", 300n * ADA).problem).toMatch(/doesn't hold/);
    const old = { ...price(2n, 1n), updatedAt: Date.now() - AGE };
    expect(previewTrade(vault(1_000n * ADA), old, HAIRCUT, AGE, pool, "buy", ADA).problem).toMatch(/too old/);
  });

  it("puts the UI warning line a quarter of the way up from the floor", () => {
    expect(warningLevel(10_000, 9_000)).toBe(9_250);
  });
});

describe("payout vesting", () => {
  it("vests linearly from start to end, floored", () => {
    expect(vestedAt(1_000n, 1_000, 2_000, 999)).toBe(0n);
    expect(vestedAt(1_000n, 1_000, 2_000, 1_500)).toBe(500n);
    expect(vestedAt(1_000n, 1_000, 4_000, 2_000)).toBe(333n);
    expect(vestedAt(1_000n, 1_000, 2_000, 5_000)).toBe(1_000n);
  });
});
