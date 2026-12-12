import { MeshWallet } from "@meshsdk/core";
import { beforeEach, describe, expect, it } from "vitest";

import { createApp, linkFundedApplications } from "./app.js";
import { proxyAllowed } from "./chain.js";
import { type Db, openDb } from "./db.js";
import { checkPrice, KeeperBusy, type OracleState, type PriceKeeper, toFraction } from "./oracle.js";

const config = { network: "preprod", networkId: 0, allowedOrigins: ["http://localhost:5173"] };

async function newWallet() {
  const brewed = MeshWallet.brew();
  const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
  const wallet = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words } });
  await wallet.init();
  return { wallet, address: await wallet.getChangeAddress() };
}

describe("Vawltline API", () => {
  let db: Db;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    db = openDb();
    app = createApp({ db, config, deployment: null, chain: null });
  });

  const call = async (method: string, path: string, opts: { token?: string; body?: unknown } = {}) => {
    const res = await app.request(path, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
      },
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });
    return { status: res.status, json: (await res.json()) as any };
  };

  async function signIn() {
    const { wallet, address } = await newWallet();
    const { json } = await call("POST", "/api/auth/nonce", { body: { address } });
    const sig = await wallet.signData(json.nonce, address);
    const verified = await call("POST", "/api/auth/verify", { body: { address, ...sig } });
    expect(verified.status).toBe(200);
    return { address, token: verified.json.token as string };
  }

  it("signs in with a CIP-8 signature over a one-time nonce", async () => {
    const { token, address } = await signIn();
    const me = await call("GET", "/api/me", { token });
    expect(me.json.address).toBe(address);
    expect(me.json.keyHash).toMatch(/^[0-9a-f]{56}$/);
  });

  it("rejects a signature from another wallet and a reused nonce", async () => {
    const victim = await newWallet();
    const attacker = await newWallet();
    const { json } = await call("POST", "/api/auth/nonce", { body: { address: victim.address } });
    const forged = await attacker.wallet.signData(json.nonce, attacker.address);
    expect((await call("POST", "/api/auth/verify", { body: { address: victim.address, ...forged } })).status).toBe(401);
    // The nonce was consumed by the failed attempt.
    const honest = await victim.wallet.signData(json.nonce, victim.address);
    expect((await call("POST", "/api/auth/verify", { body: { address: victim.address, ...honest } })).status).toBe(401);
  });

  it("refuses writes without a session", async () => {
    expect((await call("POST", "/api/offers", { body: {} })).status).toBe(401);
    expect((await call("GET", "/api/me", { token: "nope" })).status).toBe(401);
  });

  it("runs an offer from posting through approval, with inbox alerts", async () => {
    const funder = await signIn();
    const trader = await signIn();
    const offer = await call("POST", "/api/offers", {
      token: funder.token,
      body: { name: "Nova Capital", capitalAda: 25_000, slots: 3, drawdownPct: 8, targetPct: 10, durationDays: 30, splitBps: 8000, vestMs: 7 * 86_400_000, entryAda: 50 },
    });
    expect(offer.status).toBe(201);
    expect((await call("GET", "/api/offers?capital=large")).json).toHaveLength(1);
    expect((await call("GET", "/api/offers?capital=small")).json).toHaveLength(0);

    const applied = await call("POST", `/api/offers/${offer.json.id}/applications`, { token: trader.token, body: { message: "Swing trader" } });
    expect(applied.status).toBe(201);
    expect((await call("POST", `/api/offers/${offer.json.id}/applications`, { token: trader.token, body: { message: "again" } })).status).toBe(409);
    expect((await call("POST", `/api/offers/${offer.json.id}/applications`, { token: funder.token, body: { message: "me" } })).status).toBe(400);

    const funderInbox = await call("GET", "/api/me/alerts", { token: funder.token });
    expect(funderInbox.json.unread).toBe(1);
    expect(funderInbox.json.alerts[0].title).toContain("Nova Capital");

    // Only the funder approves.
    expect((await call("PATCH", `/api/applications/${applied.json.id}`, { token: trader.token, body: { action: "approve" } })).status).toBe(403);
    const approved = await call("PATCH", `/api/applications/${applied.json.id}`, { token: funder.token, body: { action: "approve" } });
    expect(approved.json.status).toBe("approved");
    expect(approved.json.history.map((h: { status: string }) => h.status)).toEqual(["applied", "approved"]);
    const traderInbox = await call("GET", "/api/me/alerts", { token: trader.token });
    expect(traderInbox.json.alerts[0].body).toContain("50 ADA entry fee");

    const received = await call("GET", "/api/me/received-applications", { token: funder.token });
    expect(received.json[0].trader.keyHash).toMatch(/^[0-9a-f]{56}$/);
  });

  it("refuses a refundable deposit (no escrow contract yet) and enforces the minimum record", async () => {
    const funder = await signIn();
    const base = { name: "Pro only", capitalAda: 5000, slots: 1, drawdownPct: 10, targetPct: 10, durationDays: 14, splitBps: 7500, vestMs: 86_400_000 };
    expect((await call("POST", "/api/offers", { token: funder.token, body: { ...base, entryKind: "deposit", entryAda: 20 } })).status).toBe(400);
    const offer = await call("POST", "/api/offers", { token: funder.token, body: { ...base, minPassed: 3 } });
    const trader = await signIn();
    const res = await call("POST", `/api/offers/${offer.json.id}/applications`, { token: trader.token, body: { message: "" } });
    expect(res.status).toBe(403);
    expect(res.json.error).toContain("3 passed");
  });

  it("marks an approved application funded once its vault is indexed", async () => {
    const funder = await signIn();
    const trader = await signIn();
    const offer = await call("POST", "/api/offers", {
      token: funder.token,
      body: { name: "Seed", capitalAda: 1000, slots: 1, drawdownPct: 10, targetPct: 10, durationDays: 14, splitBps: 8000, vestMs: 86_400_000 },
    });
    const app1 = await call("POST", `/api/offers/${offer.json.id}/applications`, { token: trader.token, body: { message: "" } });
    await call("PATCH", `/api/applications/${app1.json.id}`, { token: funder.token, body: { action: "approve" } });
    const traderKey = (await call("GET", "/api/me", { token: trader.token })).json.keyHash;
    const funderKey = (await call("GET", "/api/me", { token: funder.token })).json.keyHash;
    db.prepare(
      `INSERT INTO vaults (name, trader_key_hash, funder_address, funder_key_hash, initial_equity, min_equity, restricted_equity,
        target_equity, split_bps, expiry, vest_ms, created_tx, created_at, ada, tusd, lowest_equity)
       VALUES ('ab', ?, ?, ?, 1, 1, 1, 1, 1, 1, 1, 'tx', ?, 1, 0, 1)`,
    ).run(traderKey, funder.address, funderKey, Date.now() + 1000);
    expect(linkFundedApplications(db)).toBe(1);
    const mine = await call("GET", "/api/me/applications", { token: trader.token });
    expect(mine.json[0]).toMatchObject({ status: "funded", vaultName: "ab" });
  });

  it("serves the market simulator through the keeper, signed in only", async () => {
    let state: OracleState = { num: 2, den: 1, updatedAt: 0, pending: null, keeper: true };
    const keeper: PriceKeeper = {
      touch() {},
      state: async () => state,
      async setPrice(price) {
        if (state.pending) throw new KeeperBusy();
        const err = checkPrice(state.num / state.den, price);
        if (err) throw new RangeError(err);
        state = { ...state, pending: "ab".repeat(32) };
        return state.pending!;
      },
    };
    app = createApp({ db, config, deployment: null, chain: null, keeper });
    expect((await call("GET", "/api/oracle")).json.num).toBe(2);
    expect((await call("POST", "/api/oracle/price", { body: { price: 2.1 } })).status).toBe(401);
    const { token } = await signIn();
    expect((await call("POST", "/api/oracle/price", { token, body: { price: 9 } })).status).toBe(400);
    expect((await call("POST", "/api/oracle/price", { token, body: { price: 2.1 } })).json.txHash).toBe("ab".repeat(32));
    expect((await call("POST", "/api/oracle/price", { token, body: { price: 2.2 } })).status).toBe(429);
  });

  it("reports the simulator as unavailable without a keeper", async () => {
    expect((await call("GET", "/api/oracle")).json.keeper).toBe(false);
    const { token } = await signIn();
    expect((await call("POST", "/api/oracle/price", { token, body: { price: 2 } })).status).toBe(503);
  });

  it("doesn't raise alerts for events the recipient turned off", async () => {
    const funder = await signIn();
    const trader = await signIn();
    const settings = (await call("GET", "/api/me/settings", { token: funder.token })).json;
    const off = await call("PUT", "/api/me/settings", { token: funder.token, body: { ...settings, events: { ...settings.events, applications: false } } });
    expect(off.json.events.applications).toBe(false);
    const offer = await call("POST", "/api/offers", {
      token: funder.token,
      body: { name: "Quiet", capitalAda: 1000, slots: 1, drawdownPct: 10, targetPct: 10, durationDays: 30, splitBps: 8000, vestMs: 86400000 },
    });
    await call("POST", `/api/offers/${offer.json.id}/applications`, { token: trader.token, body: { message: "hi" } });
    expect((await call("GET", "/api/me/alerts", { token: funder.token })).json.alerts).toHaveLength(0);
  });

  it("validates profile handles and keeps them unique", async () => {
    const a = await signIn();
    const b = await signIn();
    expect((await call("PUT", "/api/me/profile", { token: a.token, body: { handle: "Ade Trades!" } })).status).toBe(400);
    expect((await call("PUT", "/api/me/profile", { token: a.token, body: { handle: "ade.trades", bio: "Swing" } })).status).toBe(200);
    expect((await call("PUT", "/api/me/profile", { token: b.token, body: { handle: "ade.trades" } })).status).toBe(409);
    const pub = await call("GET", "/api/profiles/ade.trades");
    expect(pub.json).toMatchObject({ handle: "ade.trades", bio: "Swing", record: { challenges: 0 } });
  });
});

describe("chain proxy allow-list", () => {
  it("allows the reads and submits MeshJS needs, nothing else", () => {
    expect(proxyAllowed("addresses/addr_test1qz/utxos")).toBe(true);
    expect(proxyAllowed(`txs/${"a".repeat(64)}/utxos`)).toBe(true);
    expect(proxyAllowed("tx/submit")).toBe(true);
    expect(proxyAllowed("epochs/latest/parameters")).toBe(true);
    expect(proxyAllowed("pools")).toBe(false);
    expect(proxyAllowed("network")).toBe(false);
    expect(proxyAllowed("addresses/../../etc")).toBe(false);
  });
});

describe("demo oracle bounds", () => {
  it("bounds each price move and expresses prices as reduced fractions", () => {
    expect(checkPrice(2, 2.5)).toBeNull();
    expect(checkPrice(2, 2.6)).toMatch(/at most 25%/);
    expect(checkPrice(0.6, 0.4)).toMatch(/between/);
    expect(checkPrice(2, Number.NaN)).toMatch(/Enter/);
    expect(toFraction(2)).toEqual({ num: 2n, den: 1n });
    expect(toFraction(2.1)).toEqual({ num: 21n, den: 10n });
    expect(toFraction(1.85)).toEqual({ num: 37n, den: 20n });
  });
});
