import { existsSync, readFileSync } from "node:fs";

import { config as loadDotenv } from "dotenv";

// Configuration from the environment. The shared ../.env (the cardano-init
// connection seam) gives CARDANO_NETWORK and, when a local devnet runs,
// INDEXER_URL. The backend's own gitignored .env.local holds the chain API key
// (see .env.example). Nothing here names the tool that wrote a value.

export type ChainConfig = {
  /** Base URL of a Blockfrost-compatible API, ending in /api/v0 (or the devnet's). */
  baseUrl: string;
  /** Extra headers, e.g. Blockfrost's project_id. */
  headers: Record<string, string>;
  /** Where the key came from, for the startup log (never the key). */
  source: "devnet" | "blockfrost" | "demeter";
};

export type Config = {
  network: string;
  networkId: number;
  port: number;
  dbPath: string;
  chain: ChainConfig | null;
  deploymentFile: string;
  allowedOrigins: string[];
};

export function loadConfig(envFiles = ["../.env", ".env.local", ".env"]): Config {
  for (const path of envFiles) {
    if (existsSync(path)) loadDotenv({ path, override: false });
  }
  const env = (k: string) => (process.env[k] ?? "").trim();
  const network = env("CARDANO_NETWORK") || "preprod";

  let chain: ChainConfig | null = null;
  if (env("INDEXER_URL")) {
    chain = { baseUrl: env("INDEXER_URL").replace(/\/$/, ""), headers: {}, source: "devnet" };
  } else if (env("BLOCKFROST_PROJECT_ID")) {
    chain = {
      baseUrl: `https://cardano-${network}.blockfrost.io/api/v0`,
      headers: { project_id: env("BLOCKFROST_PROJECT_ID") },
      source: "blockfrost",
    };
  } else if (env("DEMETER_API_KEY")) {
    chain = {
      baseUrl: `https://${env("DEMETER_API_KEY")}.cardano-${network}.blockfrost-m1.demeter.run/api/v0`,
      headers: {},
      source: "demeter",
    };
  }

  return {
    network,
    networkId: network === "mainnet" ? 1 : 0,
    port: Number(env("BACKEND_PORT") || 8787),
    dbPath: env("VAWLTLINE_DB") || "vawltline.db",
    chain,
    deploymentFile: env("DEPLOYMENT_FILE") || `../deployments/${network}.json`,
    allowedOrigins: (env("ALLOWED_ORIGINS") || "http://localhost:5173,http://127.0.0.1:5173")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  };
}

/** The deployment record written by the off-chain deploy script, if present. */
export function readDeployment(file: string): DeploymentRecord | null {
  if (!existsSync(file)) return null;
  return JSON.parse(readFileSync(file, "utf8")) as DeploymentRecord;
}

export type DeploymentRecord = {
  network: string;
  networkId: number;
  operator: string;
  vault: { scriptHash: string; address: string };
  oracle: { scriptHash: string; address: string; nftUnit: string; seed: { txHash: string; outputIndex: number } };
  pool: { scriptHash: string; address: string; nftUnit: string; seed: { txHash: string; outputIndex: number } };
  tusd: { policyId: string; unit: string };
  vesting: { scriptHash: string; address: string };
  risk: { haircutBps: string; maxOracleAgeMs: number; maxValidityWidthMs: number };
};
