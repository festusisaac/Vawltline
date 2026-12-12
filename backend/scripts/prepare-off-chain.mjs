// The backend imports the off-chain package (`vawltline-app-off-chain`, a
// file: dependency). Make sure it is built, so the backend works standalone.
import { existsSync } from "node:fs";
import { execSync } from "node:child_process";

if (!existsSync("../off-chain/dist/index.js") || !existsSync("../off-chain/node_modules")) {
  console.log("Building the off-chain package for the backend ...");
  execSync("npm install --no-fund --no-audit --loglevel=error", { cwd: "../off-chain", stdio: "inherit" });
  execSync("npm run build", { cwd: "../off-chain", stdio: "inherit" });
}
