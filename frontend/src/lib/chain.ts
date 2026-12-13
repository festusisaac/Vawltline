import { BlockfrostProvider } from "@meshsdk/core";
import { type Deployment, deriveDeployment, VawltlineClient } from "vawltline-app-off-chain";

import { api, type AppConfig, type DeploymentRecord } from "./api";

// One VawltlineClient for the app. It reads the chain through the backend's
// proxy (/api/chain, Blockfrost-compatible), so no API key is in the browser,
// and derives every script from the deployment record the backend serves
// (deployments/<network>.json) and the bundled blueprint.

let ready: Promise<{ client: VawltlineClient; config: AppConfig; record: DeploymentRecord }> | null = null;

export function deploymentFromRecord(r: DeploymentRecord): Deployment {
  return deriveDeployment({
    networkId: r.networkId,
    operator: r.operator,
    oracleSeed: r.oracle.seed,
    poolSeed: r.pool.seed,
    risk: {
      haircutBps: BigInt(r.risk.haircutBps),
      maxOracleAgeMs: r.risk.maxOracleAgeMs,
      maxValidityWidthMs: r.risk.maxValidityWidthMs,
    },
  });
}

export function chain() {
  ready ??= (async () => {
    const config = await api<AppConfig>("/config");
    if (!config.deployment) throw new Error("No deployment is configured on the server.");
    if (!config.chainProxy) throw new Error("The server has no chain connection configured.");
    const provider = new BlockfrostProvider(`${window.location.origin}${config.chainProxy}`);
    const client = new VawltlineClient(
      { provider, network: config.network as "preprod" | "preview" | "mainnet" },
      deploymentFromRecord(config.deployment),
    );
    // Cross-check: the scripts derived here must be the deployed ones.
    if (client.deployment!.vault.hash !== config.deployment.vault.scriptHash) {
      throw new Error("This app's contracts don't match the deployment. Rebuild the app from the same commit.");
    }
    return { client, config, record: config.deployment };
  })();
  ready.catch(() => {
    ready = null;
  });
  return ready;
}

/** Wait until a transaction's outputs are visible through the provider. */
export async function waitForTx(client: VawltlineClient, txHash: string, timeoutMs = 240_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if ((await client.provider.fetchUTxOs(txHash)).length > 0) return;
    } catch {
      // not on-chain yet
    }
    await new Promise((r) => setTimeout(r, 4000));
  }
  throw new Error("The transaction was submitted but hasn't appeared on-chain yet. It may still land; check the explorer.");
}

/** Reject with `message` if `p` hasn't settled within `ms`. */
export function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(message)), ms);
    p.then(
      (x) => (clearTimeout(t), resolve(x)),
      (e) => (clearTimeout(t), reject(e)),
    );
  });
}
