// Client for the Vawltline API (backend/), served under /api. The session
// token comes from signing in with the wallet; it authorises off-chain writes
// (offers, applications, settings) and never moves funds.

const TOKEN_KEY = "vawltline.session";

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export const session = {
  get: () => localStorage.getItem(TOKEN_KEY),
  set: (token: string) => localStorage.setItem(TOKEN_KEY, token),
  clear: () => localStorage.removeItem(TOKEN_KEY),
};

export async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const token = session.get();
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method: init.method ?? (init.body === undefined ? "GET" : "POST"),
      headers: {
        ...(init.body === undefined ? {} : { "Content-Type": "application/json" }),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  } catch {
    throw new ApiError("We can't reach the Vawltline API. Check your connection and retry.", 0);
  }
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) {
    if (res.status === 401) session.clear();
    throw new ApiError(data.error ?? `Request failed (HTTP ${res.status})`, res.status);
  }
  return data as T;
}

// --------------------------------- TYPES -------------------------------------

export type Record_ = {
  challenges: number;
  passed: number;
  liquidations: number;
  paidOutLovelace: number;
  worstDrawdownPct: number;
  capitalTradedLovelace: number;
  vaults: { name: string; capital: number; status: VaultRowStatus; resultPct: number | null; createdAt: number; closedAt: number | null }[];
};

export type Profile = {
  keyHash: string;
  address: string | null;
  handle: string | null;
  bio: string;
  location: string;
  tradingSince: string;
  style: string;
  lookingFor: { capital: string; split: string; drawdown: string };
  openToOffers: boolean;
  record: Record_;
};

export type Me = Profile & { address: string; role: "trader" | "funder" | "both"; unread: number };

export type Offer = {
  id: number;
  name: string;
  funder: { address: string; keyHash: string; handle: string | null };
  capitalAda: number;
  slots: number;
  funded: number;
  pendingApplications: number;
  drawdownPct: number;
  targetPct: number;
  durationDays: number;
  splitBps: number;
  vestMs: number;
  minPassed: number;
  entryAda: number;
  entryKind: "fee" | "deposit";
  visibility: "public" | "invite";
  status: "open" | "paused" | "closed";
  createdAt: number;
};

export type AppStatus = "applied" | "approved" | "entry_paid" | "funded" | "declined" | "withdrawn";

export type Application = {
  id: number;
  offer: Offer;
  trader: Profile;
  traderAddress: string;
  message: string;
  status: AppStatus;
  entryTx: string | null;
  vaultName: string | null;
  history: { status: AppStatus; at: number }[];
  createdAt: number;
  updatedAt: number;
};

export type Alert = {
  id: number;
  kind: string;
  severity: "info" | "success" | "warning" | "critical";
  title: string;
  body: string;
  link: string;
  read: boolean;
  created_at: number;
};

export type VaultRowStatus = "live" | "paid_out" | "liquidated" | "settled";

export type IndexedVault = {
  name: string;
  trader_key_hash: string;
  funder_address: string;
  funder_key_hash: string;
  initial_equity: number;
  min_equity: number;
  restricted_equity: number;
  target_equity: number;
  split_bps: number;
  expiry: number;
  vest_ms: number;
  created_tx: string;
  created_at: number;
  ada: number;
  tusd: number;
  lowest_equity: number;
  status: VaultRowStatus;
  closed_tx: string | null;
  closed_at: number | null;
  trader_paid: number;
  funder_paid: number;
};

export type VaultEvent = {
  vault_name: string;
  tx: string;
  kind: "created" | "buy" | "sell" | "payout" | "liquidate" | "settle";
  ada_delta: number;
  tusd_delta: number;
  ada_after: number;
  tusd_after: number;
  at: number;
};

export type Settings = {
  email: string;
  telegram: string;
  channels: { inApp: boolean; email: boolean; telegram: boolean };
  events: { funded: boolean; warning: boolean; liquidation: boolean; target: boolean; payout: boolean; applications: boolean };
  quietHours: { enabled: boolean; from: string; to: string };
  display: { currency: string; timezone: string };
};

export type DeploymentRecord = {
  network: string;
  networkId: number;
  operator: string;
  vault: { scriptHash: string; address: string };
  oracle: { scriptHash: string; address: string; nftUnit: string; seed: { txHash: string; outputIndex: number } };
  pool: { scriptHash: string; address: string; nftUnit: string; seed: { txHash: string; outputIndex: number } };
  tusd: { policyId: string; unit: string };
  vesting: { scriptHash: string; address: string };
  risk: { haircutBps: string; maxOracleAgeMs: number; maxValidityWidthMs: number };
  txs?: Record<string, string>;
};

export type AppConfig = { network: string; networkId: number; deployment: DeploymentRecord | null; chainProxy: string | null };

export type OracleState = { keeper: false } | { keeper: true; num: number; den: number; updatedAt: number; pending: string | null };
