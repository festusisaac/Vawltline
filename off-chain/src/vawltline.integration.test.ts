import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import { type BuiltTx, deserializeDatum, MeshWallet, YaciProvider } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { hasBundledBlueprint } from "./blueprint.js";
import { resolveNetwork } from "./node.js";
import { type AttackResult, quantityOf, type Vault, VawltlineClient } from "./vawltline.js";

// End-to-end test of the whole protocol against a local Yaci devnet: deploy
// the oracle, tUSD and pool; then a profitable vault is paid out through
// Linear Vesting and claimed, a breached vault is liquidated, an expired
// vault is settled, and five attacks on a live vault are rejected by the
// validators.
//
// It runs only when a devnet is up (INDEXER_URL, set by the devnet's `just
// test` or `just dev`) and the blueprint is bundled; otherwise it skips, so
// `just test` stays green without a devnet. Under CARDANO_INIT_REQUIRE_DEVNET
// a live devnet without a blueprint is a failure.

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasBundledBlueprint();
const requireDevnet = (process.env.CARDANO_INIT_REQUIRE_DEVNET ?? "").trim() !== "";

if (requireDevnet && indexerUrl !== "" && !hasBundledBlueprint()) {
  describe("Vawltline on a Yaci devnet", () => {
    it("must run under CARDANO_INIT_REQUIRE_DEVNET (devnet is live)", () => {
      throw new Error("Devnet is live but no bundled blueprint: build the on-chain component first.");
    });
  });
}

const ADA = 1_000_000n;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function poll<T>(fn: () => Promise<T>, ok: (v: T) => boolean, tries = 90, ms = 1000): Promise<T> {
  let last: T | undefined;
  for (let i = 0; i < tries; i++) {
    try {
      last = await fn();
      if (ok(last)) return last;
    } catch {
      // not indexed yet
    }
    await wait(ms);
  }
  throw new Error("timed out waiting for the devnet");
}

/**
 * Assert an attack was rejected during script evaluation, by a validator of
 * one of the `expected` transaction parts (the evaluator reports the first
 * script that fails), and log the evaluator's reason.
 */
function expectBlocked(id: string, result: AttackResult, expected: string[]) {
  expect(result.rejected, `${id} must be rejected`).toBe(true);
  if (!result.rejected) return;
  console.info(`${id} rejected by ${result.failedParts.join(", ")}: ${result.reason.slice(0, 160)}`);
  expect(result.failedParts.length, `${id}: no failing script reported`).toBeGreaterThan(0);
  for (const part of result.failedParts) expect(expected, `${id} rejected by the wrong validator`).toContain(part);
}

(canRun ? describe : describe.skip)("Vawltline on a Yaci devnet", () => {
  const provider = new YaciProvider(indexerUrl, adminUrl);
  let client: VawltlineClient;
  const wallets: Record<"operator" | "funder" | "trader" | "keeper" | "attacker", MeshWallet> = {} as never;
  let traderKey = "";
  let expiringVault = "";
  let expiry = 0;

  /** Sign, submit and wait until the transaction's outputs are indexed. */
  async function send(tx: BuiltTx): Promise<string> {
    await tx.sign();
    await tx.submit();
    await poll(() => provider.fetchUTxOs(tx.txHash), (u) => u.length > 0);
    return tx.txHash;
  }

  async function newWallet(topups: string[]): Promise<MeshWallet> {
    const brewed = MeshWallet.brew();
    const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
    const wallet = new MeshWallet({ networkId: 0, fetcher: provider, submitter: provider, key: { type: "mnemonic", words } });
    await wallet.init();
    const address = await wallet.getChangeAddress();
    // Yaci's topup amount is in ADA. The first, small UTxO serves as collateral.
    for (const ada of topups) await provider.addressTopup(address, ada);
    await poll(() => provider.fetchAddressUTxOs(address), (u) => u.length >= topups.length);
    return wallet;
  }

  const balance = async (wallet: MeshWallet) =>
    (await provider.fetchAddressUTxOs(await wallet.getChangeAddress())).reduce(
      (sum, u) => sum + quantityOf(u, "lovelace"),
      0n,
    );

  async function setPrice(num: bigint, den: bigint) {
    await send(await client.updateOraclePrice(wallets.operator, { num, den }));
    await poll(() => client.oraclePrice(), (p) => p.priceNum === num && p.priceDen === den);
  }

  async function openVault(minEquity: bigint, targetEquity: bigint, expiresAt: number): Promise<Vault> {
    const { tx, vaultName } = await client.createVault(wallets.funder, {
      trader: traderKey,
      initialEquity: 1_000n * ADA,
      minEquity,
      targetEquity,
      traderSplitBps: 8_000n,
      expiry: expiresAt,
      payoutVestDurationMs: 60_000,
      payoutRecoveryDelayMs: 60_000,
    });
    await send(tx);
    return poll(() => client.findVault(vaultName), () => true);
  }

  /** Trade, then return the vault's next state. */
  async function trade(vault: Vault, tusdDelta: bigint): Promise<Vault> {
    const hash = await send(await client.trade(wallets.trader, vault, tusdDelta));
    return poll(() => client.findVault(vault.datum.vaultName), (v) => v.utxo.input.txHash === hash);
  }

  it("deploys the oracle, tUSD and the pool", async () => {
    wallets.operator = await newWallet(["10", "20", "20", "5000"]);
    wallets.funder = await newWallet(["10", "6000"]);
    wallets.trader = await newWallet(["10", "100"]);
    wallets.keeper = await newWallet(["10", "100"]);
    wallets.attacker = await newWallet(["10", "100"]);

    const network = await resolveNetwork(
      { network: "preview", networkId: 0, provider: { kind: "yaci", url: indexerUrl, adminUrl }, mnemonic: [] },
      provider,
    );
    client = new VawltlineClient({ provider, network });
    traderKey = await client.keyHashOf(wallets.trader);

    const d = await client.planDeployment(wallets.operator);
    await send(await client.deployOracle(wallets.operator, { num: 2n, den: 1n }));
    await send(await client.mintTusd(wallets.operator, 1_000_000_000n));
    await send(await client.deployPool(wallets.operator, { lovelace: 2_000n * ADA, tusd: 1_000_000_000n }));

    expect(await client.oraclePrice()).toMatchObject({ priceNum: 2n, priceDen: 1n });
    const pool = await client.poolUtxo();
    expect(quantityOf(pool, d.tusd.unit)).toBe(1_000_000_000n);
    expect(quantityOf(pool, d.pool.unit)).toBe(1n);

    // A vault that will expire untouched, settled at the end of the run.
    expiry = Date.now() + 150_000;
    expiringVault = (await openVault(900n * ADA, 1_100n * ADA, expiry)).datum.vaultName;
  }, 300_000);

  it("rejects attacks on a live vault (A1-A5), each by the vault validator", async () => {
    // Floor 980 ADA: a 500 ADA purchase loses 25 ADA to the haircut.
    const vault = await openVault(980n * ADA, 1_100n * ADA, Date.now() + 3_600_000);
    expect(client.vaultStatus(vault, await client.oraclePrice()).status).toBe("ACTIVE");

    // The pool sees an honest swap in A1-A3: only the vault refuses.
    expectBlocked("A1 steal capital", await client.attackStealCapital(wallets.trader, vault, 10n * ADA), ["vault"]);
    expectBlocked("A2 rewrite the rules", await client.attackRewriteRules(wallets.trader, vault), ["vault"]);
    expectBlocked(
      "A3 bypass the risk limit",
      await client.attackBypassRiskLimit(wallets.trader, vault, 250_000_000n),
      ["vault"],
    );

    const fake = await client.deployOracleInstance(wallets.attacker, { num: 1n, den: 1_000n });
    await send(fake.tx);
    expectBlocked(
      "A4 fake oracle",
      await client.attackFakeOracle(wallets.attacker, vault, fake.unit, fake.address),
      ["vault"],
    );
    expectBlocked("A5 funder rug-pull", await client.attackFunderRugPull(wallets.funder, vault), ["vault"]);

    // An honest trade on the same vault still goes through.
    const after = await trade(vault, 1_000_000n);
    expect(after.tusd).toBe(1_000_000n);
    expect(after.ada).toBe(998n * ADA);
  }, 300_000);

  it("pays out a profitable vault through Linear Vesting, and the trader claims it", async () => {
    let vault = await openVault(900n * ADA, 1_100n * ADA, Date.now() + 3_600_000);
    vault = await trade(vault, 250_000_000n); // 500 ADA of tUSD at 2
    expect(vault.ada).toBe(500n * ADA);

    await setPrice(3n, 1n);
    vault = await trade(vault, -250_000_000n); // sold for 750 ADA
    expect(vault.ada).toBe(1_250n * ADA);
    expect(vault.tusd).toBe(0n);
    expect(client.vaultStatus(vault, await client.oraclePrice()).status).toBe("PROFIT_ELIGIBLE");

    const funderBefore = await balance(wallets.funder);
    const payoutHash = await send(await client.payout(wallets.keeper, vault));
    // Profit 250 ADA: the trader's 80% vests, the funder gets the rest.
    expect(await balance(wallets.funder)).toBe(funderBefore + 1_050n * ADA);
    expect((await client.statusOf(vault.datum.vaultName)).status).toBe("SETTLED");

    const vesting = await client.vestingUtxoOf(payoutHash);
    expect(quantityOf(vesting, "lovelace")).toBe(200n * ADA);

    // Claim once fully vested (the claim reads the clock 20 s in the past).
    const schedule = client.payoutVesting(vault, 200n * ADA, vestingStart(vesting));
    await wait(Math.max(0, schedule.endTime + 25_000 - Date.now()));
    const traderBefore = await balance(wallets.trader);
    await send(await client.claimPayout(wallets.trader, vesting, schedule));
    expect(await balance(wallets.trader)).toBeGreaterThan(traderBefore + 199n * ADA);
  }, 400_000);

  it("liquidates breached vaults, refusing a healthy one (A11) and double satisfaction (A9)", async () => {
    await setPrice(2n, 1n);
    const opened = [
      await openVault(900n * ADA, 1_100n * ADA, Date.now() + 3_600_000),
      await openVault(900n * ADA, 1_100n * ADA, Date.now() + 3_600_000),
    ];
    const vaults: Vault[] = [];
    for (const v of opened) vaults.push(await trade(v, 400_000_000n)); // 800 ADA of tUSD: equity 960
    for (const v of vaults) {
      expect(client.vaultStatus(v, await client.oraclePrice()).status).not.toBe("LIQUIDATION");
    }

    expectBlocked("A11 liquidate a healthy vault", await client.attackLiquidateHealthy(wallets.keeper, vaults[0]), [
      "vault",
    ]);

    await setPrice(1n, 1n); // equity 200 + 380 = 580 < 900
    for (const v of vaults) {
      expect(client.vaultStatus(v, await client.oraclePrice()).status).toBe("LIQUIDATION");
    }

    // One funder output for two vaults: the second vault would go to the payer.
    // Both vault spends fail the one-vault-input rule, and the NFT policy
    // refuses two burns.
    expectBlocked(
      "A9 double satisfaction",
      await client.attackDoubleSatisfaction(wallets.keeper, vaults[0], vaults[1]),
      ["vault-a", "vault-b", "vault-nft"],
    );

    const funderAddress = await wallets.funder.getChangeAddress();
    const funderTusd = async () =>
      (await provider.fetchAddressUTxOs(funderAddress)).reduce(
        (sum, u) => sum + quantityOf(u, client.deployment!.tusd.unit),
        0n,
      );
    const funderBefore = await balance(wallets.funder);
    const tusdBefore = await funderTusd();
    for (const v of vaults) await send(await client.liquidate(wallets.keeper, v));
    expect(await balance(wallets.funder)).toBe(funderBefore + 400n * ADA);
    expect(await funderTusd()).toBe(tusdBefore + 800_000_000n);
    for (const v of vaults) expect((await client.statusOf(v.datum.vaultName)).status).toBe("SETTLED");
  }, 400_000);

  it("settles an expired vault back to the funder", async () => {
    await wait(Math.max(0, expiry + 5_000 - Date.now()));
    const vault = await client.findVault(expiringVault);
    expect(client.vaultStatus(vault, await client.oraclePrice()).status).toBe("EXPIRED");
    const funderBefore = await balance(wallets.funder);
    await send(await client.settleExpired(wallets.keeper, vault));
    expect(await balance(wallets.funder)).toBe(funderBefore + 1_000n * ADA);
    expect((await client.statusOf(expiringVault)).status).toBe("SETTLED");
  }, 300_000);
});

/** The schedule start of a vesting UTxO (field 3 of the library's VestingDatum). */
function vestingStart(utxo: { output: { plutusData?: string } }): number {
  const json = deserializeDatum<{ fields: { int: bigint | number }[] }>(utxo.output.plutusData!);
  return Number(json.fields[3].int);
}
