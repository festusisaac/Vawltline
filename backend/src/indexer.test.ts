import { pubKeyAddress, serializeAddressObj, serializeData } from "@meshsdk/core";
import { vaultDatumToData } from "vawltline-app-off-chain";
import { describe, expect, it } from "vitest";

import { listAlerts } from "./alerts.js";
import type { Chain } from "./chain.js";
import type { DeploymentRecord } from "./config.js";
import { openDb } from "./db.js";
import { Indexer, traderRecord, vaultState } from "./indexer.js";

const vaultHash = "c7".repeat(28);
const d: DeploymentRecord = {
  network: "preprod",
  networkId: 0,
  operator: "77".repeat(28),
  vault: { scriptHash: vaultHash, address: "addr_test1vault" },
  oracle: { scriptHash: "44".repeat(28), address: "addr_test1oracle", nftUnit: "44".repeat(28) + "4f5241434c45", seed: { txHash: "00".repeat(32), outputIndex: 0 } },
  pool: { scriptHash: "1d".repeat(28), address: "addr_test1pool", nftUnit: "1d".repeat(28) + "504f4f4c", seed: { txHash: "00".repeat(32), outputIndex: 1 } },
  tusd: { policyId: "d6".repeat(28), unit: "d6".repeat(28) + "74555344" },
  vesting: { scriptHash: "22".repeat(28), address: "addr_test1vesting" },
  risk: { haircutBps: "500", maxOracleAgeMs: 600_000, maxValidityWidthMs: 600_000 },
};

const trader = "aa".repeat(28);
const funderKey = "bb".repeat(28);
const funder = serializeAddressObj(pubKeyAddress(funderKey), 0);
const name = "ab".repeat(32);
const nft = vaultHash + name;
const ADA = 1_000_000;
const amt = (lovelace: number, tusd = 0) => [
  { unit: "lovelace", quantity: String(lovelace) },
  ...(tusd ? [{ unit: d.tusd.unit, quantity: String(tusd) }] : []),
  { unit: nft, quantity: "1" },
];
const datum = serializeData(
  vaultDatumToData({
    funder,
    funderCredential: { kind: "key", hash: funderKey },
    trader,
    initialEquity: 1000n * BigInt(ADA),
    minEquity: 900n * BigInt(ADA),
    restrictedEquity: 900n * BigInt(ADA),
    targetEquity: 1100n * BigInt(ADA),
    traderSplitBps: 8000n,
    expiry: Date.now() + 86_400_000,
    payoutVestDurationMs: 60_000,
    payoutRecoveryDelayMs: 60_000,
    vaultName: name,
  }),
);

describe("indexer", () => {
  it("records a vault's creation, trades and payout, and alerts both parties", () => {
    const db = openDb();
    const ix = new Indexer(db, {} as Chain, d);
    db.prepare("INSERT INTO prices (tx, num, den, at) VALUES ('p', 2, 1, 0)").run();

    ix.applyVaultTx({ hash: "t1", inputs: [], outputs: [{ address: d.vault.address, amount: amt(1000 * ADA), output_index: 0, inline_datum: datum }] }, 1000);
    expect(ix.vault(name)).toMatchObject({ trader_key_hash: trader, funder_key_hash: funderKey, initial_equity: 1000 * ADA, status: "live" });

    const vaultIn = (lovelace: number, tusd = 0) => ({ address: d.vault.address, amount: amt(lovelace, tusd), tx_hash: "x", output_index: 0, inline_datum: datum });
    // Buy 250 tUSD units' worth for 500 ADA at price 2.
    ix.applyVaultTx({ hash: "t2", inputs: [vaultIn(1000 * ADA)], outputs: [{ address: d.vault.address, amount: amt(500 * ADA, 250 * ADA), output_index: 0, inline_datum: datum }] }, 2000);
    expect(ix.vault(name)).toMatchObject({ ada: 500 * ADA, tusd: 250 * ADA, lowest_equity: 975 * ADA });

    // Payout: 200 ADA to vesting, 1,050 ADA to the funder.
    ix.applyVaultTx(
      {
        hash: "t3",
        inputs: [vaultIn(1250 * ADA)],
        outputs: [
          { address: d.vesting.address, amount: [{ unit: "lovelace", quantity: String(200 * ADA) }], output_index: 0, inline_datum: "00" },
          { address: funder, amount: [{ unit: "lovelace", quantity: String(1050 * ADA) }], output_index: 1, inline_datum: null },
        ],
      },
      3000,
    );
    expect(ix.vault(name)).toMatchObject({ status: "paid_out", trader_paid: 200 * ADA, funder_paid: 1050 * ADA });

    const events = db.prepare("SELECT kind FROM vault_events WHERE vault_name = ? ORDER BY at").all(name).map((e) => e.kind);
    expect(events).toEqual(["created", "buy", "payout"]);
    expect(listAlerts(db, trader).map((a) => a.kind)).toEqual(["payout", "vault_funded"]);
    expect(listAlerts(db, funderKey).map((a) => a.kind)).toEqual(["payout", "vault_created"]);

    const record = traderRecord(db, trader);
    expect(record).toMatchObject({ challenges: 1, passed: 1, liquidations: 0, paidOutLovelace: 200 * ADA, worstDrawdownPct: 2.5 });
    expect(record.vaults[0].resultPct).toBe(25);
  });

  it("ignores a vault output whose datum names another NFT (a counterfeit)", () => {
    const db = openDb();
    const ix = new Indexer(db, {} as Chain, d);
    const fake = vaultHash + "cd".repeat(32);
    ix.applyVaultTx(
      { hash: "t1", inputs: [], outputs: [{ address: d.vault.address, amount: [{ unit: "lovelace", quantity: "1" }, { unit: fake, quantity: "1" }], output_index: 0, inline_datum: datum }] },
      1000,
    );
    expect(db.prepare("SELECT COUNT(*) AS n FROM vaults").get()).toMatchObject({ n: 0 });
  });

  it("computes vault states with the on-chain maths", () => {
    const v = { ada: 200 * ADA, tusd: 400 * ADA, initial_equity: 1000 * ADA, min_equity: 900 * ADA, restricted_equity: 900 * ADA, target_equity: 1100 * ADA, expiry: Date.now() + 1000 };
    expect(vaultState(v, { num: 2, den: 1 }, 500n)).toEqual({ state: "ACTIVE", equity: 960 * ADA });
    expect(vaultState(v, { num: 1, den: 1 }, 500n).state).toBe("LIQUIDATION");
    expect(vaultState({ ...v, ada: 1200 * ADA, tusd: 0 }, null, 500n).state).toBe("PROFIT_ELIGIBLE");
    expect(vaultState(v, { num: 2, den: 1 }, 500n, v.expiry + 1).state).toBe("EXPIRED");
  });
});
