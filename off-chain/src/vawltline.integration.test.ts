import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import { type BuiltTx, deserializeDatum, MeshWallet, YaciProvider } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { hasBundledBlueprint } from "./blueprint.js";
import { resolveNetwork } from "./node.js";
import { quantityOf, type Vault, VawltlineClient } from "./vawltline.js";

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

  it("rejects attacks on a live vault (A1-A5)", async () => {
    // Floor 980 ADA: a 500 ADA purchase loses 25 ADA to the haircut.
    const vault = await openVault(980n * ADA, 1_100n * ADA, Date.now() + 3_600_000);
    expect(client.vaultStatus(vault, await client.oraclePrice()).status).toBe("ACTIVE");

    const a1 = await client.attackStealCapital(wallets.trader, vault, 10n * ADA);
    expect(a1.rejected, "A1 steal capital").toBe(true);
    const a2 = await client.attackRewriteRules(wallets.trader, vault);
    expect(a2.rejected, "A2 rewrite the rules").toBe(true);
    const a3 = await client.attackBypassRiskLimit(wallets.trader, vault, 250_000_000n);
    expect(a3.rejected, "A3 bypass the risk limit").toBe(true);

    const fake = await client.deployOracleInstance(wallets.attacker, { num: 1n, den: 1_000n });
    await send(fake.tx);
    const a4 = await client.attackFakeOracle(wallets.attacker, vault, fake.unit, fake.address);
    expect(a4.rejected, "A4 fake oracle").toBe(true);
    const a5 = await client.attackFunderRugPull(wallets.funder, vault);
    expect(a5.rejected, "A5 funder rug-pull").toBe(true);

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
    await expect(client.findVault(vault.datum.vaultName)).rejects.toThrow();

    const vesting = await client.vestingUtxoOf(payoutHash);
    expect(quantityOf(vesting, "lovelace")).toBe(200n * ADA);

    // Claim once fully vested (the claim reads the clock 20 s in the past).
    const schedule = client.payoutVesting(vault, 200n * ADA, vestingStart(vesting));
    await wait(Math.max(0, schedule.endTime + 25_000 - Date.now()));
    const traderBefore = await balance(wallets.trader);
    await send(await client.claimPayout(wallets.trader, vesting, schedule));
    expect(await balance(wallets.trader)).toBeGreaterThan(traderBefore + 199n * ADA);
  }, 400_000);

  it("liquidates a vault that breaches its floor", async () => {
    await setPrice(2n, 1n);
    let vault = await openVault(900n * ADA, 1_100n * ADA, Date.now() + 3_600_000);
    vault = await trade(vault, 400_000_000n); // 800 ADA of tUSD: equity 960
    expect(client.vaultStatus(vault, await client.oraclePrice()).status).not.toBe("LIQUIDATION");

    // A healthy vault cannot be liquidated (A11).
    await expect(client.liquidate(wallets.keeper, vault)).rejects.toThrow();

    await setPrice(1n, 1n); // equity 200 + 380 = 580 < 900
    expect(client.vaultStatus(vault, await client.oraclePrice()).status).toBe("LIQUIDATION");
    const funderBefore = await balance(wallets.funder);
    await send(await client.liquidate(wallets.keeper, vault));
    expect(await balance(wallets.funder)).toBe(funderBefore + 200n * ADA);
    const tusd = (await provider.fetchAddressUTxOs(await wallets.funder.getChangeAddress())).reduce(
      (sum, u) => sum + quantityOf(u, client.deployment!.tusd.unit),
      0n,
    );
    expect(tusd).toBe(400_000_000n);
  }, 300_000);

  it("settles an expired vault back to the funder", async () => {
    await wait(Math.max(0, expiry + 5_000 - Date.now()));
    const vault = await client.findVault(expiringVault);
    expect(client.vaultStatus(vault, await client.oraclePrice()).status).toBe("EXPIRED");
    const funderBefore = await balance(wallets.funder);
    await send(await client.settleExpired(wallets.keeper, vault));
    expect(await balance(wallets.funder)).toBe(funderBefore + 1_000n * ADA);
  }, 300_000);
});

/** The schedule start of a vesting UTxO (field 3 of the library's VestingDatum). */
function vestingStart(utxo: { output: { plutusData?: string } }): number {
  const json = deserializeDatum<{ fields: { int: bigint | number }[] }>(utxo.output.plutusData!);
  return Number(json.fields[3].int);
}
