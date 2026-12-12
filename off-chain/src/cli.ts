import { getBundledBlueprint, hasBundledBlueprint } from "./blueprint.js";
import { loadEnv } from "./node.js";

// `just dev` / `npm start`: show which Vawltline validators are bundled and
// whether the environment is ready to submit transactions.

function main(): void {
  if (!hasBundledBlueprint()) {
    console.log("No blueprint bundled.");
    console.log("Build the on-chain component first:  just -f ../on-chain/Justfile build");
    return;
  }
  const titles = getBundledBlueprint()
    .validators.map((v) => v.title)
    .filter((t) => !t.endsWith(".else"));
  console.log("Bundled Vawltline validators:");
  for (const t of titles) console.log(`  ${t}`);
  console.log("");

  const env = loadEnv();
  if (env.ok) {
    console.log(`Environment ready (${env.env.network}, ${env.env.provider.kind}).`);
  } else {
    console.log("To submit transactions, set the following (see .env.example):");
    for (const key of env.missing) console.log(`  - ${key}`);
  }
}

main();
