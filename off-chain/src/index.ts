// Library entry point: the framework-agnostic core, importable from a backend
// or a frontend.
//
//   import { VawltlineClient, deriveDeployment } from "vawltline-app-off-chain";
//
// Node-only helpers (environment, provider and wallet wiring) live behind the
// "vawltline-app-off-chain/node" subpath so they never reach a browser bundle.
export * from "./blueprint.js";
export * from "./data.js";
export * from "./math.js";
export * from "./scripts.js";
export * from "./vawltline.js";
