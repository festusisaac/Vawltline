import { serve } from "@hono/node-server";

import { createApp, linkFundedApplications } from "./app.js";
import { Chain } from "./chain.js";
import { loadConfig, readDeployment } from "./config.js";
import { openDb } from "./db.js";
import { Indexer } from "./indexer.js";
import { OracleKeeper } from "./oracle.js";

// `just -f backend/Justfile dev`: the Vawltline API on BACKEND_PORT (8787).

const config = loadConfig();
const db = openDb(config.dbPath);
const deployment = readDeployment(config.deploymentFile);
const chain = config.chain ? new Chain(config.chain) : null;

// Optional demo price keeper: needs the operator's key (backend/.env.local).
const operatorMnemonic = (process.env.OPERATOR_MNEMONIC ?? "").trim();
const keeper =
  chain && deployment && operatorMnemonic
    ? await OracleKeeper.create(chain.config, deployment, operatorMnemonic, (m) => console.log(m)).catch((err) => {
        console.error(`oracle keeper: ${err instanceof Error ? err.message : err}`);
        return null;
      })
    : null;

const app = createApp({ db, config, deployment, chain, keeper });
serve({ fetch: app.fetch, port: config.port, hostname: "127.0.0.1" }, ({ port }) => {
  console.log(`Vawltline API on http://127.0.0.1:${port} (${config.network})`);
  console.log(chain ? `Chain: ${config.chain!.source} (key kept server-side)` : "Chain: none (set a key in backend/.env.local)");
  console.log(keeper ? "Oracle keeper: on (demo price feed)" : "Oracle keeper: off (set OPERATOR_MNEMONIC to keep the demo price fresh)");
  console.log(deployment ? `Deployment: ${config.deploymentFile}` : `Deployment: none at ${config.deploymentFile}`);
});

if (chain && deployment) {
  const indexer = new Indexer(db, chain, deployment, (m) => console.log(m));
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await indexer.sync();
      const linked = linkFundedApplications(db);
      if (linked) console.log(`indexer: ${linked} application(s) marked funded`);
    } catch (err) {
      console.error("indexer:", err instanceof Error ? err.message : err);
    } finally {
      running = false;
    }
  };
  void tick();
  setInterval(tick, 20_000);
}

if (keeper) {
  setInterval(() => {
    keeper.tick().catch((err) => console.error("oracle keeper:", err instanceof Error ? err.message : err));
  }, 60_000);
}
