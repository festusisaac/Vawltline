import { randomBytes } from "node:crypto";

import { checkSignature, deserializeAddress, generateNonce } from "@meshsdk/core";

import { type Db, now } from "./db.js";

// Sign-in with a Cardano wallet (CIP-30 signData, a CIP-8 signature over a
// one-time nonce). The wallet proves it controls the address; the session
// token then authorises off-chain writes such as offers and applications.
// Nothing here can move funds: every transaction is signed in the wallet.

const NONCE_TTL_MS = 5 * 60_000;
const SESSION_TTL_MS = 7 * 24 * 3600_000;

/** The payment key hash of a base or enterprise key address, or null. */
export function keyHashOfAddress(address: string): string | null {
  try {
    const { pubKeyHash } = deserializeAddress(address);
    return /^[0-9a-f]{56}$/.test(pubKeyHash) ? pubKeyHash : null;
  } catch {
    return null;
  }
}

export function issueNonce(db: Db, address: string): string {
  const nonce = generateNonce("Sign in to Vawltline (preprod beta). Nonce: ");
  db.prepare(
    "INSERT INTO nonces (address, nonce, expires_at) VALUES (?, ?, ?) ON CONFLICT(address) DO UPDATE SET nonce = excluded.nonce, expires_at = excluded.expires_at",
  ).run(address, nonce, now() + NONCE_TTL_MS);
  return nonce;
}

export async function verifySignIn(
  db: Db,
  address: string,
  signature: { signature: string; key: string },
): Promise<string | null> {
  const row = db.prepare("SELECT nonce, expires_at FROM nonces WHERE address = ?").get(address) as
    | { nonce: string; expires_at: number }
    | undefined;
  if (!row || row.expires_at < now()) return null;
  // One use per nonce, valid signature or not.
  db.prepare("DELETE FROM nonces WHERE address = ?").run(address);
  let ok = false;
  try {
    ok = await checkSignature(row.nonce, signature, address);
  } catch {
    ok = false;
  }
  if (!ok) return null;
  const token = randomBytes(32).toString("hex");
  db.prepare("INSERT INTO sessions (token, address, expires_at) VALUES (?, ?, ?)").run(
    token,
    address,
    now() + SESSION_TTL_MS,
  );
  return token;
}

export function sessionAddress(db: Db, token: string | undefined): string | null {
  if (!token) return null;
  const row = db.prepare("SELECT address, expires_at FROM sessions WHERE token = ?").get(token) as
    | { address: string; expires_at: number }
    | undefined;
  if (!row || row.expires_at < now()) return null;
  return row.address;
}

export function signOut(db: Db, token: string): void {
  db.prepare("DELETE FROM sessions WHERE token = ?").run(token);
}
