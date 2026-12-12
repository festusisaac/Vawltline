// Display helpers. Amounts on-chain are integers: lovelace for ADA and base
// units for tUSD (6 decimals, like ADA), so 1 tUSD = 1,000,000 units.

export const LOVELACE = 1_000_000;
export const UNIT = 1_000_000n;

const two = { minimumFractionDigits: 2, maximumFractionDigits: 2 } as const;

/** 1234567890 lovelace → "1,234.57" */
export const ada = (lovelace: number | bigint, digits: 0 | 2 = 2) =>
  (Number(lovelace) / LOVELACE).toLocaleString("en-US", digits === 2 ? two : { maximumFractionDigits: 0 });

/** tUSD base units → "476.19" */
export const tusd = (units: number | bigint) => (Number(units) / LOVELACE).toLocaleString("en-US", two);

/** "#A3F2" from a vault NFT name. */
export const vaultId = (name: string) => `#${name.slice(0, 4).toUpperCase()}`;

/** "addr_test1…x9k2" */
export const shortAddr = (a: string | null | undefined, head = 10, tail = 4) =>
  !a ? "" : a.length <= head + tail + 1 ? a : `${a.slice(0, head)}…${a.slice(-tail)}`;

export const shortHash = (h: string) => `${h.slice(0, 4)}…${h.slice(-4)}`;

export const pct = (n: number, digits = 1) => `${n >= 0 ? "+" : "−"}${Math.abs(n).toFixed(digits)}%`;

export function ago(ms: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  return `${d} day${d === 1 ? "" : "s"} ago`;
}

/** Time until `ms`: "18d 04h", "3h 12m", "4m". */
export function until(ms: number, now = Date.now()): string {
  let s = Math.max(0, Math.floor((ms - now) / 1000));
  const d = Math.floor(s / 86400);
  s -= d * 86400;
  const h = Math.floor(s / 3600);
  s -= h * 3600;
  const m = Math.floor(s / 60);
  if (d > 0) return `${d}d ${String(h).padStart(2, "0")}h`;
  if (h > 0) return `${h}h ${String(m).padStart(2, "0")}m`;
  return `${Math.max(m, s > 0 ? 1 : 0)}m`;
}

export const date = (ms: number) => new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
export const shortDate = (ms: number) => new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "short" });

export const duration = (ms: number) => {
  const days = ms / 86_400_000;
  if (days >= 1) return `${Math.round(days)} day${Math.round(days) === 1 ? "" : "s"}`;
  const hours = ms / 3_600_000;
  if (hours >= 1) return `${Math.round(hours)} hour${Math.round(hours) === 1 ? "" : "s"}`;
  return `${Math.round(ms / 60_000)} minutes`;
};

export const split = (bps: number) => `${bps / 100} / ${100 - bps / 100}`;

export const explorerTx = (tx: string) => `https://preprod.cardanoscan.io/transaction/${tx}`;
export const explorerAddr = (a: string) => `https://preprod.cardanoscan.io/address/${a}`;

export const initials = (s: string | null | undefined) =>
  (s ?? "??")
    .replace(/[^a-zA-Z0-9 ._]/g, "")
    .split(/[ ._]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("") || "??";
