import {
  type BuiltTx,
  deserializeAddress,
  guard,
  type IFetcher,
  type ISubmitter,
  mint,
  type NetworkInput,
  output,
  type PartEntry,
  referenceInput,
  spend,
  TxBuildError,
  TxBuilder,
  type TxWallet,
  type UTxO,
  validity,
} from "@meshsdk/core";
import { claimParts, vestingDatumToData, type VestingDatum } from "@contracts-library/meshjs";

import {
  BurnVault,
  CreateVault,
  decodeOracleDatum,
  decodeVaultDatum,
  LiquidateBreach,
  ManageLiquidity,
  ORACLE_TOKEN_NAME,
  type OracleDatum,
  oracleDatumToData,
  OracleUpdate,
  type OutRef,
  POOL_DATUM,
  POOL_TOKEN_NAME,
  Payout,
  SettleExpired,
  Swap,
  Trade,
  TUSD_TOKEN_NAME,
  UnitRedeemer,
  type VaultDatum,
  vaultDatumToData,
  vaultTokenName,
} from "./data.js";
import { equity, exactLovelaceFor, traderShare } from "./math.js";
import { type Deployment, deriveDeployment, oracleScript, type RiskSettings } from "./scripts.js";

// Transaction builders for every Vawltline action. Each returns a built,
// UNSIGNED transaction (`await tx.sign(); await tx.submit()`), paid and signed
// by the given wallet. Building runs the scripts locally, so a transaction the
// validators reject fails here, before it reaches the chain.

/** Where the client reads the chain and submits. */
export type Provider = IFetcher & ISubmitter;

/** A vault UTxO with its decoded datum. */
export type Vault = { utxo: UTxO; datum: VaultDatum; ada: bigint; tusd: bigint };

/** A vault's state at an oracle price; the same maths as on-chain. */
export type VaultStatus =
  | "ACTIVE"
  | "WARNING"
  | "RESTRICTED"
  | "LIQUIDATION"
  | "PROFIT_ELIGIBLE"
  | "EXPIRED"
  /** Closed: paid out, liquidated or settled (its NFT is burned). */
  | "SETTLED";

/** Parameters of a new vault (the funder is the paying wallet). */
export type VaultParams = {
  trader: string;
  initialEquity: bigint;
  minEquity: bigint;
  restrictedEquity?: bigint;
  targetEquity: bigint;
  traderSplitBps: bigint;
  expiry: number;
  payoutVestDurationMs: number;
  payoutRecoveryDelayMs: number;
};

/** One change to an honest trade, used to build attacks. */
export type Tamper = {
  /** Lovelace taken out of (negative) the vault output. */
  vaultLovelaceDelta?: bigint;
  /** A different datum on the vault output. */
  vaultDatum?: VaultDatum;
};

/**
 * The outcome of building a transaction the validators should reject.
 * `failedParts` are the labels of the transaction parts whose script failed
 * (e.g. "vault", "pool", "vault-nft"; local evaluation reports the first
 * failing script), so a test can check which validator stopped the attack.
 */
export type AttackResult =
  | { rejected: true; failedParts: string[]; reason: string; logs: string[] }
  | { rejected: false; tx: BuiltTx };

/** Time helpers: transaction bounds are whole seconds (slot starts). */
const SECOND = 1000;
const floorToSecond = (ms: number) => Math.floor(ms / SECOND) * SECOND;
const ceilToSecond = (ms: number) => Math.ceil(ms / SECOND) * SECOND;

export const quantityOf = (utxo: UTxO, unit: string): bigint =>
  BigInt(utxo.output.amount.find((a) => a.unit === unit)?.quantity ?? "0");

const sameRef = (a: { txHash: string; outputIndex: number }, b: OutRef) =>
  a.txHash === b.txHash && a.outputIndex === b.outputIndex;

/** The inline datum of a UTxO, as a CBOR input for an output. */
const sameDatum = (utxo: UTxO) => ({
  type: "inline" as const,
  data: { type: "CBOR" as const, content: utxo.output.plutusData! },
});

export class VawltlineClient {
  readonly builder: TxBuilder;
  readonly provider: Provider;

  constructor(
    input: { provider: Provider; network: NetworkInput },
    public deployment?: Deployment,
  ) {
    this.provider = input.provider;
    this.builder = new TxBuilder({ network: input.network, provider: input.provider });
  }

  private get d(): Deployment {
    if (!this.deployment) throw new Error("No deployment: plan or load one first");
    return this.deployment;
  }

  /** The key hash of a wallet's change address. */
  async keyHashOf(wallet: TxWallet): Promise<string> {
    const { changeAddress } = await this.builder.readPayer(wallet);
    return deserializeAddress(changeAddress).pubKeyHash;
  }

  /** A validity window around now: `[now - back, now + ahead]`, in whole seconds. */
  window(backMs = 30_000, aheadMs = 90_000): { from: number; until: number } {
    const now = Date.now();
    return { from: floorToSecond(now - backMs), until: floorToSecond(now + aheadMs) };
  }

  // ------------------------------ DEPLOY -------------------------------------

  /**
   * Choose the operator's two seed UTxOs (for the one-shot oracle and pool
   * NFTs) and derive every script of the deployment. Sets `this.deployment`.
   */
  async planDeployment(operator: TxWallet, risk?: RiskSettings): Promise<Deployment> {
    const { utxos } = await this.builder.readPayer(operator);
    const pureAda = utxos.filter((u) => Object.keys(u.value).every((k) => k === "lovelace"));
    if (pureAda.length < 2) throw new Error("The operator needs at least two ADA-only UTxOs");
    const [a, b] = pureAda;
    this.deployment = deriveDeployment({
      networkId: await this.networkId(operator),
      operator: await this.keyHashOf(operator),
      oracleSeed: { txHash: a.txHash, outputIndex: a.outputIndex },
      poolSeed: { txHash: b.txHash, outputIndex: b.outputIndex },
      risk,
    });
    return this.deployment;
  }

  private async networkId(wallet: TxWallet): Promise<number> {
    const { changeAddress } = await this.builder.readPayer(wallet);
    return changeAddress.startsWith("addr_test") ? 0 : 1;
  }

  /** Keep the not-yet-spent pool seed out of coin selection. */
  private keepPoolSeed = (u: { txHash: string; outputIndex: number }) =>
    !sameRef(u, this.d.pool.config.seed);

  /** Mint the oracle NFT and publish the first price. */
  async deployOracle(operator: TxWallet, price: { num: bigint; den: bigint }): Promise<BuiltTx> {
    const d = this.d;
    const { from, until } = this.window();
    const datum: OracleDatum = { priceNum: price.num, priceDen: price.den, updatedAt: from + SECOND };
    return this.builder.build(
      [
        spend.pubKey({ utxo: d.oracle.config.seed }),
        mint.plutus({
          script: d.oracle.script,
          redeemer: { data: UnitRedeemer() },
          assets: { [ORACLE_TOKEN_NAME]: 1n },
        }),
        output({
          address: d.oracle.address,
          value: { lovelace: 2_000_000n, [d.oracle.unit]: 1n },
          datum: { type: "inline", data: oracleDatumToData(datum) },
          label: "oracle",
        }),
        guard.pubKey({ keyHash: d.operator }),
        validity({ from, until }),
      ],
      { payer: operator, canSelect: this.keepPoolSeed },
    );
  }

  /** Mint `amount` tUSD base units to the operator (the tUSD admin). */
  async mintTusd(operator: TxWallet, amount: bigint): Promise<BuiltTx> {
    const d = this.d;
    return this.builder.build(
      [
        mint.plutus({
          script: d.tusd.script,
          redeemer: { data: UnitRedeemer() },
          assets: { [TUSD_TOKEN_NAME]: amount },
        }),
        guard.pubKey({ keyHash: d.operator }),
      ],
      { payer: operator, canSelect: this.keepPoolSeed },
    );
  }

  /** Mint the pool NFT and lock the starting liquidity. */
  async deployPool(operator: TxWallet, liquidity: { lovelace: bigint; tusd: bigint }): Promise<BuiltTx> {
    const d = this.d;
    return this.builder.build(
      [
        spend.pubKey({ utxo: d.pool.config.seed }),
        mint.plutus({
          script: d.pool.script,
          redeemer: { data: UnitRedeemer() },
          assets: { [POOL_TOKEN_NAME]: 1n },
        }),
        output({
          address: d.pool.address,
          value: { lovelace: liquidity.lovelace, [d.tusd.unit]: liquidity.tusd, [d.pool.unit]: 1n },
          datum: { type: "inline", data: POOL_DATUM },
          label: "pool",
        }),
        guard.pubKey({ keyHash: d.operator }),
      ],
      { payer: operator },
    );
  }

  /** The operator sets a new oracle price. */
  async updateOraclePrice(operator: TxWallet, price: { num: bigint; den: bigint }): Promise<BuiltTx> {
    const d = this.d;
    const oracle = await this.oracleUtxo();
    const { from, until } = this.window();
    const datum: OracleDatum = { priceNum: price.num, priceDen: price.den, updatedAt: from + SECOND };
    return this.builder.build(
      [
        spend.plutus({
          utxo: oracle,
          script: d.oracle.script,
          redeemer: { data: OracleUpdate() },
          datum: "inline",
        }),
        output({
          address: d.oracle.address,
          value: { lovelace: quantityOf(oracle, "lovelace"), [d.oracle.unit]: 1n },
          datum: { type: "inline", data: oracleDatumToData(datum) },
          label: "oracle",
        }),
        guard.pubKey({ keyHash: d.operator }),
        validity({ from, until }),
      ],
      { payer: operator },
    );
  }

  /** The operator adds liquidity to the pool. */
  async addLiquidity(operator: TxWallet, amount: { lovelace: bigint; tusd: bigint }): Promise<BuiltTx> {
    if (amount.lovelace < 0n || amount.tusd < 0n) throw new Error("addLiquidity takes non-negative amounts");
    return this.manageLiquidity(operator, amount);
  }

  /** The operator moves pool liquidity by the given deltas. */
  async manageLiquidity(operator: TxWallet, delta: { lovelace: bigint; tusd: bigint }): Promise<BuiltTx> {
    const d = this.d;
    const pool = await this.poolUtxo();
    return this.builder.build(
      [
        spend.plutus({ utxo: pool, script: d.pool.script, redeemer: { data: ManageLiquidity() }, datum: "inline" }),
        output({
          address: pool.output.address,
          value: {
            lovelace: quantityOf(pool, "lovelace") + delta.lovelace,
            [d.tusd.unit]: quantityOf(pool, d.tusd.unit) + delta.tusd,
            [d.pool.unit]: 1n,
          },
          datum: sameDatum(pool),
        }),
        guard.pubKey({ keyHash: d.operator }),
      ],
      { payer: operator },
    );
  }

  // ------------------------------ QUERIES ------------------------------------

  async oracleUtxo(): Promise<UTxO> {
    const utxos = await this.provider.fetchAddressUTxOs(this.d.oracle.address, this.d.oracle.unit);
    if (!utxos[0]) throw new Error("Oracle UTxO not found");
    return utxos[0];
  }

  async oraclePrice(): Promise<OracleDatum> {
    return decodeOracleDatum((await this.oracleUtxo()).output.plutusData!);
  }

  async poolUtxo(): Promise<UTxO> {
    const utxos = await this.provider.fetchAddressUTxOs(this.d.pool.address, this.d.pool.unit);
    if (!utxos[0]) throw new Error("Pool UTxO not found");
    return utxos[0];
  }

  /** Decode a vault UTxO. */
  toVault(utxo: UTxO): Vault {
    const datum = decodeVaultDatum(utxo.output.plutusData!, this.d.networkId);
    return {
      utxo,
      datum,
      ada: quantityOf(utxo, "lovelace"),
      tusd: quantityOf(utxo, this.d.tusd.unit),
    };
  }

  /** Every live vault (UTxOs at the vault script holding a vault NFT). */
  async listVaults(): Promise<Vault[]> {
    const utxos = await this.provider.fetchAddressUTxOs(this.d.vault.address);
    return utxos
      .filter((u) => u.output.plutusData && u.output.amount.some((a) => a.unit.startsWith(this.d.vault.hash)))
      .map((u) => this.toVault(u));
  }

  /** The live vault with NFT name `vaultName`. */
  async findVault(vaultName: string): Promise<Vault> {
    const unit = this.d.vault.hash + vaultName;
    const utxos = await this.provider.fetchAddressUTxOs(this.d.vault.address, unit);
    if (!utxos[0]) throw new Error(`Vault ${vaultName} not found`);
    return this.toVault(utxos[0]);
  }

  /**
   * The status of the vault named `vaultName` now: its live status, or
   * SETTLED once it has been closed (paid out, liquidated or settled).
   */
  async statusOf(vaultName: string): Promise<{ status: VaultStatus; equity?: bigint; vault?: Vault }> {
    const unit = this.d.vault.hash + vaultName;
    const [utxo] = await this.provider.fetchAddressUTxOs(this.d.vault.address, unit);
    if (!utxo) return { status: "SETTLED" };
    const vault = this.toVault(utxo);
    return { ...this.vaultStatus(vault, await this.oraclePrice()), vault };
  }

  /** Equity and status of a vault at a price, with the on-chain maths. */
  vaultStatus(vault: Vault, price: OracleDatum, now = Date.now()): { equity: bigint; status: VaultStatus } {
    const d = vault.datum;
    const eq = equity(vault.ada, vault.tusd, price.priceNum, price.priceDen, this.d.vault.config.haircutBps);
    // UI-only warning line: a quarter of the way from the floor to the capital.
    const warning = d.minEquity + (d.initialEquity - d.minEquity) / 4n;
    let status: VaultStatus = "ACTIVE";
    if (now > d.expiry) status = "EXPIRED";
    else if (eq < d.minEquity) status = "LIQUIDATION";
    else if (vault.tusd === 0n && vault.ada >= d.targetEquity) status = "PROFIT_ELIGIBLE";
    else if (eq < d.restrictedEquity) status = "RESTRICTED";
    else if (eq < warning) status = "WARNING";
    return { equity: eq, status };
  }

  // ------------------------------- VAULT -------------------------------------

  /** Create a vault: mint its NFT from a seed UTxO and lock the capital. */
  async createVault(funder: TxWallet, p: VaultParams): Promise<{ tx: BuiltTx; vaultName: string }> {
    const d = this.d;
    const { utxos, changeAddress } = await this.builder.readPayer(funder);
    const seedUtxo = utxos.find((u) => u.outputIndex <= 0xffff);
    if (!seedUtxo) throw new Error("The funder has no UTxO to seed the vault");
    const seed = { txHash: seedUtxo.txHash, outputIndex: seedUtxo.outputIndex };
    const vaultName = vaultTokenName(seed);
    const datum: VaultDatum = {
      funder: changeAddress,
      funderCredential: { kind: "key", hash: deserializeAddress(changeAddress).pubKeyHash },
      trader: p.trader,
      initialEquity: p.initialEquity,
      minEquity: p.minEquity,
      restrictedEquity: p.restrictedEquity ?? p.minEquity,
      targetEquity: p.targetEquity,
      traderSplitBps: p.traderSplitBps,
      expiry: p.expiry,
      payoutVestDurationMs: p.payoutVestDurationMs,
      payoutRecoveryDelayMs: p.payoutRecoveryDelayMs,
      vaultName,
    };
    const { from, until } = this.window();
    const tx = await this.builder.build(
      [
        spend.pubKey({ utxo: seed }),
        mint.plutus({
          script: d.vault.script,
          redeemer: { data: CreateVault(seed) },
          assets: { [vaultName]: 1n },
        }),
        output({
          address: d.vault.address,
          value: { lovelace: p.initialEquity, [d.vault.hash + vaultName]: 1n },
          datum: { type: "inline", data: vaultDatumToData(datum) },
          label: "vault",
        }),
        validity({ from, until: Math.min(until, p.expiry - SECOND) }),
      ],
      { payer: funder },
    );
    return { tx, vaultName };
  }

  /**
   * The parts of a trade: `tusdDelta` > 0 buys tUSD for the vault, < 0 sells.
   * The vault and pool both move value exactly at the oracle price.
   * Exposed so attack builders can tamper with one part.
   */
  async tradeParts(vault: Vault, tusdDelta: bigint, tamper: Tamper = {}): Promise<{
    parts: PartEntry[];
    vaultOutputValue: Record<string, bigint>;
  }> {
    const d = this.d;
    const [oracle, pool] = [await this.oracleUtxo(), await this.poolUtxo()];
    const price = decodeOracleDatum(oracle.output.plutusData!);
    const lovelace = exactLovelaceFor(tusdDelta < 0n ? -tusdDelta : tusdDelta, price.priceNum, price.priceDen);
    const adaDelta = tusdDelta > 0n ? -lovelace : lovelace;
    const vaultUnit = d.vault.hash + vault.datum.vaultName;
    const vaultOutputValue: Record<string, bigint> = {
      lovelace: vault.ada + adaDelta,
      [d.tusd.unit]: vault.tusd + tusdDelta,
      [vaultUnit]: 1n,
    };
    if (vaultOutputValue[d.tusd.unit] === 0n) delete vaultOutputValue[d.tusd.unit];
    if (tamper.vaultLovelaceDelta) vaultOutputValue.lovelace += tamper.vaultLovelaceDelta;
    const { from, until } = this.window(20_000, 60_000);
    const parts: PartEntry[] = [
      spend.plutus({ utxo: vault.utxo, script: d.vault.script, redeemer: { data: Trade() }, datum: "inline", label: "vault" }),
      spend.plutus({ utxo: pool, script: d.pool.script, redeemer: { data: Swap() }, datum: "inline", label: "pool" }),
      referenceInput({ utxo: oracle }),
      output({
        address: vault.utxo.output.address,
        value: vaultOutputValue,
        datum: tamper.vaultDatum
          ? { type: "inline", data: vaultDatumToData(tamper.vaultDatum) }
          : sameDatum(vault.utxo),
        label: "vault",
      }),
      output({
        address: pool.output.address,
        value: {
          lovelace: quantityOf(pool, "lovelace") - adaDelta,
          [d.tusd.unit]: quantityOf(pool, d.tusd.unit) - tusdDelta,
          [d.pool.unit]: 1n,
        },
        datum: sameDatum(pool),
        label: "pool",
      }),
      guard.pubKey({ keyHash: vault.datum.trader }),
      validity({ from, until }),
    ];
    return { parts, vaultOutputValue };
  }

  /** The trader buys (`tusdDelta` > 0) or sells (< 0) tUSD with the pool. */
  async trade(trader: TxWallet, vault: Vault, tusdDelta: bigint): Promise<BuiltTx> {
    const { parts } = await this.tradeParts(vault, tusdDelta);
    return this.builder.build(parts, { payer: trader });
  }

  /** The trader's share and funder's amount of an ADA-only vault in profit. */
  split(vault: Vault): { share: bigint; funderAmount: bigint } {
    const share = traderShare(vault.ada - vault.datum.initialEquity, vault.datum.traderSplitBps);
    return { share, funderAmount: vault.ada - share };
  }

  /** The vesting datum of a payout starting at `start`. */
  payoutVesting(vault: Vault, share: bigint, start: number): VestingDatum {
    const v = vault.datum;
    const end = start + v.payoutVestDurationMs;
    return {
      beneficiary: { kind: "key", hash: v.trader },
      locker: v.funderCredential,
      vesting: [{ policyId: "", assetName: "", total: share }],
      startTime: start,
      endTime: end,
      recoveryTime: end + v.payoutRecoveryDelayMs,
    };
  }

  private payoutOutputs(vault: Vault, start: number) {
    const { share, funderAmount } = this.split(vault);
    return [
      output({
        address: this.d.vesting.address,
        value: { lovelace: share },
        datum: { type: "inline", data: vestingDatumToData(this.payoutVesting(vault, share, start)) },
        label: "vesting",
      }),
      output({ address: vault.datum.funder, value: { lovelace: funderAmount }, label: "funder" }),
    ];
  }

  private burnParts(vault: Vault, redeemer: ReturnType<typeof Payout>) {
    const d = this.d;
    return [
      spend.plutus({ utxo: vault.utxo, script: d.vault.script, redeemer: { data: redeemer }, datum: "inline", label: "vault" }),
      mint.plutus({
        script: d.vault.script,
        redeemer: { data: BurnVault() },
        assets: { [vault.datum.vaultName]: -1n },
        label: "vault-nft",
      }),
    ];
  }

  /** Anyone: pay out a vault that reached its target with ADA only. */
  async payout(payer: TxWallet, vault: Vault): Promise<BuiltTx> {
    const { from, until } = this.window();
    // The vesting schedule starts strictly inside the validity range.
    const start = from + SECOND;
    return this.builder.build(
      [...this.burnParts(vault, Payout()), ...this.payoutOutputs(vault, start), validity({ from, until })],
      { payer },
    );
  }

  /** The parts of a liquidation: everything goes to the funder. */
  private async liquidateParts(vault: Vault): Promise<PartEntry[]> {
    const { from, until } = this.window(20_000, 60_000);
    return [
      ...this.burnParts(vault, LiquidateBreach()),
      referenceInput({ utxo: await this.oracleUtxo() }),
      output({ address: vault.datum.funder, value: this.allOf(vault), label: "funder" }),
      validity({ from, until }),
    ];
  }

  /** Anyone: liquidate a vault below its floor; everything to the funder. */
  async liquidate(payer: TxWallet, vault: Vault): Promise<BuiltTx> {
    return this.builder.build(await this.liquidateParts(vault), { payer });
  }

  /** Anyone: settle an expired vault. */
  async settleExpired(payer: TxWallet, vault: Vault): Promise<BuiltTx> {
    // The lower bound must be after expiry (A16). It follows the clock, so a
    // late settlement still gets a short validity range and a vesting start
    // close to now.
    const from = Math.max(vault.datum.expiry + 1, floorToSecond(Date.now() - 20_000));
    const until = Math.max(floorToSecond(Date.now() + 60_000), ceilToSecond(from) + 10 * SECOND);
    const start = ceilToSecond(from) + SECOND;
    const profitable = vault.tusd === 0n && vault.ada > vault.datum.initialEquity;
    const outputs = profitable
      ? this.payoutOutputs(vault, start)
      : [output({ address: vault.datum.funder, value: this.allOf(vault), label: "funder" })];
    return this.builder.build(
      [...this.burnParts(vault, SettleExpired()), ...outputs, validity({ from, until })],
      { payer },
    );
  }

  private allOf(vault: Vault): Record<string, bigint> {
    const value: Record<string, bigint> = { lovelace: vault.ada };
    if (vault.tusd > 0n) value[this.d.tusd.unit] = vault.tusd;
    return value;
  }

  /** The trader claims their vested payout (contracts-library `claimParts`). */
  async claimPayout(trader: TxWallet, vestingUtxo: UTxO, datum: VestingDatum): Promise<BuiltTx> {
    // The vested amount is read at the validity lower bound: use a recent
    // past second so the transaction is valid when it reaches the chain.
    const validFrom = floorToSecond(Date.now() - 20_000);
    return this.builder.build(claimParts({ vestingUtxo, datum, validFrom }), { payer: trader });
  }

  /** The payout's vesting UTxO created by `payoutTxHash`. */
  async vestingUtxoOf(payoutTxHash: string): Promise<UTxO> {
    const utxos = await this.provider.fetchUTxOs(payoutTxHash);
    const u = utxos.find((x) => x.output.address === this.d.vesting.address);
    if (!u) throw new Error("No vesting output in that transaction");
    return u;
  }

  // ------------------------------ ATTACKS ------------------------------------

  /**
   * Build a transaction the validators should reject, without submitting it.
   * Script rejection is the only accepted failure: any other build error is
   * rethrown, so a broken attack can never pass as "blocked".
   */
  async attempt(parts: PartEntry[], payer: TxWallet): Promise<AttackResult> {
    try {
      return { rejected: false, tx: await this.builder.build(parts, { payer }) };
    } catch (err) {
      if (err instanceof TxBuildError && err.code === "EVALUATION_FAILED") {
        const failures =
          (err.details as { failures?: { message: string; logs: string[]; part: string; label?: string }[] })
            .failures ?? [];
        return {
          rejected: true,
          failedParts: [...new Set(failures.map((f) => f.label ?? f.part))],
          reason: failures.map((f) => f.message).join("; ") || err.message,
          logs: failures.flatMap((f) => f.logs),
        };
      }
      throw err;
    }
  }

  /** Mint and publish an oracle instance the given wallet operates. */
  async deployOracleInstance(
    operator: TxWallet,
    price: { num: bigint; den: bigint },
  ): Promise<{ tx: BuiltTx; unit: string; address: string }> {
    const { utxos } = await this.builder.readPayer(operator);
    const seed = { txHash: utxos[0].txHash, outputIndex: utxos[0].outputIndex };
    const cfg = { operator: await this.keyHashOf(operator), seed };
    const info = oracleScript(cfg, this.d.networkId);
    const unit = info.hash + ORACLE_TOKEN_NAME;
    const { from, until } = this.window();
    const datum: OracleDatum = { priceNum: price.num, priceDen: price.den, updatedAt: from + SECOND };
    const tx = await this.builder.build(
      [
        spend.pubKey({ utxo: seed }),
        mint.plutus({ script: info.script, redeemer: { data: UnitRedeemer() }, assets: { [ORACLE_TOKEN_NAME]: 1n } }),
        output({
          address: info.address,
          value: { lovelace: 2_000_000n, [unit]: 1n },
          datum: { type: "inline", data: oracleDatumToData(datum) },
        }),
        guard.pubKey({ keyHash: cfg.operator }),
        validity({ from, until }),
      ],
      { payer: operator },
    );
    return { tx, unit, address: info.address };
  }

  /** A1 "Steal capital": the trader trades but keeps `lovelace` of the vault's ADA. */
  async attackStealCapital(trader: TxWallet, vault: Vault, lovelace: bigint): Promise<AttackResult> {
    const { parts } = await this.tradeParts(vault, await this.smallestTrade(), { vaultLovelaceDelta: -lovelace });
    return this.attempt(parts, trader);
  }

  /** A2 "Rewrite the rules": the trader gives themselves 100% of the profit. */
  async attackRewriteRules(trader: TxWallet, vault: Vault): Promise<AttackResult> {
    const { parts } = await this.tradeParts(vault, await this.smallestTrade(), {
      vaultDatum: { ...vault.datum, traderSplitBps: 10_000n, targetEquity: vault.datum.initialEquity + 1n },
    });
    return this.attempt(parts, trader);
  }

  /** A3 "Bypass the risk limit": a correctly priced trade that leaves equity below the floor. */
  async attackBypassRiskLimit(trader: TxWallet, vault: Vault, tusdDelta: bigint): Promise<AttackResult> {
    const { parts } = await this.tradeParts(vault, tusdDelta);
    return this.attempt(parts, trader);
  }

  /** A4 "Fake oracle": liquidate a healthy vault using a counterfeit oracle. */
  async attackFakeOracle(payer: TxWallet, vault: Vault, fakeOracleUnit: string, fakeOracleAddress: string): Promise<AttackResult> {
    const [fake] = await this.provider.fetchAddressUTxOs(fakeOracleAddress, fakeOracleUnit);
    if (!fake) throw new Error("Fake oracle UTxO not found");
    const { from, until } = this.window(20_000, 60_000);
    return this.attempt(
      [
        ...this.burnParts(vault, LiquidateBreach()),
        referenceInput({ utxo: fake }),
        output({ address: vault.datum.funder, value: this.allOf(vault) }),
        validity({ from, until }),
      ],
      payer,
    );
  }

  /** A5 "Funder rug-pull": the funder takes the capital out of a healthy vault. */
  async attackFunderRugPull(funder: TxWallet, vault: Vault): Promise<AttackResult> {
    const { from, until } = this.window(20_000, 60_000);
    return this.attempt(
      [
        spend.plutus({
          utxo: vault.utxo,
          script: this.d.vault.script,
          redeemer: { data: Trade() },
          datum: "inline",
          label: "vault",
        }),
        guard.pubKey({ keyHash: vault.datum.funderCredential.hash }),
        validity({ from, until }),
      ],
      funder,
    );
  }

  /**
   * A9 "Double satisfaction": liquidate two breached vaults of the same funder
   * with ONE funder output worth one vault, and keep the other. Each vault's
   * "everything to the funder" rule alone would accept the shared output.
   */
  async attackDoubleSatisfaction(payer: TxWallet, a: Vault, b: Vault): Promise<AttackResult> {
    if (a.datum.funder !== b.datum.funder) throw new Error("A9 needs two vaults of the same funder");
    const d = this.d;
    const { from, until } = this.window(20_000, 60_000);
    const spendVault = (v: Vault, label: string) =>
      spend.plutus({ utxo: v.utxo, script: d.vault.script, redeemer: { data: LiquidateBreach() }, datum: "inline", label });
    return this.attempt(
      [
        spendVault(a, "vault-a"),
        spendVault(b, "vault-b"),
        mint.plutus({
          script: d.vault.script,
          redeemer: { data: BurnVault() },
          assets: { [a.datum.vaultName]: -1n, [b.datum.vaultName]: -1n },
          label: "vault-nft",
        }),
        referenceInput({ utxo: await this.oracleUtxo() }),
        output({ address: a.datum.funder, value: this.allOf(a), label: "funder" }),
        validity({ from, until }),
      ],
      payer,
    );
  }

  /** A11 "Liquidate a healthy vault": an honest liquidation of a vault above its floor. */
  async attackLiquidateHealthy(payer: TxWallet, vault: Vault): Promise<AttackResult> {
    return this.attempt(await this.liquidateParts(vault), payer);
  }

  /** The smallest tUSD purchase worth a whole number of lovelace: `price_den` units. */
  private async smallestTrade(): Promise<bigint> {
    return (await this.oraclePrice()).priceDen;
  }

  /** The current time as the vault's equity and price would be read on-chain. */
  async equityNow(vault: Vault): Promise<bigint> {
    const price = await this.oraclePrice();
    return equity(vault.ada, vault.tusd, price.priceNum, price.priceDen, this.d.vault.config.haircutBps);
  }
}
