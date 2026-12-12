import { BlockfrostProvider, MeshWallet } from "@meshsdk/core";
import { deriveDeployment, VawltlineClient } from "vawltline-app-off-chain";

import type { ChainConfig, DeploymentRecord } from "./config.js";

// The demo oracle keeper (optional; runs only when OPERATOR_MNEMONIC is set).
//
// The deployed oracle is a mock price feed the operator updates; production
// would read Charli3 or Orcfax. The vault and pool refuse an oracle price
// older than maxOracleAgeMs (10 minutes on preprod), so while people are using
// the app the keeper re-posts the current price before it goes stale, and the
// dashboard's market simulator asks it for a new price. Updates are bounded and
// serialised: the oracle is one UTxO, so a second update waits for the first.

export const PRICE_MIN = 0.5;
export const PRICE_MAX = 10;
/** Largest relative change per update (a simulator, not a manipulation tool). */
export const MAX_STEP = 0.25;
/** Only refresh while the app was used within this window. */
const ACTIVE_WINDOW_MS = 30 * 60_000;

export type OracleState = { num: number; den: number; updatedAt: number; pending: string | null; keeper: boolean };

/** What the HTTP API needs from a keeper (stubbed in tests). */
export interface PriceKeeper {
  state(): Promise<OracleState>;
  /** Submit a new price; resolves with the tx hash once submitted. */
  setPrice(price: number): Promise<string>;
  touch(): void;
}

/** Validate a requested price against the current one. Returns an error or null. */
export function checkPrice(current: number, next: number): string | null {
  if (!Number.isFinite(next)) return "Enter a price";
  if (next < PRICE_MIN || next > PRICE_MAX) return `The demo price must be between ${PRICE_MIN} and ${PRICE_MAX} ADA per tUSD`;
  if (Math.abs(next - current) / current > MAX_STEP + 1e-9) {
    return `Move the price at most ${MAX_STEP * 100}% per update (now ${current.toFixed(2)})`;
  }
  return null;
}

const gcd = (a: bigint, b: bigint): bigint => (b === 0n ? a : gcd(b, a % b));

/** A price in ADA per tUSD as a reduced fraction with cent precision. */
export function toFraction(price: number): { num: bigint; den: bigint } {
  const num = BigInt(Math.round(price * 100));
  const g = gcd(num, 100n);
  return { num: num / g, den: 100n / g };
}

export class OracleKeeper implements PriceKeeper {
  private pending: string | null = null;
  private lastActivity = 0;

  private constructor(
    private readonly client: VawltlineClient,
    private readonly provider: BlockfrostProvider,
    private readonly wallet: MeshWallet,
    private readonly maxAgeMs: number,
    private readonly log: (m: string) => void,
  ) {}

  static async create(
    chain: ChainConfig,
    record: DeploymentRecord,
    mnemonic: string,
    log: (m: string) => void,
  ): Promise<OracleKeeper> {
    const provider = chain.headers.project_id
      ? new BlockfrostProvider(chain.headers.project_id)
      : new BlockfrostProvider(chain.baseUrl);
    const deployment = deriveDeployment({
      networkId: record.networkId,
      operator: record.operator,
      oracleSeed: record.oracle.seed,
      poolSeed: record.pool.seed,
      risk: {
        haircutBps: BigInt(record.risk.haircutBps),
        maxOracleAgeMs: record.risk.maxOracleAgeMs,
        maxValidityWidthMs: record.risk.maxValidityWidthMs,
      },
    });
    const client = new VawltlineClient(
      { provider, network: record.network as "preprod" | "preview" | "mainnet" },
      deployment,
    );
    const wallet = new MeshWallet({
      networkId: record.networkId as 0 | 1,
      fetcher: provider,
      submitter: provider,
      key: { type: "mnemonic", words: mnemonic.trim().split(/\s+/) },
    });
    await wallet.init();
    if ((await client.keyHashOf(wallet)) !== record.operator) {
      throw new Error("OPERATOR_MNEMONIC is not the deployment's operator; the keeper is off");
    }
    return new OracleKeeper(client, provider, wallet, record.risk.maxOracleAgeMs, log);
  }

  touch(): void {
    this.lastActivity = Date.now();
  }

  async state(): Promise<OracleState> {
    const p = await this.client.oraclePrice();
    return { num: Number(p.priceNum), den: Number(p.priceDen), updatedAt: p.updatedAt, pending: this.pending, keeper: true };
  }

  async setPrice(price: number): Promise<string> {
    if (this.pending) throw new KeeperBusy();
    const current = await this.state();
    const error = checkPrice(current.num / current.den, price);
    if (error) throw new RangeError(error);
    return this.submit(toFraction(price), `price ${price.toFixed(2)}`);
  }

  /** Re-post the current price when it is close to stale and the app is in use. */
  async tick(): Promise<void> {
    if (this.pending || Date.now() - this.lastActivity > ACTIVE_WINDOW_MS) return;
    const p = await this.client.oraclePrice();
    if (Date.now() - p.updatedAt < this.maxAgeMs * 0.6) return;
    await this.submit({ num: p.priceNum, den: p.priceDen }, "refresh");
  }

  private async submit(price: { num: bigint; den: bigint }, what: string): Promise<string> {
    this.pending = "building";
    try {
      const tx = await this.client.updateOraclePrice(this.wallet, price);
      await tx.sign();
      await tx.submit();
      this.pending = tx.txHash;
      this.log(`oracle: ${what} submitted ${tx.txHash}`);
      void this.confirm(tx.txHash);
      return tx.txHash;
    } catch (err) {
      this.pending = null;
      throw err;
    }
  }

  private async confirm(txHash: string): Promise<void> {
    const deadline = Date.now() + 5 * 60_000;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 5000));
      try {
        if ((await this.provider.fetchUTxOs(txHash)).length > 0) {
          this.log(`oracle: ${txHash} confirmed`);
          break;
        }
      } catch {
        // not visible yet
      }
    }
    this.pending = null;
  }
}

export class KeeperBusy extends Error {
  constructor() {
    super("A price update is already on its way to the chain. Try again in a minute.");
  }
}
