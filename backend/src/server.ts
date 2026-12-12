import { serve } from "@hono/node-server";

import { createApp, linkFundedApplications } from "./app.js";
import { Chain } from "./chain.js";
import { loadConfig, readDeployment } from "./config.js";
import { openDb } from "./db.js";
import { Indexer } from "./indexer.js";

// `just -f backend/Justfile dev`: the Vawltline API on BACKEND_PORT (8787).

const config = loadConfig();
const db = openDb(config.dbPath);
const deployment = readDeployment(config.deploymentFile);
const chain = config.chain ? new Chain(config.chain) : null;

const app = createApp({ db, config, deployment, chain });
serve({ fetch: app.fetch, port: config.port, hostname: "127.0.0.1" }, ({ port }) => {
  console.log(`Vawltline API on http://127.0.0.1:${port} (${config.network})`);
  console.log(chain ? `Chain: ${config.chain!.source} (key kept server-side)` : "Chain: none (set a key in backend/.env.local)");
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
