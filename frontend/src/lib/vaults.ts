import { equity, type OracleDatum, type Vault, type VaultStatus, type VawltlineClient } from "vawltline-app-off-chain";

import { api, type IndexedVault, type VaultEvent } from "./api";
import type { Tone } from "../components/ui";

// Vault state for display, computed with the client's on-chain maths.

export const STATE_LABEL: Record<VaultStatus, string> = {
  ACTIVE: "Active",
  WARNING: "Warning",
  RESTRICTED: "Restricted",
  LIQUIDATION: "Liquidation",
  PROFIT_ELIGIBLE: "Profit eligible",
  EXPIRED: "Expired",
  SETTLED: "Settled",
};

export const STATE_TONE: Record<VaultStatus, Tone> = {
  ACTIVE: "green",
  WARNING: "amber",
  RESTRICTED: "amber",
  LIQUIDATION: "red",
  PROFIT_ELIGIBLE: "green",
  EXPIRED: "gray",
  SETTLED: "gray",
};

export const CLOSED_LABEL: Record<string, string> = {
  paid_out: "Paid out",
  liquidated: "Liquidated",
  settled: "Settled",
};

/** The UI warning line: a quarter of the way from the floor to the starting capital. */
export const warningLevel = (initial: number, min: number) => min + Math.floor((initial - min) / 4);

export type Levels = { floor: number; restricted: number; warning: number; start: number; target: number };

export function levels(v: Vault): Levels {
  const d = v.datum;
  return {
    floor: Number(d.minEquity),
    restricted: Number(d.restrictedEquity),
    warning: warningLevel(Number(d.initialEquity), Number(d.minEquity)),
    start: Number(d.initialEquity),
    target: Number(d.targetEquity),
  };
}

export type LiveVault = { vault: Vault; equity: number; status: VaultStatus; role: "trader" | "funder" | "viewer" };

export function roleOf(v: Vault, keyHash: string | null | undefined): LiveVault["role"] {
  if (!keyHash) return "viewer";
  if (v.datum.trader === keyHash) return "trader";
  if (v.datum.funderCredential.hash === keyHash) return "funder";
  return "viewer";
}

export function live(client: VawltlineClient, v: Vault, price: OracleDatum, keyHash?: string | null): LiveVault {
  const { equity, status } = client.vaultStatus(v, price);
  return { vault: v, equity: Number(equity), status, role: roleOf(v, keyHash) };
}

/** The live vaults where `keyHash` is the trader or the funder. */
export async function myLiveVaults(client: VawltlineClient, keyHash: string): Promise<LiveVault[]> {
  const [vaults, price] = await Promise.all([client.listVaults(), client.oraclePrice()]);
  return vaults.map((v) => live(client, v, price, keyHash)).filter((l) => l.role !== "viewer");
}

/** Closed vaults (indexed history) where `keyHash` took part. */
export async function myClosedVaults(keyHash: string): Promise<(IndexedVault & { role: "trader" | "funder" })[]> {
  const [asTrader, asFunder] = await Promise.all([
    api<IndexedVault[]>(`/vaults?trader=${keyHash}`).catch(() => []),
    api<IndexedVault[]>(`/vaults?funder=${keyHash}`).catch(() => []),
  ]);
  return [
    ...asTrader.map((v) => ({ ...v, role: "trader" as const })),
    ...asFunder.map((v) => ({ ...v, role: "funder" as const })),
  ].filter((v) => v.status !== "live");
}

export async function vaultHistory(name: string): Promise<{ vault: IndexedVault; events: VaultEvent[] } | null> {
  try {
    return await api<{ vault: IndexedVault; events: VaultEvent[] }>(`/vaults/${name}`);
  } catch {
    return null;
  }
}

/** Price as "2.10 ADA" per whole tUSD (both have 6 decimals). */
export const priceText = (p: OracleDatum) =>
  (Number(p.priceNum) / Number(p.priceDen)).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4 });

export const priceAgeMs = (p: OracleDatum) => Date.now() - p.updatedAt;

// ------------------------------ TRADE PREVIEW --------------------------------

const gcd = (a: bigint, b: bigint): bigint => (b === 0n ? a : gcd(b, a % b));

/**
 * tUSD units whose price is a whole number of lovelace (the vault and pool
 * both require an exact trade), rounded down.
 */
export function snapTusd(q: bigint, p: OracleDatum): bigint {
  const step = p.priceDen / gcd(p.priceNum, p.priceDen);
  return (q / step) * step;
}

export type TradePreview = {
  /** tUSD units moved into the vault (+) or out of it (−). */
  tusdDelta: bigint;
  lovelace: bigint;
  adaAfter: bigint;
  tusdAfter: bigint;
  equityAfter: bigint;
  /** null when the trade is within the rules; otherwise why the vault would refuse it. */
  problem: string | null;
};

/**
 * What a trade does, checked against the vault's Trade rules (spec/vault.md)
 * before anything is built. The validators still decide: the transaction
 * modal builds it, which runs them.
 */
export function previewTrade(
  v: Vault,
  p: OracleDatum,
  haircutBps: bigint,
  maxOracleAgeMs: number,
  pool: { ada: bigint; tusd: bigint },
  side: "buy" | "sell",
  /** ADA (lovelace) to spend when buying; tUSD units when selling. */
  amount: bigint,
): TradePreview {
  const q = side === "buy" ? snapTusd((amount * p.priceDen) / p.priceNum, p) : snapTusd(amount, p);
  const lovelace = (q * p.priceNum) / p.priceDen;
  const tusdDelta = side === "buy" ? q : -q;
  const adaAfter = side === "buy" ? v.ada - lovelace : v.ada + lovelace;
  const tusdAfter = v.tusd + tusdDelta;
  const eqIn = equity(v.ada, v.tusd, p.priceNum, p.priceDen, haircutBps);
  const equityAfter = equity(adaAfter, tusdAfter < 0n ? 0n : tusdAfter, p.priceNum, p.priceDen, haircutBps);
  const d = v.datum;
  let problem: string | null = null;
  if (q <= 0n) problem = "Enter an amount.";
  else if (Date.now() > d.expiry) problem = "The deadline has passed. Trading is closed.";
  else if (Date.now() - p.updatedAt > maxOracleAgeMs - 60_000)
    problem = "The oracle price is too old. The vault refuses trades until it's updated.";
  else if (side === "sell" && q > v.tusd) problem = "The vault doesn't hold that much tUSD.";
  else if (side === "buy" && adaAfter < 2_000_000n) problem = "The vault must keep at least 2 ADA.";
  else if (side === "buy" && eqIn < d.restrictedEquity) problem = "Restricted: the vault only accepts trades that sell tUSD.";
  else if (equityAfter < d.minEquity) problem = `Equity after would be below the ${(Number(d.minEquity) / 1e6).toLocaleString("en-US")} ADA floor.`;
  else if (side === "buy" && q > pool.tusd) problem = "The pool doesn't have that much tUSD right now.";
  else if (side === "sell" && lovelace > pool.ada - 2_000_000n) problem = "The pool doesn't have that much ADA right now.";
  return { tusdDelta, lovelace, adaAfter, tusdAfter, equityAfter, problem };
}
