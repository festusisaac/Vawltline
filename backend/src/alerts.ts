import { type Db, now } from "./db.js";

// In-app alerts (the Inbox). Each alert says what happened, what it means,
// and links to the one screen to act on. `dedupe` keeps an event from being
// announced twice (the indexer may see a transaction again after a restart).

export type AlertInput = {
  recipient: string;
  kind: string;
  severity?: "info" | "success" | "warning" | "critical";
  title: string;
  body: string;
  link?: string;
  dedupe?: string;
};

export type Alert = {
  id: number;
  kind: string;
  severity: string;
  title: string;
  body: string;
  link: string;
  read: boolean;
  created_at: number;
};

/** The notification setting (Settings.events) each alert kind belongs to. */
const EVENT_OF: Record<string, string> = {
  vault_funded: "funded",
  vault_created: "funded",
  warning: "warning",
  restricted: "warning",
  liquidation: "liquidation",
  liquidated: "liquidation",
  profit_eligible: "target",
  payout: "payout",
  settled: "payout",
  application: "applications",
  approved: "applications",
  declined: "applications",
  entry_paid: "applications",
};

/** False when the recipient turned this kind of event off in their settings. */
function wanted(db: Db, recipient: string, kind: string): boolean {
  const event = EVENT_OF[kind];
  if (!event) return true;
  const rows = db
    .prepare("SELECT s.data AS data FROM settings s JOIN profiles p ON p.address = s.address WHERE p.key_hash = ?")
    .all(recipient) as { data: string }[];
  return !rows.some((r) => (JSON.parse(r.data) as { events?: Record<string, boolean> }).events?.[event] === false);
}

export function addAlert(db: Db, a: AlertInput): void {
  if (!wanted(db, a.recipient, a.kind)) return;
  db.prepare(
    `INSERT OR IGNORE INTO alerts (recipient, kind, severity, title, body, link, dedupe, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(a.recipient, a.kind, a.severity ?? "info", a.title, a.body, a.link ?? "", a.dedupe ?? null, now());
}

export function listAlerts(db: Db, recipient: string, limit = 50): Alert[] {
  return db
    .prepare(
      "SELECT id, kind, severity, title, body, link, read, created_at FROM alerts WHERE recipient = ? ORDER BY created_at DESC, id DESC LIMIT ?",
    )
    .all(recipient, limit)
    .map((r) => ({ ...(r as Omit<Alert, "read">), read: r.read === 1 }));
}

export function unreadCount(db: Db, recipient: string): number {
  const row = db.prepare("SELECT COUNT(*) AS n FROM alerts WHERE recipient = ? AND read = 0").get(recipient) as {
    n: number;
  };
  return row.n;
}

export function markRead(db: Db, recipient: string, id?: number): void {
  if (id === undefined) db.prepare("UPDATE alerts SET read = 1 WHERE recipient = ?").run(recipient);
  else db.prepare("UPDATE alerts SET read = 1 WHERE recipient = ? AND id = ?").run(recipient, id);
}
