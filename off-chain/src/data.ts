import {
  type Data,
  deserializeDatum,
  mConStr0,
  mConStr1,
  mConStr2,
  mConStr3,
  serializeAddressObj,
  stringToHex,
} from "@meshsdk/core";
import { blake2b } from "@meshsdk/core-cst";
import { addressToData, credentialToData, type Credential, type VestingDatum } from "@contracts-library/meshjs";

// Plutus Data encodings of the on-chain types (on-chain/lib/vawltline/types.ak).
// Aiken encodes a record as `Constr 0 [fields in declaration order]` and the
// n-th constructor of a sum type as `Constr n [fields]`. Keep this file in step
// with types.ak.

export type { Credential };

/** Hex asset names of the fixed-name tokens. */
export const ORACLE_TOKEN_NAME = stringToHex("ORACLE");
export const POOL_TOKEN_NAME = stringToHex("POOL");
export const TUSD_TOKEN_NAME = stringToHex("tUSD");

/** A UTxO reference. */
export type OutRef = { txHash: string; outputIndex: number };

export const outRefToData = (r: OutRef): Data => mConStr0([r.txHash, r.outputIndex]);

/**
 * The vault NFT name for a seed UTxO, as on-chain `vault_token_name`:
 * blake2b_256(seed_tx_id ++ seed_index as 2 big-endian bytes).
 */
export function vaultTokenName(seed: OutRef): string {
  if (!Number.isInteger(seed.outputIndex) || seed.outputIndex < 0 || seed.outputIndex > 0xffff) {
    throw new Error(`Seed output index out of range: ${seed.outputIndex}`);
  }
  const index = seed.outputIndex.toString(16).padStart(4, "0");
  return blake2b.hash((seed.txHash + index) as never, 32) as unknown as string;
}

// ------------------------------- ORACLE --------------------------------------

export type OracleConfig = { operator: string; seed: OutRef };

export const oracleConfigToData = (c: OracleConfig): Data =>
  mConStr0([c.operator, outRefToData(c.seed)]);

/** Price = priceNum / priceDen lovelace per 1 base unit of tUSD. */
export type OracleDatum = { priceNum: bigint; priceDen: bigint; updatedAt: number };

export const oracleDatumToData = (d: OracleDatum): Data =>
  mConStr0([d.priceNum, d.priceDen, d.updatedAt]);

// -------------------------------- POOL ---------------------------------------

export type PoolConfig = {
  operator: string;
  seed: OutRef;
  oraclePolicy: string;
  oracleName: string;
  tusdPolicy: string;
  tusdName: string;
  maxOracleAgeMs: number;
};

export const poolConfigToData = (c: PoolConfig): Data =>
  mConStr0([
    c.operator,
    outRefToData(c.seed),
    c.oraclePolicy,
    c.oracleName,
    c.tusdPolicy,
    c.tusdName,
    c.maxOracleAgeMs,
  ]);

/** The pool's inline datum. It carries no information; it must stay the same. */
export const POOL_DATUM: Data = mConStr0([]);

// -------------------------------- VAULT --------------------------------------

export type VaultConfig = {
  oraclePolicy: string;
  oracleName: string;
  poolPolicy: string;
  poolName: string;
  tusdPolicy: string;
  tusdName: string;
  vestingScriptHash: string;
  haircutBps: bigint;
  maxOracleAgeMs: number;
  maxValidityWidthMs: number;
};

export const vaultConfigToData = (c: VaultConfig): Data =>
  mConStr0([
    c.oraclePolicy,
    c.oracleName,
    c.poolPolicy,
    c.poolName,
    c.tusdPolicy,
    c.tusdName,
    c.vestingScriptHash,
    c.haircutBps,
    c.maxOracleAgeMs,
    c.maxValidityWidthMs,
  ]);

export type VaultDatum = {
  /** Bech32 address paid on liquidation / payout. */
  funder: string;
  funderCredential: Credential;
  /** Trader's verification key hash. */
  trader: string;
  initialEquity: bigint;
  minEquity: bigint;
  restrictedEquity: bigint;
  targetEquity: bigint;
  traderSplitBps: bigint;
  expiry: number;
  payoutVestDurationMs: number;
  payoutRecoveryDelayMs: number;
  vaultName: string;
};

export const vaultDatumToData = (d: VaultDatum): Data =>
  mConStr0([
    addressToData(d.funder),
    credentialToData(d.funderCredential),
    d.trader,
    d.initialEquity,
    d.minEquity,
    d.restrictedEquity,
    d.targetEquity,
    d.traderSplitBps,
    d.expiry,
    d.payoutVestDurationMs,
    d.payoutRecoveryDelayMs,
    d.vaultName,
  ]);

// Redeemers.
export const Trade = (): Data => mConStr0([]);
export const Payout = (): Data => mConStr1([]);
export const LiquidateBreach = (): Data => mConStr2([]);
export const SettleExpired = (): Data => mConStr3([]);
export const CreateVault = (seed: OutRef): Data => mConStr0([outRefToData(seed)]);
export const BurnVault = (): Data => mConStr1([]);
export const OracleUpdate = (): Data => mConStr0([]);
export const Swap = (): Data => mConStr0([]);
export const ManageLiquidity = (): Data => mConStr1([]);
/** Redeemer for the oracle, pool and tUSD mint handlers (ignored on-chain). */
export const UnitRedeemer = (): Data => mConStr0([]);

// ------------------------------ DECODING -------------------------------------

// deserializeDatum gives constructor indices as bigints.
type Json = { constructor?: number | bigint; fields?: Json[]; int?: number | bigint; bytes?: string; list?: Json[] };

const int = (j: Json): bigint => BigInt(j.int as number | bigint);
const bytes = (j: Json): string => j.bytes as string;

function constr(cbor: string, expectedFields: number): Json[] {
  const json = deserializeDatum<Json>(cbor);
  if (Number(json.constructor) !== 0 || json.fields?.length !== expectedFields) {
    throw new Error("Unexpected datum shape");
  }
  return json.fields;
}

export function decodeOracleDatum(cbor: string): OracleDatum {
  const [num, den, at] = constr(cbor, 3);
  return { priceNum: int(num), priceDen: int(den), updatedAt: Number(int(at)) };
}

export function decodeVaultDatum(cbor: string, networkId: number): VaultDatum {
  const f = constr(cbor, 12);
  const cred = f[1];
  return {
    funder: serializeAddressObj(f[0] as never, networkId),
    funderCredential: {
      kind: Number(cred.constructor) === 0 ? "key" : "script",
      hash: bytes(cred.fields![0]),
    },
    trader: bytes(f[2]),
    initialEquity: int(f[3]),
    minEquity: int(f[4]),
    restrictedEquity: int(f[5]),
    targetEquity: int(f[6]),
    traderSplitBps: int(f[7]),
    expiry: Number(int(f[8])),
    payoutVestDurationMs: Number(int(f[9])),
    payoutRecoveryDelayMs: Number(int(f[10])),
    vaultName: bytes(f[11]),
  };
}

/** Decode a contracts-library Linear Vesting datum (vesting/types.ak). */
export function decodeVestingDatum(cbor: string): VestingDatum {
  const f = constr(cbor, 6);
  const cred = (c: Json): Credential => ({ kind: Number(c.constructor) === 0 ? "key" : "script", hash: bytes(c.fields![0]) });
  return {
    beneficiary: cred(f[0]),
    locker: cred(f[1]),
    vesting: (f[2].list ?? []).map((a) => {
      const [policyId, assetName, total] = a.fields!;
      return { policyId: bytes(policyId), assetName: bytes(assetName), total: int(total) };
    }),
    startTime: Number(int(f[3])),
    endTime: Number(int(f[4])),
    recoveryTime: Number(int(f[5])),
  };
}
