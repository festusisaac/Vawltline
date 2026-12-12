import { decodeOracleDatum, decodeVaultDatum, equity } from "vawltline-app-off-chain";

import { addAlert } from "./alerts.js";
import type { Chain } from "./chain.js";
import type { DeploymentRecord } from "./config.js";
import { type Db, tx } from "./db.js";

// Reads Vawltline's history from the chain into SQLite: the oracle's price
// history and, for every vault, its creation, trades and outcome (paid out,
// liquidated, settled). The chain stays the source of truth; this index only
// spares the app from scanning the chain on every page view. It also raises
// inbox alerts when a vault is funded, closed, or changes state.

type Amount = { unit: string; quantity: string };
type TxIn = {
  address: string;
  amount: Amount[];
  tx_hash: string;
  output_index: number;
  inline_datum: string | null;
  reference?: boolean;
  collateral?: boolean;
};
type TxOut = { address: string; amount: Amount[]; output_index: number; inline_datum: string | null; collateral?: boolean };
type TxUtxos = { hash: string; inputs: TxIn[]; outputs: TxOut[] };
type AddressTx = { tx_hash: string; block_time: number };

const qty = (amount: Amount[], unit: string) => BigInt(amount.find((a) => a.unit === unit)?.quantity ?? "0");

export type VaultState = "ACTIVE" | "WARNING" | "RESTRICTED" | "LIQUIDATION" | "PROFIT_ELIGIBLE" | "EXPIRED";

/** A vault's state at a price, as the off-chain client computes it (same maths as on-chain). */
export function vaultState(
  v: { ada: number; tusd: number; initial_equity: number; min_equity: number; restricted_equity: number; target_equity: number; expiry: number },
  price: { num: number; den: number } | null,
  haircutBps: bigint,
  at = Date.now(),
): { state: VaultState; equity: number } {
  const eq = price
    ? Number(equity(BigInt(v.ada), BigInt(v.tusd), BigInt(price.num), BigInt(price.den), haircutBps))
    : v.ada;
  const warning = v.min_equity + Math.floor((v.initial_equity - v.min_equity) / 4);
  let state: VaultState = "ACTIVE";
  if (at > v.expiry) state = "EXPIRED";
  else if (eq < v.min_equity) state = "LIQUIDATION";
  else if (v.tusd === 0 && v.ada >= v.target_equity) state = "PROFIT_ELIGIBLE";
  else if (eq < v.restricted_equity) state = "RESTRICTED";
  else if (eq < warning) state = "WARNING";
  return { state, equity: eq };
}

export class Indexer {
  private readonly vaultUnitPrefix: string;
  private readonly tusdUnit: string;
  private readonly haircut: bigint;

  constructor(
    private readonly db: Db,
    private readonly chain: Chain,
    private readonly d: DeploymentRecord,
    private readonly log: (msg: string) => void = () => {},
  ) {
    this.vaultUnitPrefix = d.vault.scriptHash;
    this.tusdUnit = d.tusd.unit;
    this.haircut = BigInt(d.risk.haircutBps);
  }

  private getState(key: string): string | null {
    const row = this.db.prepare("SELECT value FROM indexer_state WHERE key = ?").get(key) as { value: string } | undefined;
    return row?.value ?? null;
  }

  private setState(key: string, value: string) {
    this.db
      .prepare("INSERT INTO indexer_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(key, value);
  }

  /** New transactions at `address`, oldest first, resuming from the stored page. */
  private async newTxs(address: string, key: string): Promise<AddressTx[]> {
    let page = Number(this.getState(`${key}:page`) ?? "1");
    const seenOnPage = Number(this.getState(`${key}:seen`) ?? "0");
    const out: AddressTx[] = [];
    let skip = seenOnPage;
    for (;;) {
      const items =
        (await this.chain.find<AddressTx[]>(`addresses/${address}/transactions?order=asc&count=100&page=${page}`)) ?? [];
      out.push(...items.slice(skip));
      if (items.length < 100) {
        this.setState(`${key}:page`, String(page));
        this.setState(`${key}:seen`, String(items.length));
        break;
      }
      page++;
      skip = 0;
    }
    return out;
  }

  /** The oracle price in force at `at` (ms). */
  priceAt(at: number): { num: number; den: number } | null {
    const row = this.db.prepare("SELECT num, den FROM prices WHERE at <= ? ORDER BY at DESC LIMIT 1").get(at) as
      | { num: number; den: number }
      | undefined;
    return row ?? null;
  }

  latestPrice() {
    return this.priceAt(Number.MAX_SAFE_INTEGER);
  }

  async syncPrices(): Promise<number> {
    const txs = await this.newTxs(this.d.oracle.address, "oracle");
    for (const t of txs) {
      const utxos = await this.chain.get<TxUtxos>(`txs/${t.tx_hash}/utxos`);
      const out = utxos.outputs.find(
        (o) => o.address === this.d.oracle.address && qty(o.amount, this.d.oracle.nftUnit) === 1n && o.inline_datum,
      );
      if (!out) continue;
      try {
        const p = decodeOracleDatum(out.inline_datum!);
        this.db
          .prepare("INSERT OR IGNORE INTO prices (tx, num, den, at) VALUES (?, ?, ?, ?)")
          .run(t.tx_hash, Number(p.priceNum), Number(p.priceDen), t.block_time * 1000);
      } catch {
        // not an oracle datum
      }
    }
    return txs.length;
  }

  async syncVaults(): Promise<number> {
    const txs = await this.newTxs(this.d.vault.address, "vault");
    for (const t of txs) {
      const utxos = await this.chain.get<TxUtxos>(`txs/${t.tx_hash}/utxos`);
      this.applyVaultTx(utxos, t.block_time * 1000);
    }
    return txs.length;
  }

  private nftNames(amount: Amount[]): string[] {
    return amount
      .filter((a) => a.unit.startsWith(this.vaultUnitPrefix) && a.unit.length > 56 && a.quantity === "1")
      .map((a) => a.unit.slice(56));
  }

  /** Record one transaction touching the vault script. Exposed for tests. */
  applyVaultTx(utxos: TxUtxos, at: number): void {
    const vaultAddr = this.d.vault.address;
    const ins = utxos.inputs.filter((i) => i.address === vaultAddr && !i.reference && !i.collateral);
    const outs = utxos.outputs.filter((o) => o.address === vaultAddr && !o.collateral);
    const names = new Set([...ins.flatMap((i) => this.nftNames(i.amount)), ...outs.flatMap((o) => this.nftNames(o.amount))]);

    tx(this.db, () => {
      for (const name of names) {
        const input = ins.find((i) => this.nftNames(i.amount).includes(name));
        const output = outs.find((o) => this.nftNames(o.amount).includes(name));
        const exists = this.db.prepare("SELECT 1 FROM vaults WHERE name = ?").get(name);
        if (!input && output && !exists) this.created(name, output, utxos.hash, at);
        else if (input && output && exists) this.traded(name, input, output, utxos.hash, at);
        else if (input && !output && exists) this.closed(name, input, utxos, at);
      }
    });
  }

  private created(name: string, output: TxOut, txHash: string, at: number) {
    if (!output.inline_datum) return;
    let datum;
    try {
      datum = decodeVaultDatum(output.inline_datum, this.d.networkId);
    } catch {
      return;
    }
    if (datum.vaultName !== name) return;
    const ada = Number(qty(output.amount, "lovelace"));
    const tusd = Number(qty(output.amount, this.tusdUnit));
    this.db
      .prepare(
        `INSERT INTO vaults (name, trader_key_hash, funder_address, funder_key_hash, initial_equity, min_equity,
          restricted_equity, target_equity, split_bps, expiry, vest_ms, created_tx, created_at, ada, tusd, lowest_equity)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        name,
        datum.trader,
        datum.funder,
        datum.funderCredential.hash,
        Number(datum.initialEquity),
        Number(datum.minEquity),
        Number(datum.restrictedEquity),
        Number(datum.targetEquity),
        Number(datum.traderSplitBps),
        datum.expiry,
        datum.payoutVestDurationMs,
        txHash,
        at,
        ada,
        tusd,
        ada,
      );
    this.event(name, txHash, "created", ada, tusd, ada, tusd, at);
    const short = `#${name.slice(0, 4).toUpperCase()}`;
    const capital = (ada / 1e6).toLocaleString("en-US");
    addAlert(this.db, {
      recipient: datum.trader,
      kind: "vault_funded",
      severity: "success",
      title: `You've been funded: vault ${short}`,
      body: `A funder locked ${capital} ADA for you to trade. The rules are now fixed on-chain.`,
      link: `/vaults/${name}`,
      dedupe: `created:${name}`,
    });
    addAlert(this.db, {
      recipient: datum.funderCredential.hash,
      kind: "vault_created",
      severity: "success",
      title: `Vault ${short} is live`,
      body: `${capital} ADA is locked under your rules. The trader can trade it but never withdraw it.`,
      link: `/vaults/${name}`,
      dedupe: `created:${name}`,
    });
  }

  private traded(name: string, input: TxIn, output: TxOut, txHash: string, at: number) {
    const v = this.vault(name);
    if (!v) return;
    const ada = Number(qty(output.amount, "lovelace"));
    const tusd = Number(qty(output.amount, this.tusdUnit));
    const adaDelta = ada - Number(qty(input.amount, "lovelace"));
    const tusdDelta = tusd - Number(qty(input.amount, this.tusdUnit));
    const price = this.priceAt(at);
    const eq = vaultState({ ...v, ada, tusd }, price, this.haircut, at).equity;
    this.db
      .prepare("UPDATE vaults SET ada = ?, tusd = ?, lowest_equity = MIN(lowest_equity, ?) WHERE name = ?")
      .run(ada, tusd, eq, name);
    this.event(name, txHash, tusdDelta > 0 ? "buy" : "sell", adaDelta, tusdDelta, ada, tusd, at);
  }

  private closed(name: string, input: TxIn, utxos: TxUtxos, at: number) {
    const v = this.vault(name);
    if (!v) return;
    const vesting = utxos.outputs.find((o) => o.address === this.d.vesting.address && !o.collateral);
    const traderPaid = vesting ? Number(qty(vesting.amount, "lovelace")) : 0;
    const funderPaid = utxos.outputs
      .filter((o) => o.address === v.funder_address && !o.collateral)
      .reduce((sum, o) => sum + Number(qty(o.amount, "lovelace")), 0);
    const afterExpiry = at > v.expiry;
    const status = afterExpiry ? "settled" : vesting ? "paid_out" : "liquidated";
    const ada = Number(qty(input.amount, "lovelace"));
    const tusd = Number(qty(input.amount, this.tusdUnit));
    this.db
      .prepare(
        "UPDATE vaults SET status = ?, closed_tx = ?, closed_at = ?, trader_paid = ?, funder_paid = ?, ada = ?, tusd = ? WHERE name = ?",
      )
      .run(status, utxos.hash, at, traderPaid, Math.min(funderPaid, ada), ada, tusd, name);
    const kind = status === "paid_out" ? "payout" : status === "liquidated" ? "liquidate" : "settle";
    this.event(name, utxos.hash, kind, -ada, -tusd, 0, 0, at);

    const short = `#${name.slice(0, 4).toUpperCase()}`;
    const fmt = (l: number) => (l / 1e6).toLocaleString("en-US", { maximumFractionDigits: 2 });
    const link = `/vaults/${name}`;
    if (status === "liquidated") {
      addAlert(this.db, { recipient: v.trader_key_hash, kind: "liquidated", severity: "critical", title: `Vault ${short} was liquidated`, body: `Equity fell below the ${fmt(v.min_equity)} ADA floor. Everything left went back to the funder.`, link, dedupe: `closed:${name}` });
      addAlert(this.db, { recipient: v.funder_key_hash, kind: "liquidated", severity: "warning", title: `Vault ${short} was liquidated`, body: `The floor was breached. ${fmt(ada)} ADA${tusd ? " and the vault's tUSD" : ""} came back to you.`, link, dedupe: `closed:${name}` });
    } else if (traderPaid > 0) {
      addAlert(this.db, { recipient: v.trader_key_hash, kind: "payout", severity: "success", title: `Payout started: ${fmt(traderPaid)} ADA`, body: `Your share from vault ${short} is vesting to you through Linear Vesting. Claim it as it unlocks.`, link: "/payouts", dedupe: `closed:${name}` });
      addAlert(this.db, { recipient: v.funder_key_hash, kind: "payout", severity: "success", title: `Vault ${short} paid out`, body: `${fmt(funderPaid)} ADA came back to you: your capital plus your share of the profit.`, link, dedupe: `closed:${name}` });
    } else {
      addAlert(this.db, { recipient: v.trader_key_hash, kind: "settled", severity: "info", title: `Vault ${short} settled`, body: "The deadline passed without a profit, so everything went back to the funder.", link, dedupe: `closed:${name}` });
      addAlert(this.db, { recipient: v.funder_key_hash, kind: "settled", severity: "info", title: `Vault ${short} settled`, body: `The deadline passed. ${fmt(funderPaid)} ADA came back to you.`, link, dedupe: `closed:${name}` });
    }
  }

  private event(name: string, txHash: string, kind: string, ada: number, tusd: number, adaAfter: number, tusdAfter: number, at: number) {
    this.db
      .prepare(
        "INSERT OR IGNORE INTO vault_events (vault_name, tx, kind, ada_delta, tusd_delta, ada_after, tusd_after, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(name, txHash, kind, ada, tusd, adaAfter, tusdAfter, at);
  }

  vault(name: string) {
    return this.db.prepare("SELECT * FROM vaults WHERE name = ?").get(name) as unknown as VaultRow | undefined;
  }

  /** Alert both parties when a live vault's state changes at the current price. */
  checkStates(at = Date.now()): void {
    const price = this.latestPrice();
    const live = this.db.prepare("SELECT * FROM vaults WHERE status = 'live'").all() as unknown as VaultRow[];
    for (const v of live) {
      const { state, equity: eq } = vaultState(v, price, this.haircut, at);
      if (eq < v.lowest_equity) this.db.prepare("UPDATE vaults SET lowest_equity = ? WHERE name = ?").run(eq, v.name);
      if (state === v.last_state) continue;
      this.db.prepare("UPDATE vaults SET last_state = ? WHERE name = ?").run(state, v.name);
      const short = `#${v.name.slice(0, 4).toUpperCase()}`;
      const link = `/vaults/${v.name}`;
      const fmt = (l: number) => (l / 1e6).toLocaleString("en-US", { maximumFractionDigits: 2 });
      const dedupe = `${state}:${v.name}:${Math.floor(at / 3600_000)}`;
      const notify = (title: string, body: string, severity: "info" | "success" | "warning" | "critical", who: "both" | "trader" = "both") => {
        addAlert(this.db, { recipient: v.trader_key_hash, kind: state.toLowerCase(), severity, title, body, link, dedupe });
        if (who === "both") addAlert(this.db, { recipient: v.funder_key_hash, kind: state.toLowerCase(), severity, title, body, link, dedupe });
      };
      if (state === "WARNING") notify(`Vault ${short} entered the warning zone`, `Equity is ${fmt(eq)} ADA, closing in on the ${fmt(v.min_equity)} ADA floor.`, "warning");
      if (state === "RESTRICTED") notify(`Vault ${short} is restricted`, `Equity is ${fmt(eq)} ADA. Only trades that reduce tUSD exposure are allowed now.`, "warning");
      if (state === "LIQUIDATION") notify(`Vault ${short} can be liquidated`, `Equity is ${fmt(eq)} ADA, below the ${fmt(v.min_equity)} ADA floor. Anyone can now return what's left to the funder.`, "critical");
      if (state === "PROFIT_ELIGIBLE") notify(`Vault ${short} hit its target`, `It holds ${fmt(v.ada)} ADA, at or above the ${fmt(v.target_equity)} ADA target. Anyone can trigger the payout.`, "success");
      if (state === "EXPIRED") notify(`Vault ${short} reached its deadline`, "Trading has stopped. Anyone can now settle it.", "info");
    }
  }

  async sync(): Promise<void> {
    const p = await this.syncPrices();
    const v = await this.syncVaults();
    this.checkStates();
    if (p || v) this.log(`indexer: ${p} oracle and ${v} vault transaction(s)`);
  }
}

export type VaultRow = {
  name: string;
  trader_key_hash: string;
  funder_address: string;
  funder_key_hash: string;
  initial_equity: number;
  min_equity: number;
  restricted_equity: number;
  target_equity: number;
  split_bps: number;
  expiry: number;
  vest_ms: number;
  created_tx: string;
  created_at: number;
  ada: number;
  tusd: number;
  lowest_equity: number;
  status: "live" | "paid_out" | "liquidated" | "settled";
  last_state: string;
  closed_tx: string | null;
  closed_at: number | null;
  trader_paid: number;
  funder_paid: number;
};

/** A trader's record, read from the indexed vault history. */
export function traderRecord(db: Db, traderKeyHash: string) {
  const vaults = db
    .prepare("SELECT * FROM vaults WHERE trader_key_hash = ? ORDER BY created_at DESC")
    .all(traderKeyHash) as unknown as VaultRow[];
  const closed = vaults.filter((v) => v.status !== "live");
  const passed = closed.filter((v) => v.trader_paid > 0).length;
  const paidOut = closed.reduce((s, v) => s + v.trader_paid, 0);
  const worst = vaults.reduce((w, v) => {
    const range = v.initial_equity;
    const used = range > 0 ? Math.max(0, (v.initial_equity - v.lowest_equity) / range) : 0;
    return Math.max(w, used);
  }, 0);
  return {
    challenges: closed.length,
    passed,
    liquidations: closed.filter((v) => v.status === "liquidated").length,
    paidOutLovelace: paidOut,
    worstDrawdownPct: Math.round(worst * 1000) / 10,
    capitalTradedLovelace: vaults.reduce((s, v) => s + v.initial_equity, 0),
    vaults: vaults.map((v) => ({
      name: v.name,
      capital: v.initial_equity,
      status: v.status,
      resultPct:
        v.status === "live"
          ? null
          : Math.round(((v.trader_paid + v.funder_paid - v.initial_equity) / v.initial_equity) * 1000) / 10,
      createdAt: v.created_at,
      closedAt: v.closed_at,
    })),
  };
}
