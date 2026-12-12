import {
  applyParamsToScript,
  type PlutusScript,
  resolveScriptHash,
  serializePlutusScript,
} from "@meshsdk/core";
import { vestingScript, vestingScriptAddress } from "@contracts-library/meshjs";

import { type Blueprint, findValidator, getBundledBlueprint, LANGUAGE_VERSION } from "./blueprint.js";
import {
  ORACLE_TOKEN_NAME,
  type OracleConfig,
  oracleConfigToData,
  type OutRef,
  POOL_TOKEN_NAME,
  type PoolConfig,
  poolConfigToData,
  TUSD_TOKEN_NAME,
  type VaultConfig,
  vaultConfigToData,
} from "./data.js";

// Parameterised Vawltline scripts and everything derived from them: hashes,
// policy ids, addresses. Pure: no network access.

/** A parameterised script with its hash and (enterprise) address. */
export type ScriptInfo = { script: PlutusScript; hash: string; address: string };

function info(code: string, networkId: number): ScriptInfo {
  const script: PlutusScript = { code, version: LANGUAGE_VERSION };
  return {
    script,
    hash: resolveScriptHash(code, LANGUAGE_VERSION),
    address: serializePlutusScript(script, undefined, networkId).address,
  };
}

export function oracleScript(cfg: OracleConfig, networkId: number, bp = getBundledBlueprint()): ScriptInfo {
  return info(applyParamsToScript(findValidator(bp, "oracle.spend"), [oracleConfigToData(cfg)]), networkId);
}

export function tusdScript(admin: string, networkId: number, bp = getBundledBlueprint()): ScriptInfo {
  return info(applyParamsToScript(findValidator(bp, "tusd.mint"), [admin]), networkId);
}

export function poolScript(cfg: PoolConfig, networkId: number, bp = getBundledBlueprint()): ScriptInfo {
  return info(applyParamsToScript(findValidator(bp, "pool.spend"), [poolConfigToData(cfg)]), networkId);
}

export function vaultScript(cfg: VaultConfig, networkId: number, bp = getBundledBlueprint()): ScriptInfo {
  return info(applyParamsToScript(findValidator(bp, "vault.spend"), [vaultConfigToData(cfg)]), networkId);
}

/** The contracts-library Linear Vesting validator, used unmodified. */
export function vestingInfo(networkId: number): ScriptInfo {
  const script = vestingScript();
  return {
    script,
    hash: resolveScriptHash(script.code, script.version),
    address: vestingScriptAddress(networkId),
  };
}

/** Risk settings fixed at deploy (vault script parameters). */
export type RiskSettings = {
  haircutBps: bigint;
  maxOracleAgeMs: number;
  maxValidityWidthMs: number;
};

export const DEFAULT_RISK: RiskSettings = {
  haircutBps: 500n,
  maxOracleAgeMs: 10 * 60 * 1000,
  maxValidityWidthMs: 10 * 60 * 1000,
};

/** Every script of one Vawltline deployment, with its parameters. */
export type Deployment = {
  networkId: number;
  /** Key hash of the oracle operator, pool operator and tUSD admin. */
  operator: string;
  oracle: ScriptInfo & { config: OracleConfig; unit: string };
  tusd: ScriptInfo & { admin: string; unit: string };
  pool: ScriptInfo & { config: PoolConfig; unit: string };
  vault: ScriptInfo & { config: VaultConfig };
  vesting: ScriptInfo;
};

/**
 * Derive a whole deployment from the operator key and the two seed UTxOs that
 * make the oracle and pool NFTs one-shot.
 */
export function deriveDeployment(input: {
  networkId: number;
  operator: string;
  oracleSeed: OutRef;
  poolSeed: OutRef;
  risk?: RiskSettings;
  blueprint?: Blueprint;
}): Deployment {
  const { networkId, operator } = input;
  const bp = input.blueprint ?? getBundledBlueprint();
  const risk = input.risk ?? DEFAULT_RISK;

  const oracleConfig: OracleConfig = { operator, seed: input.oracleSeed };
  const oracle = oracleScript(oracleConfig, networkId, bp);
  const tusd = tusdScript(operator, networkId, bp);

  const poolConfig: PoolConfig = {
    operator,
    seed: input.poolSeed,
    oraclePolicy: oracle.hash,
    oracleName: ORACLE_TOKEN_NAME,
    tusdPolicy: tusd.hash,
    tusdName: TUSD_TOKEN_NAME,
    maxOracleAgeMs: risk.maxOracleAgeMs,
  };
  const pool = poolScript(poolConfig, networkId, bp);
  const vesting = vestingInfo(networkId);

  const vaultConfig: VaultConfig = {
    oraclePolicy: oracle.hash,
    oracleName: ORACLE_TOKEN_NAME,
    poolPolicy: pool.hash,
    poolName: POOL_TOKEN_NAME,
    tusdPolicy: tusd.hash,
    tusdName: TUSD_TOKEN_NAME,
    vestingScriptHash: vesting.hash,
    haircutBps: risk.haircutBps,
    maxOracleAgeMs: risk.maxOracleAgeMs,
    maxValidityWidthMs: risk.maxValidityWidthMs,
  };

  return {
    networkId,
    operator,
    oracle: { ...oracle, config: oracleConfig, unit: oracle.hash + ORACLE_TOKEN_NAME },
    tusd: { ...tusd, admin: operator, unit: tusd.hash + TUSD_TOKEN_NAME },
    pool: { ...pool, config: poolConfig, unit: pool.hash + POOL_TOKEN_NAME },
    vault: { ...vaultScript(vaultConfig, networkId, bp), config: vaultConfig },
    vesting,
  };
}

/** The hashes and addresses of a deployment, as written to deployments/*.json. */
export function deploymentSummary(d: Deployment) {
  return {
    networkId: d.networkId,
    operator: d.operator,
    vault: { scriptHash: d.vault.hash, address: d.vault.address, nftPolicyId: d.vault.hash },
    oracle: {
      scriptHash: d.oracle.hash,
      address: d.oracle.address,
      nftPolicyId: d.oracle.hash,
      nftUnit: d.oracle.unit,
      seed: d.oracle.config.seed,
    },
    pool: {
      scriptHash: d.pool.hash,
      address: d.pool.address,
      nftPolicyId: d.pool.hash,
      nftUnit: d.pool.unit,
      seed: d.pool.config.seed,
    },
    tusd: { policyId: d.tusd.hash, unit: d.tusd.unit },
    vesting: { scriptHash: d.vesting.hash, address: d.vesting.address, source: "@contracts-library/meshjs 0.2.0" },
    risk: {
      haircutBps: d.vault.config.haircutBps.toString(),
      maxOracleAgeMs: d.vault.config.maxOracleAgeMs,
      maxValidityWidthMs: d.vault.config.maxValidityWidthMs,
    },
  };
}
