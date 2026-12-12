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

export function addAlert(db: Db, a: AlertInput): void {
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
