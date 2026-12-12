// Deploy Vawltline's shared scripts to preprod: the mock oracle (price 2/1),
// tUSD, and the swap pool with starting liquidity. Writes every script
// address, script hash and policy ID to ../deployments/preprod.json.
//
//   just -f off-chain/Justfile deploy-preprod
//
// Needs, in off-chain/.env.local: MNEMONIC (the operator wallet, funded with
// test ADA) and a preprod key (BLOCKFROST_PROJECT_ID, KOIOS_API_KEY or
// DEMETER_API_KEY). Safe to re-run: the seed UTxOs are recorded before
// anything is submitted, and steps already on-chain are skipped.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { type BuiltTx, output } from "@meshsdk/core";

import { createProvider, loadEnv, resolveNetwork } from "../src/node.js";
import { deploymentSummary, deriveDeployment, DEFAULT_RISK } from "../src/scripts.js";
import { VawltlineClient } from "../src/vawltline.js";

const OUT = "../deployments/preprod.json";
const ADA = 1_000_000n;
const ORACLE_PRICE = { num: 2n, den: 1n };
const POOL_LIQUIDITY = { lovelace: 2_000n * ADA, tusd: 1_000_000_000n };

type State = ReturnType<typeof deploymentSummary> & {
  network: "preprod";
  txs: Partial<Record<"split" | "oracle" | "tusd" | "pool", string>>;
};

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const save = (s: State) => {
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, JSON.stringify(s, null, 2) + "\n");
};

async function main() {
  const loaded = loadEnv();
  if (!loaded.ok) throw new Error(`Missing configuration: ${loaded.missing.join(", ")}`);
  const env = loaded.env;
  if (env.network !== "preprod" || env.provider.kind === "yaci") {
    throw new Error("Set CARDANO_NETWORK=preprod in ../.env, with no local devnet (INDEXER_URL blank)");
  }

  const provider = createProvider(env.provider);
  const { MeshWallet } = await import("@meshsdk/core");
  const wallet = new MeshWallet({
    networkId: 0,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words: env.mnemonic },
  });
  await wallet.init();
  const address = await wallet.getChangeAddress();
  const client = new VawltlineClient({ provider, network: await resolveNetwork(env, provider) });

  async function send(name: keyof State["txs"], tx: BuiltTx, state?: State) {
    await tx.sign();
    await tx.submit();
    console.log(`  ${name}: submitted ${tx.txHash}`);
    if (state) {
      state.txs[name] = tx.txHash;
      save(state);
    }
    for (let i = 0; i < 120; i++) {
      try {
        if ((await provider.fetchUTxOs(tx.txHash)).length > 0) {
          console.log(`  ${name}: confirmed`);
          return;
        }
      } catch {
        // not on-chain yet
      }
      await wait(5000);
    }
    throw new Error(`${name} (${tx.txHash}) not confirmed after 10 minutes; re-run to resume`);
  }

  let state: State;
  if (existsSync(OUT)) {
    state = JSON.parse(readFileSync(OUT, "utf8")) as State;
    console.log(`Resuming the deployment in ${OUT}`);
    client.deployment = deriveDeployment({
      networkId: 0,
      operator: state.operator,
      oracleSeed: state.oracle.seed,
      poolSeed: state.pool.seed,
      risk: {
        haircutBps: BigInt(state.risk.haircutBps),
        maxOracleAgeMs: state.risk.maxOracleAgeMs,
        maxValidityWidthMs: state.risk.maxValidityWidthMs,
      },
    });
  } else {
    // Seeds and fees come from small ADA-only UTxOs, kept apart from the rest.
    const utxos = await provider.fetchAddressUTxOs(address);
    const pureAda = utxos.filter((u) => u.output.amount.every((a) => a.unit === "lovelace"));
    if (pureAda.length < 3) {
      console.log("Splitting the operator's funds into seed UTxOs");
      const split = await client.builder.build(
        [1, 2, 3].map(() => output({ address, value: { lovelace: 20n * ADA } })),
        { payer: wallet },
      );
      await send("split", split);
    }
    const d = await client.planDeployment(wallet, DEFAULT_RISK);
    state = { network: "preprod", ...deploymentSummary(d), txs: {} };
    save(state); // record the seeds before they are spent
    console.log(`Planned the deployment; seeds recorded in ${OUT}`);
  }

  const onChain = async (find: () => Promise<unknown>) => {
    try {
      await find();
      return true;
    } catch {
      return false;
    }
  };

  if (await onChain(() => client.oracleUtxo())) console.log("Oracle: already deployed");
  else {
    console.log("Oracle: deploying at price 2/1");
    await send("oracle", await client.deployOracle(wallet, ORACLE_PRICE), state);
  }

  const poolDeployed = await onChain(() => client.poolUtxo());
  if (poolDeployed || state.txs.tusd) console.log("tUSD: already minted");
  else {
    console.log("tUSD: minting the pool's liquidity");
    await send("tusd", await client.mintTusd(wallet, POOL_LIQUIDITY.tusd), state);
  }

  if (poolDeployed) console.log("Pool: already deployed");
  else {
    console.log("Pool: deploying with 2,000 ADA and 1,000,000,000 tUSD units");
    await send("pool", await client.deployPool(wallet, POOL_LIQUIDITY), state);
  }

  console.log(`\nDeployed. Addresses, hashes and policy IDs: ${OUT}`);
  console.log(JSON.stringify({ vault: state.vault, oracle: state.oracle.scriptHash, pool: state.pool.scriptHash, tusd: state.tusd.policyId }, null, 2));
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
