import { createRequire } from "node:module";
import type { DatabaseSync as DatabaseSyncType } from "node:sqlite";

// Loaded through require: test tooling (Vite) does not resolve the newer
// node:sqlite built-in as an ESM import.
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

// Off-chain state of the Vawltline app, in SQLite (built into Node).
//
// The chain stays the source of truth for vaults and payouts. This database
// holds what has no place on-chain (profiles, offers, applications, alerts,
// settings) and an index of vault history read from the chain, so profiles
// and activity lists load without scanning the chain on every request.

export type Db = DatabaseSyncType;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS profiles (
  address TEXT PRIMARY KEY,
  key_hash TEXT NOT NULL,
  handle TEXT,
  bio TEXT NOT NULL DEFAULT '',
  location TEXT NOT NULL DEFAULT '',
  trading_since TEXT NOT NULL DEFAULT '',
  style TEXT NOT NULL DEFAULT '',
  looking_capital TEXT NOT NULL DEFAULT '',
  looking_split TEXT NOT NULL DEFAULT '',
  looking_drawdown TEXT NOT NULL DEFAULT '',
  open_to_offers INTEGER NOT NULL DEFAULT 1,
  role TEXT NOT NULL DEFAULT 'trader',
  created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS profiles_handle ON profiles(handle) WHERE handle IS NOT NULL;
CREATE INDEX IF NOT EXISTS profiles_key ON profiles(key_hash);

CREATE TABLE IF NOT EXISTS nonces (
  address TEXT PRIMARY KEY,
  nonce TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  address TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS offers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  funder_address TEXT NOT NULL,
  funder_key_hash TEXT NOT NULL,
  name TEXT NOT NULL,
  capital_ada INTEGER NOT NULL,
  slots INTEGER NOT NULL,
  drawdown_pct REAL NOT NULL,
  target_pct REAL NOT NULL,
  duration_days INTEGER NOT NULL,
  split_bps INTEGER NOT NULL,
  vest_ms INTEGER NOT NULL,
  min_passed INTEGER NOT NULL DEFAULT 0,
  entry_ada INTEGER NOT NULL DEFAULT 0,
  entry_kind TEXT NOT NULL DEFAULT 'fee',
  visibility TEXT NOT NULL DEFAULT 'public',
  status TEXT NOT NULL DEFAULT 'open',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS applications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  offer_id INTEGER NOT NULL REFERENCES offers(id),
  trader_address TEXT NOT NULL,
  trader_key_hash TEXT NOT NULL,
  message TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'applied',
  entry_tx TEXT,
  vault_name TEXT,
  history TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (offer_id, trader_address)
);

CREATE TABLE IF NOT EXISTS alerts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  -- The recipient's payment key hash: a trader is known on-chain by key hash.
  recipient TEXT NOT NULL,
  kind TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'info',
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  link TEXT NOT NULL DEFAULT '',
  dedupe TEXT,
  read INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  UNIQUE (recipient, dedupe)
);
CREATE INDEX IF NOT EXISTS alerts_recipient ON alerts(recipient, created_at);

CREATE TABLE IF NOT EXISTS settings (
  address TEXT PRIMARY KEY,
  data TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS vaults (
  name TEXT PRIMARY KEY,
  trader_key_hash TEXT NOT NULL,
  funder_address TEXT NOT NULL,
  funder_key_hash TEXT NOT NULL,
  initial_equity INTEGER NOT NULL,
  min_equity INTEGER NOT NULL,
  restricted_equity INTEGER NOT NULL,
  target_equity INTEGER NOT NULL,
  split_bps INTEGER NOT NULL,
  expiry INTEGER NOT NULL,
  vest_ms INTEGER NOT NULL,
  created_tx TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  ada INTEGER NOT NULL,
  tusd INTEGER NOT NULL,
  lowest_equity INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'live',
  last_state TEXT NOT NULL DEFAULT 'ACTIVE',
  closed_tx TEXT,
  closed_at INTEGER,
  trader_paid INTEGER NOT NULL DEFAULT 0,
  funder_paid INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS vaults_trader ON vaults(trader_key_hash);
CREATE INDEX IF NOT EXISTS vaults_funder ON vaults(funder_key_hash);

CREATE TABLE IF NOT EXISTS vault_events (
  vault_name TEXT NOT NULL,
  tx TEXT NOT NULL,
  kind TEXT NOT NULL,
  ada_delta INTEGER NOT NULL,
  tusd_delta INTEGER NOT NULL,
  ada_after INTEGER NOT NULL,
  tusd_after INTEGER NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (vault_name, tx)
);

CREATE TABLE IF NOT EXISTS prices (
  tx TEXT PRIMARY KEY,
  num INTEGER NOT NULL,
  den INTEGER NOT NULL,
  at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS indexer_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

export function openDb(path = ":memory:"): Db {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
  db.exec(SCHEMA);
  return db;
}

/** Run `fn` in one transaction. */
export function tx<T>(db: Db, fn: () => T): T {
  db.exec("BEGIN");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

export const now = () => Date.now();

// SQLite returns INTEGER columns as numbers; lovelace amounts fit in a double
// exactly up to 9e15 (9 billion ADA), far above any vault here.
export type Row = Record<string, string | number | null>;
