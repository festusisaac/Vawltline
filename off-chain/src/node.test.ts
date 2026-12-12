import { afterEach, describe, expect, it } from "vitest";

import { loadEnv } from "./node.js";

// Provider selection from the environment: a local devnet wins, then the
// first public-network key set.

const KEYS = [
  "CARDANO_NETWORK",
  "INDEXER_URL",
  "YACI_ADMIN_URL",
  "BLOCKFROST_PROJECT_ID",
  "KOIOS_API_KEY",
  "DEMETER_API_KEY",
  "MNEMONIC",
];
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));

function setEnv(values: Record<string, string>) {
  for (const k of KEYS) delete process.env[k];
  Object.assign(process.env, { MNEMONIC: "test words", ...values });
}

afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe("loadEnv provider selection", () => {
  it("uses the local devnet when INDEXER_URL is set", () => {
    setEnv({ INDEXER_URL: "http://localhost:8080/api/v1", BLOCKFROST_PROJECT_ID: "preprodX" });
    const r = loadEnv([]);
    expect(r.ok && r.env.provider.kind).toBe("yaci");
  });

  it("prefers a Blockfrost project ID on a public network", () => {
    setEnv({ CARDANO_NETWORK: "preprod", BLOCKFROST_PROJECT_ID: "preprodX", KOIOS_API_KEY: "k" });
    const r = loadEnv([]);
    expect(r.ok && r.env.provider).toEqual({ kind: "blockfrost-project", projectId: "preprodX" });
    expect(r.ok && r.env.networkId).toBe(0);
  });

  it("falls back to Koios, then Demeter", () => {
    setEnv({ CARDANO_NETWORK: "preprod", KOIOS_API_KEY: "k" });
    const koios = loadEnv([]);
    expect(koios.ok && koios.env.provider).toEqual({ kind: "koios", network: "preprod", apiKey: "k" });

    setEnv({ CARDANO_NETWORK: "preprod", DEMETER_API_KEY: "d" });
    const demeter = loadEnv([]);
    expect(demeter.ok && demeter.env.provider.kind).toBe("blockfrost");
  });

  it("reports the missing key and mnemonic", () => {
    setEnv({ CARDANO_NETWORK: "preprod", MNEMONIC: "" });
    const r = loadEnv([]);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.missing.length).toBe(2);
  });
});
