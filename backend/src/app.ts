import { Hono, type Context } from "hono";
import { cors } from "hono/cors";

import { addAlert, listAlerts, markRead, unreadCount } from "./alerts.js";
import { issueNonce, keyHashOfAddress, sessionAddress, signOut, verifySignIn } from "./auth.js";
import { type Chain, proxyAllowed } from "./chain.js";
import type { Config, DeploymentRecord } from "./config.js";
import { type Db, now, type Row, tx } from "./db.js";
import { traderRecord, type VaultRow } from "./indexer.js";
import { KeeperBusy, type PriceKeeper } from "./oracle.js";

// The Vawltline HTTP API. Off-chain features only: profiles, offers,
// applications, alerts and settings, plus read access to the indexed vault
// history and a restricted chain proxy. Every transaction is built and signed
// in the user's wallet; the API never holds keys or funds.

export type AppDeps = {
  db: Db;
  config: Pick<Config, "network" | "networkId" | "allowedOrigins">;
  deployment: DeploymentRecord | null;
  chain: Chain | null;
  /** The demo oracle keeper, when the operator key is configured. */
  keeper?: PriceKeeper | null;
};

type Vars = { address: string; keyHash: string };

class HttpError extends Error {
  constructor(
    readonly status: 400 | 401 | 403 | 404 | 409 | 429 | 502 | 503,
    message: string,
  ) {
    super(message);
  }
}

const ADA = 1_000_000;
const HANDLE = /^[a-z0-9][a-z0-9._]{2,19}$/;
const DEFAULT_SETTINGS = {
  email: "",
  telegram: "",
  channels: { inApp: true, email: false, telegram: false },
  events: { funded: true, warning: true, liquidation: true, target: true, payout: true, applications: true },
  quietHours: { enabled: false, from: "22:00", to: "07:00" },
  display: { currency: "ADA", timezone: "Africa/Lagos" },
};

/** Read a JSON body, or fail with 400. */
async function body<T>(c: Context): Promise<T> {
  try {
    return (await c.req.json()) as T;
  } catch {
    throw new HttpError(400, "Expected a JSON body");
  }
}

function str(v: unknown, name: string, max = 500): string {
  if (typeof v !== "string") throw new HttpError(400, `${name} must be text`);
  const s = v.trim();
  if (s.length > max) throw new HttpError(400, `${name} is too long (max ${max})`);
  return s;
}

function int(v: unknown, name: string, min: number, max: number): number {
  const n = typeof v === "string" ? Number(v) : v;
  if (typeof n !== "number" || !Number.isFinite(n) || n < min || n > max) {
    throw new HttpError(400, `${name} must be a number between ${min} and ${max}`);
  }
  return n;
}

function oneOf<T extends string>(v: unknown, name: string, options: readonly T[]): T {
  if (!options.includes(v as T)) throw new HttpError(400, `${name} must be one of ${options.join(", ")}`);
  return v as T;
}

export function createApp(deps: AppDeps) {
  const { db, deployment, chain } = deps;
  const app = new Hono<{ Variables: Vars }>();

  app.use("/api/*", cors({ origin: deps.config.allowedOrigins, allowHeaders: ["Content-Type", "Authorization"] }));
  app.use("/api/*", async (_c, next) => {
    deps.keeper?.touch();
    await next();
  });

  app.onError((err, c) => {
    if (err instanceof HttpError) return c.json({ error: err.message }, err.status);
    console.error(err);
    return c.json({ error: "Internal error" }, 500);
  });

  const requireAuth = async (c: Context<{ Variables: Vars }>, next: () => Promise<void>) => {
    const token = c.req.header("authorization")?.replace(/^Bearer\s+/i, "");
    const address = sessionAddress(db, token);
    if (!address) throw new HttpError(401, "Sign in with your wallet first");
    c.set("address", address);
    c.set("keyHash", keyHashOfAddress(address)!);
    await next();
  };

  // ------------------------------ PUBLIC -----------------------------------

  app.get("/api/health", (c) => c.json({ ok: true, network: deps.config.network, indexer: Boolean(chain && deployment) }));

  app.get("/api/config", (c) =>
    c.json({ network: deps.config.network, networkId: deps.config.networkId, deployment, chainProxy: chain ? "/api/chain" : null }),
  );

  // A Blockfrost-compatible proxy for the browser: the API key stays here.
  app.on(["GET", "POST"], "/api/chain/*", async (c) => {
    if (!chain) throw new HttpError(502, "No chain connection configured on the server");
    const path = c.req.path.slice("/api/chain/".length);
    const write = path === "tx/submit" || path.startsWith("utils/txs/evaluate");
    if (!proxyAllowed(path) || (c.req.method === "POST") !== write) throw new HttpError(403, "Not available through the proxy");
    const search = new URL(c.req.url).search;
    const headers: Record<string, string> = { ...chain.config.headers };
    const contentType = c.req.header("content-type");
    if (contentType) headers["Content-Type"] = contentType;
    const res = await fetch(`${chain.config.baseUrl}/${path}${search}`, {
      method: c.req.method,
      headers,
      body: c.req.method === "POST" ? await c.req.arrayBuffer() : undefined,
    });
    return new Response(res.body, {
      status: res.status,
      headers: { "Content-Type": res.headers.get("content-type") ?? "application/json" },
    });
  });

  const profileOf = (address: string) => db.prepare("SELECT * FROM profiles WHERE address = ?").get(address) as Row | undefined;
  const profileByKey = (keyHash: string) =>
    db.prepare("SELECT * FROM profiles WHERE key_hash = ? ORDER BY created_at LIMIT 1").get(keyHash) as Row | undefined;

  const publicProfile = (p: Row | undefined, keyHash: string) => ({
    keyHash,
    address: p?.address ?? null,
    handle: p?.handle ?? null,
    bio: p?.bio ?? "",
    location: p?.location ?? "",
    tradingSince: p?.trading_since ?? "",
    style: p?.style ?? "",
    lookingFor: { capital: p?.looking_capital ?? "", split: p?.looking_split ?? "", drawdown: p?.looking_drawdown ?? "" },
    openToOffers: p ? p.open_to_offers === 1 : false,
    record: traderRecord(db, keyHash),
  });

  app.get("/api/profiles/:id", (c) => {
    const id = c.req.param("id").toLowerCase();
    const p =
      (db.prepare("SELECT * FROM profiles WHERE handle = ? OR address = ?").get(id, c.req.param("id")) as Row | undefined) ??
      (/^[0-9a-f]{56}$/.test(id) ? profileByKey(id) : undefined);
    const keyHash = (p?.key_hash as string | undefined) ?? (/^[0-9a-f]{56}$/.test(id) ? id : keyHashOfAddress(c.req.param("id")));
    if (!keyHash) throw new HttpError(404, "No such trader");
    return c.json(publicProfile(p, keyHash));
  });

  /** Traders open to offers, ranked by verified results. */
  app.get("/api/traders", (c) => {
    const rows = db.prepare("SELECT * FROM profiles WHERE open_to_offers = 1 AND role != 'funder'").all() as Row[];
    const traders = rows
      .map((p) => publicProfile(p, p.key_hash as string))
      .sort((a, b) => b.record.passed - a.record.passed || b.record.paidOutLovelace - a.record.paidOutLovelace);
    return c.json(traders.slice(0, 50));
  });

  const offerView = (o: Row) => {
    const funder = profileOf(o.funder_address as string);
    const counts = db
      .prepare(
        "SELECT SUM(status = 'funded') AS funded, SUM(status IN ('applied')) AS pending FROM applications WHERE offer_id = ?",
      )
      .get(o.id) as { funded: number | null; pending: number | null };
    return {
      id: o.id,
      name: o.name,
      funder: { address: o.funder_address, keyHash: o.funder_key_hash, handle: funder?.handle ?? null },
      capitalAda: o.capital_ada,
      slots: o.slots as number,
      funded: counts.funded ?? 0,
      pendingApplications: counts.pending ?? 0,
      drawdownPct: o.drawdown_pct,
      targetPct: o.target_pct,
      durationDays: o.duration_days,
      splitBps: o.split_bps,
      vestMs: o.vest_ms,
      minPassed: o.min_passed,
      entryAda: o.entry_ada,
      entryKind: o.entry_kind,
      visibility: o.visibility,
      status: o.status,
      createdAt: o.created_at,
    };
  };

  app.get("/api/offers", (c) => {
    const capital = c.req.query("capital") ?? "any";
    const sort = c.req.query("sort") ?? "newest";
    const range: Record<string, [number, number]> = {
      any: [0, Number.MAX_SAFE_INTEGER],
      small: [0, 5_000],
      medium: [5_000, 25_000],
      large: [25_000, Number.MAX_SAFE_INTEGER],
    };
    const [lo, hi] = range[capital] ?? range.any;
    const order = sort === "split" ? "split_bps DESC" : sort === "capital" ? "capital_ada DESC" : "created_at DESC";
    const rows = db
      .prepare(
        `SELECT * FROM offers WHERE status = 'open' AND visibility = 'public' AND capital_ada >= ? AND capital_ada <= ? ORDER BY ${order}, id DESC LIMIT 100`,
      )
      .all(lo, hi) as Row[];
    return c.json(rows.map(offerView).filter((o) => o.funded < o.slots));
  });

  app.get("/api/offers/:id", (c) => {
    const o = db.prepare("SELECT * FROM offers WHERE id = ?").get(Number(c.req.param("id"))) as Row | undefined;
    if (!o) throw new HttpError(404, "No such offer");
    return c.json(offerView(o));
  });

  app.get("/api/vaults", (c) => {
    const trader = c.req.query("trader");
    const funder = c.req.query("funder");
    const rows = (
      trader
        ? db.prepare("SELECT * FROM vaults WHERE trader_key_hash = ? ORDER BY created_at DESC").all(trader)
        : funder
          ? db.prepare("SELECT * FROM vaults WHERE funder_key_hash = ? ORDER BY created_at DESC").all(funder)
          : db.prepare("SELECT * FROM vaults ORDER BY created_at DESC LIMIT 200").all()
    ) as unknown as VaultRow[];
    return c.json(rows);
  });

  app.get("/api/vaults/:name", (c) => {
    const v = db.prepare("SELECT * FROM vaults WHERE name = ?").get(c.req.param("name")) as Row | undefined;
    if (!v) throw new HttpError(404, "This vault is not indexed yet");
    const events = db.prepare("SELECT * FROM vault_events WHERE vault_name = ? ORDER BY at DESC").all(c.req.param("name"));
    return c.json({ vault: v, events });
  });

  app.get("/api/prices", (c) => c.json(db.prepare("SELECT num, den, at, tx FROM prices ORDER BY at DESC LIMIT 100").all()));

  // ------------------------------- AUTH ------------------------------------

  app.post("/api/auth/nonce", async (c) => {
    const { address } = await body<{ address: unknown }>(c);
    const addr = str(address, "address", 200);
    if (!keyHashOfAddress(addr)) throw new HttpError(400, "Use a wallet address with a payment key");
    return c.json({ nonce: issueNonce(db, addr) });
  });

  app.post("/api/auth/verify", async (c) => {
    const b = await body<{ address: unknown; signature: unknown; key: unknown }>(c);
    const address = str(b.address, "address", 200);
    const token = await verifySignIn(db, address, { signature: str(b.signature, "signature", 4000), key: str(b.key, "key", 1000) });
    if (!token) throw new HttpError(401, "The signature did not verify. Request a new nonce and sign again.");
    if (!profileOf(address)) {
      db.prepare("INSERT INTO profiles (address, key_hash, created_at) VALUES (?, ?, ?)").run(address, keyHashOfAddress(address)!, now());
    }
    return c.json({ token });
  });

  const me = new Hono<{ Variables: Vars }>();
  me.use("*", requireAuth);

  // ---------------------------- DEMO ORACLE --------------------------------

  app.get("/api/oracle", async (c) => {
    if (!deps.keeper) return c.json({ keeper: false });
    return c.json(await deps.keeper.state());
  });

  // The market simulator: a signed-in user moves the mock oracle price
  // (bounded and serialised by the keeper).
  me.post("/oracle/price", async (c) => {
    if (!deps.keeper) throw new HttpError(503, "The demo price feed isn't running on this server");
    const { price } = await body<{ price: unknown }>(c);
    if (typeof price !== "number") throw new HttpError(400, "price must be a number (ADA per tUSD)");
    try {
      return c.json({ txHash: await deps.keeper.setPrice(price) });
    } catch (err) {
      if (err instanceof KeeperBusy) throw new HttpError(429, err.message);
      if (err instanceof RangeError) throw new HttpError(400, err.message);
      throw err;
    }
  });

  me.post("/auth/logout", (c) => {
    signOut(db, c.req.header("authorization")!.replace(/^Bearer\s+/i, ""));
    return c.json({ ok: true });
  });

  me.get("/me", (c) => {
    const p = profileOf(c.get("address"));
    return c.json({
      ...publicProfile(p, c.get("keyHash")),
      address: c.get("address"),
      role: p?.role ?? "trader",
      unread: unreadCount(db, c.get("keyHash")),
    });
  });

  me.put("/me/profile", async (c) => {
    const b = await body<Record<string, unknown>>(c);
    const handle = b.handle === undefined || b.handle === "" ? null : str(b.handle, "handle", 20).toLowerCase();
    if (handle !== null && !HANDLE.test(handle)) {
      throw new HttpError(400, "A handle is 3-20 characters: lower-case letters, digits, dots and underscores");
    }
    const taken = handle && db.prepare("SELECT address FROM profiles WHERE handle = ? AND address != ?").get(handle, c.get("address"));
    if (taken) throw new HttpError(409, "That handle is taken");
    db.prepare(
      `UPDATE profiles SET handle = ?, bio = ?, location = ?, trading_since = ?, style = ?, looking_capital = ?,
        looking_split = ?, looking_drawdown = ?, open_to_offers = ?, role = ? WHERE address = ?`,
    ).run(
      handle,
      str(b.bio ?? "", "bio", 600),
      str(b.location ?? "", "location", 60),
      str(b.tradingSince ?? "", "tradingSince", 20),
      str(b.style ?? "", "style", 60),
      str(b.lookingCapital ?? "", "lookingCapital", 40),
      str(b.lookingSplit ?? "", "lookingSplit", 20),
      str(b.lookingDrawdown ?? "", "lookingDrawdown", 20),
      b.openToOffers === false ? 0 : 1,
      oneOf(b.role ?? "trader", "role", ["trader", "funder", "both"] as const),
      c.get("address"),
    );
    return c.json(publicProfile(profileOf(c.get("address")), c.get("keyHash")));
  });

  me.get("/me/settings", (c) => {
    const row = db.prepare("SELECT data FROM settings WHERE address = ?").get(c.get("address")) as { data: string } | undefined;
    return c.json({ ...DEFAULT_SETTINGS, ...(row ? JSON.parse(row.data) : {}) });
  });

  me.put("/me/settings", async (c) => {
    const b = await body<typeof DEFAULT_SETTINGS>(c);
    const email = str(b.email ?? "", "email", 200);
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, "That email address doesn't look right");
    const settings = {
      email,
      telegram: str(b.telegram ?? "", "telegram", 64),
      channels: { inApp: true, email: Boolean(b.channels?.email), telegram: Boolean(b.channels?.telegram) },
      events: { ...DEFAULT_SETTINGS.events, ...Object.fromEntries(Object.entries(b.events ?? {}).map(([k, v]) => [k, Boolean(v)])) },
      quietHours: {
        enabled: Boolean(b.quietHours?.enabled),
        from: /^\d\d:\d\d$/.test(b.quietHours?.from ?? "") ? b.quietHours.from : "22:00",
        to: /^\d\d:\d\d$/.test(b.quietHours?.to ?? "") ? b.quietHours.to : "07:00",
      },
      display: { currency: "ADA", timezone: str(b.display?.timezone ?? "Africa/Lagos", "timezone", 60) },
    };
    db.prepare("INSERT INTO settings (address, data) VALUES (?, ?) ON CONFLICT(address) DO UPDATE SET data = excluded.data").run(
      c.get("address"),
      JSON.stringify(settings),
    );
    return c.json(settings);
  });

  me.get("/me/alerts", (c) => c.json({ alerts: listAlerts(db, c.get("keyHash")), unread: unreadCount(db, c.get("keyHash")) }));

  me.post("/me/alerts/read", async (c) => {
    const b = await body<{ id?: number }>(c).catch(() => ({}) as { id?: number });
    markRead(db, c.get("keyHash"), typeof b.id === "number" ? b.id : undefined);
    return c.json({ unread: unreadCount(db, c.get("keyHash")) });
  });

  // ------------------------------- OFFERS -----------------------------------

  me.post("/offers", async (c) => {
    const b = await body<Record<string, unknown>>(c);
    const entryKind = oneOf(b.entryKind ?? "fee", "entryKind", ["fee", "deposit"] as const);
    // A refundable deposit needs an escrow contract, which this beta does not have.
    if (entryKind === "deposit" && Number(b.entryAda ?? 0) > 0) {
      throw new HttpError(400, "Refundable deposits need an escrow contract that is not live yet. Use a fee or no entry amount.");
    }
    const id = db
      .prepare(
        `INSERT INTO offers (funder_address, funder_key_hash, name, capital_ada, slots, drawdown_pct, target_pct,
          duration_days, split_bps, vest_ms, min_passed, entry_ada, entry_kind, visibility, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        c.get("address"),
        c.get("keyHash"),
        str(b.name, "name", 60) || "Untitled offer",
        int(b.capitalAda, "capitalAda", 100, 10_000_000),
        int(b.slots, "slots", 1, 50),
        int(b.drawdownPct, "drawdownPct", 1, 50),
        int(b.targetPct, "targetPct", 1, 200),
        int(b.durationDays, "durationDays", 1, 365),
        int(b.splitBps, "splitBps", 100, 10_000),
        int(b.vestMs, "vestMs", 60_000, 90 * 24 * 3600_000),
        int(b.minPassed ?? 0, "minPassed", 0, 100),
        int(b.entryAda ?? 0, "entryAda", 0, 100_000),
        entryKind,
        oneOf(b.visibility ?? "public", "visibility", ["public", "invite"] as const),
        now(),
      ).lastInsertRowid;
    return c.json(offerView(db.prepare("SELECT * FROM offers WHERE id = ?").get(id) as Row), 201);
  });

  const ownOffer = (c: Context<{ Variables: Vars }>, id: number) => {
    const o = db.prepare("SELECT * FROM offers WHERE id = ?").get(id) as Row | undefined;
    if (!o) throw new HttpError(404, "No such offer");
    if (o.funder_address !== c.get("address")) throw new HttpError(403, "Only the funder who posted this offer can do that");
    return o;
  };

  me.patch("/offers/:id", async (c) => {
    const o = ownOffer(c, Number(c.req.param("id")));
    const { status } = await body<{ status: unknown }>(c);
    db.prepare("UPDATE offers SET status = ? WHERE id = ?").run(oneOf(status, "status", ["open", "paused", "closed"] as const), o.id);
    return c.json(offerView(db.prepare("SELECT * FROM offers WHERE id = ?").get(o.id) as Row));
  });

  me.get("/me/offers", (c) => {
    const rows = db.prepare("SELECT * FROM offers WHERE funder_address = ? ORDER BY created_at DESC").all(c.get("address")) as Row[];
    return c.json(rows.map(offerView));
  });

  // ---------------------------- APPLICATIONS --------------------------------

  type Step = { status: string; at: number };
  const appView = (a: Row) => {
    const offer = db.prepare("SELECT * FROM offers WHERE id = ?").get(a.offer_id) as Row;
    return {
      id: a.id,
      offer: offerView(offer),
      trader: publicProfile(profileOf(a.trader_address as string), a.trader_key_hash as string),
      traderAddress: a.trader_address,
      message: a.message,
      status: a.status,
      entryTx: a.entry_tx,
      vaultName: a.vault_name,
      history: JSON.parse(a.history as string) as Step[],
      createdAt: a.created_at,
      updatedAt: a.updated_at,
    };
  };

  const setStatus = (a: Row, status: string, extra: { entry_tx?: string; vault_name?: string } = {}) => {
    const history = [...(JSON.parse(a.history as string) as Step[]), { status, at: now() }];
    db.prepare(
      "UPDATE applications SET status = ?, history = ?, updated_at = ?, entry_tx = COALESCE(?, entry_tx), vault_name = COALESCE(?, vault_name) WHERE id = ?",
    ).run(status, JSON.stringify(history), now(), extra.entry_tx ?? null, extra.vault_name ?? null, a.id);
  };

  me.post("/offers/:id/applications", async (c) => {
    const o = db.prepare("SELECT * FROM offers WHERE id = ?").get(Number(c.req.param("id"))) as Row | undefined;
    if (!o) throw new HttpError(404, "No such offer");
    if (o.status !== "open") throw new HttpError(409, "This offer is not taking applications");
    if (o.funder_address === c.get("address")) throw new HttpError(400, "You can't apply to your own offer");
    const record = traderRecord(db, c.get("keyHash"));
    if (record.passed < (o.min_passed as number)) {
      throw new HttpError(403, `This offer needs ${o.min_passed} passed challenge(s); your record shows ${record.passed}.`);
    }
    const { message } = await body<{ message: unknown }>(c);
    const exists = db.prepare("SELECT id FROM applications WHERE offer_id = ? AND trader_address = ?").get(o.id, c.get("address"));
    if (exists) throw new HttpError(409, "You've already applied to this offer");
    const t = now();
    const id = db
      .prepare(
        "INSERT INTO applications (offer_id, trader_address, trader_key_hash, message, history, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(o.id, c.get("address"), c.get("keyHash"), str(message ?? "", "message", 1000), JSON.stringify([{ status: "applied", at: t }]), t, t)
      .lastInsertRowid;
    const handle = (profileOf(c.get("address"))?.handle as string | null) ?? "A trader";
    addAlert(db, {
      recipient: o.funder_key_hash as string,
      kind: "application",
      title: `New application to ${o.name}`,
      body: `${handle} applied: ${record.passed} of ${record.challenges} challenges passed.`,
      link: "/inbox",
      dedupe: `applied:${id}`,
    });
    return c.json(appView(db.prepare("SELECT * FROM applications WHERE id = ?").get(id) as Row), 201);
  });

  me.get("/me/applications", (c) => {
    const rows = db.prepare("SELECT * FROM applications WHERE trader_address = ? ORDER BY updated_at DESC").all(c.get("address")) as Row[];
    return c.json(rows.map(appView));
  });

  me.get("/me/received-applications", (c) => {
    const rows = db
      .prepare(
        "SELECT a.* FROM applications a JOIN offers o ON o.id = a.offer_id WHERE o.funder_address = ? ORDER BY a.updated_at DESC",
      )
      .all(c.get("address")) as Row[];
    return c.json(rows.map(appView));
  });

  me.patch("/applications/:id", async (c) => {
    const a = db.prepare("SELECT * FROM applications WHERE id = ?").get(Number(c.req.param("id"))) as Row | undefined;
    if (!a) throw new HttpError(404, "No such application");
    const o = db.prepare("SELECT * FROM offers WHERE id = ?").get(a.offer_id) as Row;
    const b = await body<{ action: unknown; entryTx?: unknown }>(c);
    const action = oneOf(b.action, "action", ["approve", "decline", "withdraw", "entry_paid"] as const);
    const isFunder = o.funder_address === c.get("address");
    const isTrader = a.trader_address === c.get("address");

    if (action === "approve" || action === "decline") {
      if (!isFunder) throw new HttpError(403, "Only the offer's funder can do that");
      if (a.status !== "applied") throw new HttpError(409, `This application is already ${a.status}`);
      setStatus(a, action === "approve" ? "approved" : "declined");
      const short = o.name as string;
      addAlert(db, {
        recipient: a.trader_key_hash as string,
        kind: action === "approve" ? "approved" : "declined",
        severity: action === "approve" ? "success" : "info",
        title: action === "approve" ? `Approved by ${short}` : `${short} declined your application`,
        body:
          action === "approve"
            ? (o.entry_ada as number) > 0
              ? `Pay the ${o.entry_ada} ADA entry fee and the funder can open your vault.`
              : "The funder can now open your vault. You'll get an alert when it's live."
            : "Your record stays yours. Find another offer in the marketplace.",
        link: "/applications",
        dedupe: `${action}:${a.id}`,
      });
    } else if (action === "withdraw") {
      if (!isTrader) throw new HttpError(403, "Only the applicant can withdraw");
      if (!["applied", "approved"].includes(a.status as string)) throw new HttpError(409, `This application is already ${a.status}`);
      setStatus(a, "withdrawn");
    } else {
      if (!isTrader) throw new HttpError(403, "Only the applicant pays the entry fee");
      if (a.status !== "approved") throw new HttpError(409, "The entry fee is paid after approval");
      const entryTx = str(b.entryTx, "entryTx", 64).toLowerCase();
      if (!/^[0-9a-f]{64}$/.test(entryTx)) throw new HttpError(400, "entryTx must be a transaction ID");
      await verifyEntryPayment(entryTx, o.funder_address as string, (o.entry_ada as number) * ADA);
      setStatus(a, "entry_paid", { entry_tx: entryTx });
      addAlert(db, {
        recipient: o.funder_key_hash as string,
        kind: "entry_paid",
        severity: "success",
        title: "Entry fee received",
        body: `${o.entry_ada} ADA arrived for ${o.name}. Open the vault to start the challenge.`,
        link: "/inbox",
        dedupe: `entry:${a.id}`,
      });
    }
    return c.json(appView(db.prepare("SELECT * FROM applications WHERE id = ?").get(a.id) as Row));
  });

  /** Check on-chain that `txHash` pays at least `lovelace` to `to`. */
  async function verifyEntryPayment(txHash: string, to: string, lovelace: number) {
    if (!chain) throw new HttpError(502, "No chain connection to verify the payment");
    const utxos = await chain.find<{ outputs: { address: string; amount: { unit: string; quantity: string }[] }[] }>(
      `txs/${txHash}/utxos`,
    );
    if (!utxos) throw new HttpError(409, "That transaction is not on-chain yet. Try again in a minute.");
    const paid = utxos.outputs
      .filter((o) => o.address === to)
      .reduce((s, o) => s + Number(o.amount.find((a) => a.unit === "lovelace")?.quantity ?? 0), 0);
    if (paid < lovelace) throw new HttpError(400, `That transaction pays ${paid / ADA} ADA to the funder, not ${lovelace / ADA}`);
  }

  app.route("/api", me);

  return app;
}

/**
 * When the indexer sees a new vault, mark the matching approved application
 * as funded (same trader and funder). Called after each indexer sync.
 */
export function linkFundedApplications(db: Db): number {
  const pending = db
    .prepare(
      `SELECT a.id, a.history, v.name FROM applications a
       JOIN offers o ON o.id = a.offer_id
       JOIN vaults v ON v.trader_key_hash = a.trader_key_hash AND v.funder_key_hash = o.funder_key_hash
       WHERE a.status IN ('approved', 'entry_paid') AND v.created_at >= a.created_at
         AND v.name NOT IN (SELECT vault_name FROM applications WHERE vault_name IS NOT NULL)`,
    )
    .all() as { id: number; history: string; name: string }[];
  return tx(db, () => {
    for (const p of pending) {
      const history = [...JSON.parse(p.history), { status: "funded", at: now() }];
      db.prepare("UPDATE applications SET status = 'funded', vault_name = ?, history = ?, updated_at = ? WHERE id = ?").run(
        p.name,
        JSON.stringify(history),
        now(),
        p.id,
      );
    }
    return pending.length;
  });
}
