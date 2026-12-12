import { fileURLToPath } from "node:url";

import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { nodePolyfills } from "vite-plugin-node-polyfills";
import wasm from "vite-plugin-wasm";

// The app talks to the Vawltline API (backend/) under /api, which also proxies
// chain reads and submits so no API key reaches the browser.
const api = process.env.VAWLTLINE_API ?? "http://127.0.0.1:8787";

export default defineConfig({
  plugins: [react(), wasm(), nodePolyfills({ include: ["buffer", "crypto", "stream", "util", "process"], globals: { Buffer: true, process: true } })],
  server: { port: 5173, proxy: { "/api": { target: api, changeOrigin: true } } },
  preview: { port: 5173, proxy: { "/api": { target: api, changeOrigin: true } } },
  build: { target: "es2022", chunkSizeWarningLimit: 8000 },
  optimizeDeps: { esbuildOptions: { target: "es2022" } },
  resolve: {
    // The off-chain package is linked from ../off-chain: resolve its MeshJS
    // dependencies from this app, so there is one copy and the polyfills apply.
    dedupe: ["react", "react-dom", "@meshsdk/core", "@meshsdk/core-cst", "@contracts-library/meshjs"],
    alias: Object.fromEntries(
      ["buffer", "global", "process"].map((s) => [
        `vite-plugin-node-polyfills/shims/${s}`,
        fileURLToPath(new URL(`./node_modules/vite-plugin-node-polyfills/shims/${s}`, import.meta.url)),
      ]),
    ),
  },
});
