import { describe, expect, it } from "vitest";

import { hasBundledBlueprint } from "./blueprint.js";
import { decodeVaultDatum, decodeVestingDatum, vaultDatumToData, vaultTokenName } from "./data.js";
import { vestingDatumToData, type VestingDatum } from "@contracts-library/meshjs";
import { deriveDeployment } from "./scripts.js";
import { pubKeyAddress, serializeAddressObj, serializeData } from "@meshsdk/core";

const bundled = hasBundledBlueprint();
const seed = (i: number) => ({ txHash: "00".repeat(31) + i.toString(16).padStart(2, "0"), outputIndex: 0 });
const operator = "33".repeat(28);

describe("Vawltline scripts", () => {
  it("names a vault NFT like the on-chain vault_token_name (shared vector)", () => {
    expect(vaultTokenName({ txHash: "55".repeat(32), outputIndex: 3 })).toBe(
      "7c0801ae2b99bf6ff7438a295328f029d5f3ac63c68e9138672faa45a2e9aad6",
    );
  });

  it.runIf(bundled)("derives a whole deployment from the operator and two seeds", () => {
    const d = deriveDeployment({ networkId: 0, operator, oracleSeed: seed(1), poolSeed: seed(2) });
    for (const h of [d.oracle.hash, d.pool.hash, d.tusd.hash, d.vault.hash]) expect(h).toMatch(/^[0-9a-f]{56}$/);
    expect(new Set([d.oracle.hash, d.pool.hash, d.tusd.hash, d.vault.hash]).size).toBe(4);
    expect(d.vault.address.startsWith("addr_test")).toBe(true);
    // The vault pins the deployment's oracle, pool and tUSD.
    expect(d.vault.config.oraclePolicy).toBe(d.oracle.hash);
    expect(d.vault.config.poolPolicy).toBe(d.pool.hash);
    expect(d.pool.config.oraclePolicy).toBe(d.oracle.hash);
  });

  it.runIf(bundled)("uses the contracts-library vesting validator as published", () => {
    const d = deriveDeployment({ networkId: 0, operator, oracleSeed: seed(1), poolSeed: seed(2) });
    expect(d.vesting.hash).toBe("22de5b9b3db7c2e9f7cef943d5c8a6e667193114328c9676276a8bb1");
  });

  it.runIf(bundled)("gives each oracle seed its own oracle policy", () => {
    const a = deriveDeployment({ networkId: 0, operator, oracleSeed: seed(1), poolSeed: seed(2) });
    const b = deriveDeployment({ networkId: 0, operator, oracleSeed: seed(3), poolSeed: seed(2) });
    expect(a.oracle.hash).not.toBe(b.oracle.hash);
    expect(a.vault.hash).not.toBe(b.vault.hash);
  });

  it("round-trips a vault datum", () => {
    const datum = {
      funder: "addr_test1vqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqd9tg5t",
      funderCredential: { kind: "key" as const, hash: "11".repeat(28) },
      trader: "77".repeat(28),
      initialEquity: 10_000_000_000n,
      minEquity: 9_000_000_000n,
      restrictedEquity: 9_000_000_000n,
      targetEquity: 11_000_000_000n,
      traderSplitBps: 8_000n,
      expiry: 1_800_000_000_000,
      payoutVestDurationMs: 60_000,
      payoutRecoveryDelayMs: 60_000,
      vaultName: "ab".repeat(32),
    };
    expect(decodeVaultDatum(serializeData(vaultDatumToData(datum)), 0)).toEqual(datum);
  });

  it("decodes a Linear Vesting datum (the payout schedule)", () => {
    const datum: VestingDatum = {
      beneficiary: { kind: "key", hash: "11".repeat(28) },
      locker: { kind: "key", hash: "22".repeat(28) },
      vesting: [{ policyId: "", assetName: "", total: 1_600_000_000n }],
      startTime: 1_800_000_000_000,
      endTime: 1_800_604_800_000,
      recoveryTime: 1_801_209_600_000,
    };
    expect(decodeVestingDatum(serializeData(vestingDatumToData(datum)))).toEqual(datum);
  });
});
