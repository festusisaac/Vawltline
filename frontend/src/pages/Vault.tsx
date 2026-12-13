import { useState, type ReactNode } from "react";
import { Link, useParams } from "react-router-dom";
import { quantityOf, type OracleDatum, type Vault as VaultT, type VawltlineClient } from "vawltline-app-off-chain";

import { useToast } from "../components/toast";
import { useTx } from "../components/tx";
import { Chip, EquityBar, ErrorState, Loading, useAsync } from "../components/ui";
import { api, ApiError, type IndexedVault, type OracleState, type Profile, type VaultEvent } from "../lib/api";
import { chain, withTimeout } from "../lib/chain";
import { ada, ago, date, explorerTx, initials, shortAddr, shortDate, tusd, until, vaultId } from "../lib/format";
import {
  CLOSED_LABEL,
  levels,
  live,
  previewTrade,
  priceText,
  STATE_LABEL,
  STATE_TONE,
  vaultHistory,
  type LiveVault,
} from "../lib/vaults";
import { freshWalletApi, useWallet, type Cip30Api } from "../lib/wallet";

// One vault: the trader's dashboard, the funder's view, or (once closed) the
// settlement summary. Every number comes from the chain with the same maths
// the validator uses; the indexed history adds the activity list.

type Payer = Parameters<VawltlineClient["trade"]>[0];
/**
 * The connected wallet as a transaction payer. Each wallet call is time-limited:
 * a locked or busy wallet extension can leave a call unanswered forever, which
 * would otherwise freeze the "building" step with no message.
 */
export const asPayer = (w: Cip30Api) => {
  // Reconnect once per transaction: an extension's background worker can sleep,
  // leaving the API object from page load unanswered (Lace does this).
  let live: Promise<Cip30Api> | null = null;
  const current = () => (live ??= freshWalletApi(w));
  return new Proxy(w, {
    get(target, prop, receiver) {
      const v = Reflect.get(target, prop, receiver);
      if (typeof v !== "function") return v;
      const call = async (...args: unknown[]) => {
        const a = (await current()) as unknown as Record<PropertyKey, (...x: unknown[]) => unknown>;
        return a[prop].apply(a, args);
      };
      // Signing waits on the person (password, review), so it gets no limit.
      if (prop === "signTx" || prop === "signData") return call;
      return (...args: unknown[]) =>
        withTimeout(
          call(...args),
          30_000,
          `Your wallet didn't answer (${String(prop)}). Open the wallet extension, make sure it's unlocked and on Preprod, then try again.`,
        );
    },
  }) as unknown as Payer;
};


type Loaded =
  | {
      kind: "live";
      client: VawltlineClient;
      haircutBps: bigint;
      maxOracleAgeMs: number;
      lv: LiveVault;
      price: OracleDatum;
      pool: { ada: bigint; tusd: bigint };
      events: VaultEvent[];
      counterpart: Profile | null;
      oracle: OracleState;
    }
  | { kind: "closed"; vault: IndexedVault; events: VaultEvent[] }
  | { kind: "missing" };

async function load(name: string, keyHash: string | null): Promise<Loaded> {
  const { client, record } = await chain();
  const [found, price, history, oracle] = await Promise.all([
    client.findVault(name).catch(() => null),
    client.oraclePrice(),
    vaultHistory(name),
    api<OracleState>("/oracle").catch((): OracleState => ({ keeper: false })),
  ]);
  if (!found) return history ? { kind: "closed", vault: history.vault, events: history.events } : { kind: "missing" };
  const poolUtxo = await client.poolUtxo();
  const lv = live(client, found, price, keyHash);
  const other = lv.role === "funder" ? found.datum.trader : found.datum.funderCredential.hash;
  const counterpart = await api<Profile>(`/profiles/${other}`).catch(() => null);
  return {
    kind: "live",
    client,
    haircutBps: BigInt(record.risk.haircutBps),
    maxOracleAgeMs: record.risk.maxOracleAgeMs,
    lv,
    price,
    pool: { ada: quantityOf(poolUtxo, "lovelace"), tusd: quantityOf(poolUtxo, record.tusd.unit) },
    events: history?.events ?? [],
    counterpart,
    oracle,
  };
}

export function VaultPage() {
  const { name = "" } = useParams();
  const { keyHash } = useWallet();
  const { data, error, loading, reload } = useAsync(() => load(name, keyHash), [name, keyHash], 30_000);

  if (error) {
    return (
      <main className="page">
        <ErrorState error={error} retry={reload} />
      </main>
    );
  }
  if (loading && !data) {
    return (
      <main className="page">
        <Loading />
      </main>
    );
  }
  if (!data || data.kind === "missing") {
    return (
      <main className="page narrow">
        <div className="card empty">
          <h2>Vault not found</h2>
          <p className="muted">No live vault has this name, and it isn't in the indexed history yet. New vaults appear within a minute.</p>
          <Link to="/vaults" className="btn secondary">
            Back to your vaults
          </Link>
        </div>
      </main>
    );
  }
  if (data.kind === "closed") return <SettledView v={data.vault} events={data.events} />;
  return <LiveView d={data} reload={reload} />;
}

// --------------------------------- LIVE --------------------------------------

function LiveView({ d, reload }: { d: Extract<Loaded, { kind: "live" }>; reload: () => Promise<void> }) {
  const { lv, price } = d;
  const v = lv.vault;
  const dt = v.datum;
  const l = levels(v);
  const ageMs = Date.now() - price.updatedAt;
  const stale = ageMs > d.maxOracleAgeMs;

  return (
    <main className="page">
      <Link to="/vaults" className="muted small">
        ← All vaults
      </Link>
      <div className="row center" style={{ margin: "12px 0 8px", gap: 12 }}>
        <h1 style={{ fontSize: 30 }}>
          Vault <span className="mono">{vaultId(dt.vaultName)}</span>
        </h1>
        <Chip tone={STATE_TONE[lv.status]}>{STATE_LABEL[lv.status]}</Chip>
        {lv.role !== "viewer" && <Chip tone="outline">You: {lv.role}</Chip>}
      </div>
      <p className="muted small" style={{ marginBottom: 24 }}>
        <span className="mono">1 tUSD = {priceText(price)} ADA</span> · updated {ago(price.updatedAt)}
        {stale && <span style={{ color: "#A1500A" }}> · too old for trades</span>} ·{" "}
        {Date.now() > dt.expiry ? "Deadline passed" : `Ends in ${until(dt.expiry)}`}
      </p>

      {lv.role === "funder" ? <FunderView d={d} l={l} reload={reload} /> : <TraderView d={d} l={l} reload={reload} />}
    </main>
  );
}

type L = ReturnType<typeof levels>;

function TraderView({ d, l, reload }: { d: Extract<Loaded, { kind: "live" }>; l: L; reload: () => Promise<void> }) {
  const { lv, price } = d;
  const v = lv.vault;
  const delta = lv.equity - l.start;
  const tusdGross = (Number(v.tusd) * Number(price.priceNum)) / Number(price.priceDen);

  return (
    <div className="row" style={{ alignItems: "flex-start" }}>
      <div className="main-col">
        <StateBanner d={d} l={l} reload={reload} />
        <div className="card lg">
          <p className="muted small">Equity (oracle value, {Number(d.haircutBps) / 100}% haircut on tUSD)</p>
          <p className="mono" style={{ fontSize: 40, margin: "6px 0 2px" }}>
            {ada(lv.equity)} <span className="muted" style={{ fontSize: 18 }}>ADA</span>
          </p>
          <p className="mono small" style={{ color: delta >= 0 ? "#047857" : "#BE123C", marginBottom: 28 }}>
            {delta >= 0 ? "+" : "−"}
            {ada(Math.abs(delta))} ({delta >= 0 ? "+" : "−"}
            {Math.abs((delta / l.start) * 100).toFixed(2)}%) vs {ada(l.start, 0)} start
          </p>
          <EquityBar equity={lv.equity} floor={l.floor} restricted={l.restricted} warning={l.warning} start={l.start} target={l.target} />
        </div>

        <div className="row">
          <div className="card" style={{ flex: "1 1 280px" }}>
            <h2 className="section-title">Holdings</h2>
            <div className="kv">
              <span>ADA</span>
              <span className="mono">{ada(v.ada)}</span>
            </div>
            <div className="kv">
              <span>tUSD</span>
              <span className="mono">{tusd(v.tusd)}</span>
            </div>
            <div className="kv">
              <span>tUSD value</span>
              <span className="mono">{ada(tusdGross)} ADA</span>
            </div>
          </div>
          <RulesCard v={v} counterpartLabel="Funder" counterpart={d.counterpart} />
        </div>

        <Activity events={d.events} createdLabel="Funded with" />
      </div>

      <div className="side-col">
        <TradePanel d={d} reload={reload} />
        <SettlementCard d={d} l={l} reload={reload} />
        <MarketSimulator d={d} reload={reload} />
      </div>
    </div>
  );
}

function FunderView({ d, l, reload }: { d: Extract<Loaded, { kind: "live" }>; l: L; reload: () => Promise<void> }) {
  const { lv } = d;
  const v = lv.vault;
  const headroom = lv.equity - l.floor;
  const atTarget = Math.floor(((l.target - l.start) * (10_000 - Number(v.datum.traderSplitBps))) / 10_000);
  const tone = lv.status === "LIQUIDATION" ? "red" : lv.status === "WARNING" || lv.status === "RESTRICTED" ? "amber" : lv.status === "PROFIT_ELIGIBLE" ? "green" : "gray";
  const t = d.counterpart;

  return (
    <div className="row" style={{ alignItems: "flex-start" }}>
      <div className="main-col">
        <div className={`banner ${tone}`}>
          <div style={{ flex: 1 }}>
            <strong>
              {lv.status === "LIQUIDATION"
                ? "The floor is breached. You can liquidate now."
                : lv.status === "PROFIT_ELIGIBLE"
                  ? "The target is hit. The payout is ready."
                  : lv.status === "EXPIRED"
                    ? "The deadline passed. You can settle the vault."
                    : `Equity is ${ada(headroom, 0)} ADA above your floor`}
            </strong>
            <p style={{ marginTop: 4 }}>
              {lv.status === "PROFIT_ELIGIBLE"
                ? "Anyone can trigger it: your capital and profit share come back to you, the trader's share streams through vesting."
                : lv.status === "EXPIRED"
                  ? "Settling returns the funds to you (with the trader's share vested if the vault is in profit and all ADA)."
                  : `If it falls below ${ada(l.floor, 0)} ADA, anyone can liquidate and the remaining funds come back to you. You'll get an alert the moment that's possible.`}
            </p>
          </div>
        </div>

        <div className="card lg">
          <div className="grid-2" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))", gap: 16, marginBottom: 24 }}>
            <Stat label="Capital at risk" value={ada(l.start, 0)} />
            <Stat label="Equity now" value={ada(lv.equity, 0)} />
            <Stat label="Most you can still lose" value={ada(Math.max(0, headroom), 0)} tone="#BE123C" />
            <Stat label="You earn at target" value={`+${ada(atTarget, 0)}`} tone="#047857" />
          </div>
          <EquityBar equity={lv.equity} floor={l.floor} restricted={l.restricted} warning={l.warning} start={l.start} target={l.target} />
        </div>

        <Activity events={d.events} createdLabel="You funded" title="Trader activity" />

        <div className="card">
          <h2 className="section-title">What you can and can't do</h2>
          <Can yes>Liquidate if equity falls below {ada(l.floor, 0)}</Can>
          <Can yes>Settle after {date(v.datum.expiry)} if the trader is gone</Can>
          <Can>Withdraw while the vault is healthy</Can>
          <Can>Change the rules or the split</Can>
        </div>
      </div>

      <div className="side-col">
        <div className="card">
          <h2 className="section-title">Trader</h2>
          <Link to={`/profile/${t?.handle ?? v.datum.trader}`} className="row center" style={{ gap: 12, color: "#14181E" }}>
            <span className="avatar">{initials(t?.handle ?? v.datum.trader)}</span>
            <span style={{ flex: 1 }}>
              <strong>{t?.handle ?? shortAddr(v.datum.trader, 8, 4)}</strong>
              <br />
              <span className="muted small">
                {t ? `${t.record.passed} of ${t.record.challenges} passed · ${ada(t.record.paidOutLovelace, 0)} ADA paid out` : "No public profile"}
              </span>
            </span>
            <span aria-hidden="true">→</span>
          </Link>
        </div>
        <SettlementCard d={d} l={l} reload={reload} title="Actions" />
        <RulesCard v={v} counterpartLabel="Trader" counterpart={t} />
        <div className="card">
          <h2 className="section-title">Alerts for this vault</h2>
          <p className="muted small" style={{ marginBottom: 12 }}>
            Entered warning zone · Liquidation possible · Target hit · Vault closed. They arrive in your inbox.
          </p>
          <Link to="/settings" className="btn secondary block">
            Alert settings
          </Link>
        </div>
      </div>
    </div>
  );
}

const Stat = ({ label, value, tone }: { label: string; value: string; tone?: string }) => (
  <div>
    <p className="muted small">{label}</p>
    <p className="mono" style={{ fontSize: 24, color: tone }}>
      {value}
    </p>
  </div>
);

const Can = ({ yes, children }: { yes?: boolean; children: ReactNode }) => (
  <div className="row center" style={{ gap: 10, padding: "8px 0" }}>
    <span aria-hidden="true" style={{ color: yes ? "#047857" : "#BE123C", width: 16 }}>
      {yes ? "✓" : "✕"}
    </span>
    <span>{children}</span>
  </div>
);

function RulesCard({ v, counterpartLabel, counterpart }: { v: VaultT; counterpartLabel: string; counterpart: Profile | null }) {
  const dt = v.datum;
  const split = Number(dt.traderSplitBps) / 100;
  return (
    <div className="card" style={{ flex: "1 1 280px" }}>
      <h2 className="section-title" style={{ marginBottom: 4 }}>
        Rules
      </h2>
      <p className="muted xs" style={{ marginBottom: 8 }}>
        Enforced on-chain. Cannot be changed.
      </p>
      <div className="kv">
        <span>Floor</span>
        <span className="mono">{ada(dt.minEquity, 0)} ADA</span>
      </div>
      <div className="kv">
        <span>Target</span>
        <span className="mono">{ada(dt.targetEquity, 0)} ADA</span>
      </div>
      <div className="kv">
        <span>Split</span>
        <span className="mono">
          {split} / {100 - split}
        </span>
      </div>
      <div className="kv">
        <span>Deadline</span>
        <span>{date(dt.expiry)}</span>
      </div>
      <div className="kv">
        <span>Payout</span>
        <span>vests {humanMs(dt.payoutVestDurationMs)}</span>
      </div>
      <div className="kv">
        <span>{counterpartLabel}</span>
        <span className="mono">
          {counterpartLabel === "Funder" ? shortAddr(dt.funder) : counterpart?.handle ?? shortAddr(dt.trader, 8, 4)}
        </span>
      </div>
    </div>
  );
}

export function humanMs(ms: number): string {
  const days = ms / 86_400_000;
  if (days >= 1) return `${Math.round(days)} day${Math.round(days) === 1 ? "" : "s"}`;
  const hours = ms / 3_600_000;
  if (hours >= 1) return `${Math.round(hours)} h`;
  return `${Math.max(1, Math.round(ms / 60_000))} min`;
}

function Activity({ events, createdLabel, title = "Activity" }: { events: VaultEvent[]; createdLabel: string; title?: string }) {
  const rows = [...events].sort((a, b) => b.at - a.at);
  return (
    <div className="card">
      <h2 className="section-title">{title}</h2>
      {rows.length === 0 ? (
        <p className="muted small">No activity indexed yet. New transactions appear within a minute.</p>
      ) : (
        rows.map((e) => (
          <div key={e.tx + e.kind} className="list-row">
            <Chip tone={e.kind === "buy" || e.kind === "sell" ? "outline" : e.kind === "liquidate" ? "red" : e.kind === "payout" ? "green" : "gray"}>
              {EVENT_LABEL[e.kind]}
            </Chip>
            <span className="mono small" style={{ flex: 1 }}>
              {e.kind === "buy"
                ? `${ada(-e.ada_delta)} ADA → ${tusd(e.tusd_delta)} tUSD`
                : e.kind === "sell"
                  ? `${tusd(-e.tusd_delta)} tUSD → ${ada(e.ada_delta)} ADA`
                  : e.kind === "created"
                    ? `${createdLabel} ${ada(e.ada_after)} ADA`
                    : "Vault closed"}
            </span>
            <span className="muted small">{ago(e.at)}</span>
            <a href={explorerTx(e.tx)} target="_blank" rel="noreferrer" className="small">
              View tx ↗
            </a>
          </div>
        ))
      )}
    </div>
  );
}

const EVENT_LABEL: Record<VaultEvent["kind"], string> = {
  created: "Created",
  buy: "Buy",
  sell: "Sell",
  payout: "Payout",
  liquidate: "Liquidated",
  settle: "Settled",
};

function StateBanner({ d, l, reload }: { d: Extract<Loaded, { kind: "live" }>; l: L; reload: () => Promise<void> }) {
  const { lv } = d;
  const settle = useSettle(d, reload);
  const { share, funderAmount } = d.client.split(lv.vault);
  const vest = humanMs(lv.vault.datum.payoutVestDurationMs);
  switch (lv.status) {
    case "PROFIT_ELIGIBLE":
      return (
        <div className="banner green">
          <div style={{ flex: 1 }}>
            <strong>Target hit. The payout is ready.</strong>
            <p style={{ marginTop: 4 }}>
              Anyone can trigger it. You get {ada(share)} ADA streamed over {vest}; the funder gets {ada(funderAmount)} ADA.
            </p>
          </div>
          <button type="button" className="btn primary" onClick={() => settle("payout")}>
            Trigger payout
          </button>
        </div>
      );
    case "RESTRICTED":
      return (
        <div className="banner amber">
          <div style={{ flex: 1 }}>
            <strong>Restricted: only risk-reducing trades.</strong>
            <p style={{ marginTop: 4 }}>
              Equity is below {ada(l.restricted, 0)} ADA. The vault will reject any trade that buys more tUSD. Selling tUSD back to ADA is allowed. If equity
              falls below {ada(l.floor, 0)} ADA, anyone can liquidate.
            </p>
          </div>
        </div>
      );
    case "WARNING":
      return (
        <div className="banner amber">
          <div style={{ flex: 1 }}>
            <strong>Warning: equity is close to the floor.</strong>
            <p style={{ marginTop: 4 }}>
              {ada(lv.equity - l.floor, 0)} ADA above the {ada(l.floor, 0)} ADA floor. Below {ada(l.restricted, 0)} ADA only selling tUSD is allowed.
            </p>
          </div>
        </div>
      );
    case "LIQUIDATION":
      return (
        <div className="banner red">
          <div style={{ flex: 1 }}>
            <strong>The floor was breached.</strong>
            <p style={{ marginTop: 4 }}>
              Equity is below {ada(l.floor, 0)} ADA using the oracle price. Anyone can now liquidate: all remaining ADA and tUSD go to the funder. Trading is
              closed.
            </p>
          </div>
          <button type="button" className="btn danger-solid" onClick={() => settle("liquidate")}>
            Liquidate vault
          </button>
        </div>
      );
    case "EXPIRED":
      return (
        <div className="banner gray">
          <div style={{ flex: 1 }}>
            <strong>The deadline has passed.</strong>
            <p style={{ marginTop: 4 }}>
              Anyone can settle the vault. If it holds only ADA and is in profit, your share is vested like a payout; otherwise everything returns to the
              funder.
            </p>
          </div>
          <button type="button" className="btn dark" onClick={() => settle("settle")}>
            Settle vault
          </button>
        </div>
      );
    default:
      return null;
  }
}

type SettleKind = "payout" | "liquidate" | "settle";

function useSettle(d: Extract<Loaded, { kind: "live" }>, reload: () => Promise<void>) {
  const { api: walletApi } = useWallet();
  const run = useTx();
  const toast = useToast();
  return (kind: SettleKind) => {
    if (!walletApi) {
      toast("Connect a wallet to submit this transaction", { tone: "warn", link: { to: "/connect", label: "Connect" } });
      return;
    }
    const v = d.lv.vault;
    const payer = asPayer(walletApi);
    const { share, funderAmount } = d.client.split(v);
    const label = { payout: "Trigger payout", liquidate: "Liquidate vault", settle: "Settle vault" }[kind];
    run({
      title: label,
      rows:
        kind === "payout"
          ? [
              { label: "Trader share (vested)", value: `${ada(share)} ADA` },
              { label: "To the funder", value: `${ada(funderAmount)} ADA` },
            ]
          : [
              { label: "Vault ADA", value: `${ada(v.ada)} ADA` },
              { label: "Vault tUSD", value: `${tusd(v.tusd)} tUSD` },
              { label: "Goes to", value: kind === "liquidate" ? "The funder" : "As the rules say" },
            ],
      note: "Anyone may submit this. You pay only the network fee.",
      build: () => (kind === "payout" ? d.client.payout(payer, v) : kind === "liquidate" ? d.client.liquidate(payer, v) : d.client.settleExpired(payer, v)),
      successTitle: kind === "payout" ? "Payout triggered" : kind === "liquidate" ? "Vault liquidated" : "Vault settled",
      successDetail: kind === "payout" ? "The trader's share is in Linear Vesting. Claim it from Payouts." : "The vault is closed.",
      explainRejection:
        kind === "payout"
          ? "A payout needs the vault to hold only ADA, at or above the target."
          : kind === "liquidate"
            ? "Liquidation needs equity below the floor at a fresh oracle price."
            : "Settling needs the deadline to have passed.",
      onConfirmed: () => reload(),
    });
  };
}

function SettlementCard({ d, l, reload, title = "Settlement" }: { d: Extract<Loaded, { kind: "live" }>; l: L; reload: () => Promise<void>; title?: string }) {
  const settle = useSettle(d, reload);
  const [why, setWhy] = useState<string | null>(null);
  const st = d.lv.status;
  const expiry = d.lv.vault.datum.expiry;
  const items: { kind: SettleKind; label: string; when: string; ok: boolean; notYet: string; cls: string }[] = [
    {
      kind: "payout",
      label: "Trigger payout",
      when: `At ${ada(l.target, 0)} ADA, all ADA`,
      ok: st === "PROFIT_ELIGIBLE",
      notYet: `Not yet: the vault needs at least ${ada(l.target, 0)} ADA and no tUSD.`,
      cls: "primary",
    },
    {
      kind: "liquidate",
      label: "Liquidate",
      when: `Below ${ada(l.floor, 0)} ADA`,
      ok: st === "LIQUIDATION",
      notYet: `Not yet: equity is ${ada(d.lv.equity - l.floor, 0)} ADA above the floor.`,
      cls: "danger",
    },
    {
      kind: "settle",
      label: "Settle",
      when: `After ${shortDate(expiry)}`,
      ok: st === "EXPIRED",
      notYet: `Not yet: the deadline is ${date(expiry)}.`,
      cls: "secondary",
    },
  ];
  return (
    <div className="card">
      <h2 className="section-title" style={{ marginBottom: 4 }}>
        {title}
      </h2>
      <p className="muted xs" style={{ marginBottom: 12 }}>
        Anyone can trigger these when the rules allow.
      </p>
      <div className="stack tight">
        {items.map((i) => (
          <div key={i.kind} className="row center" style={{ gap: 12 }}>
            <button
              type="button"
              className={`btn ${i.ok ? i.cls : "ghost"}`}
              style={{ minWidth: 150 }}
              onClick={() => (i.ok ? settle(i.kind) : setWhy(i.notYet))}
            >
              {i.label}
            </button>
            <span className="muted small">{i.when}</span>
          </div>
        ))}
      </div>
      {why && (
        <p className="hint" style={{ marginTop: 12 }} role="status">
          {why}
        </p>
      )}
    </div>
  );
}

function TradePanel({ d, reload }: { d: Extract<Loaded, { kind: "live" }>; reload: () => Promise<void> }) {
  const { api: walletApi } = useWallet();
  const run = useTx();
  const [side, setSide] = useState<"buy" | "sell">("buy");
  const [amount, setAmount] = useState("");
  const v = d.lv.vault;
  const isTrader = d.lv.role === "trader";
  const units = BigInt(Math.max(0, Math.floor((Number(amount) || 0) * 1e6)));
  const p = previewTrade(v, d.price, d.haircutBps, d.maxOracleAgeMs, d.pool, side, units);
  const avail = side === "buy" ? `${ada(v.ada)} ADA` : `${tusd(v.tusd)} tUSD`;

  const submit = () => {
    if (!walletApi) return;
    const payer = asPayer(walletApi);
    run({
      title: "Confirm trade",
      rows: [
        { label: side === "buy" ? "Vault pays" : "Vault sells", value: side === "buy" ? `${ada(p.lovelace)} ADA` : `${tusd(-p.tusdDelta)} tUSD` },
        { label: "Vault receives", value: side === "buy" ? `${tusd(p.tusdDelta)} tUSD` : `${ada(p.lovelace)} ADA` },
        { label: "Equity after", value: `${ada(p.equityAfter)} ADA` },
      ],
      note: "Within the vault rules. The validator checks it again on-chain.",
      build: () => d.client.trade(payer, v, p.tusdDelta),
      successTitle: "Trade confirmed",
      explainRejection: "The vault validator refused this trade, so it never reached the chain.",
      onConfirmed: () => {
        setAmount("");
        return reload();
      },
    });
  };

  return (
    <div className="card">
      <h2 className="section-title">Trade</h2>
      <div className="segmented" role="group" aria-label="Trade side" style={{ marginBottom: 16 }}>
        {(["buy", "sell"] as const).map((s) => (
          <button key={s} type="button" aria-pressed={side === s} onClick={() => setSide(s)}>
            {s === "buy" ? "Buy tUSD" : "Sell tUSD"}
          </button>
        ))}
      </div>
      <div className="field">
        <label htmlFor="trade-amount">{side === "buy" ? "Spend" : "Sell"}</label>
        <div className="row center" style={{ gap: 8, flexWrap: "nowrap" }}>
          <input
            id="trade-amount"
            className="input big mono"
            inputMode="decimal"
            placeholder="0.00"
            value={amount}
            onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))}
          />
          <span className="muted">{side === "buy" ? "ADA" : "tUSD"}</span>
        </div>
        <button
          type="button"
          className="link-btn hint"
          style={{ alignSelf: "flex-start" }}
          onClick={() => setAmount(String((Number(side === "buy" ? v.ada - 2_000_000n : v.tusd) / 1e6).toFixed(2)))}
        >
          Available: {avail}
        </button>
      </div>
      <div className="kv" style={{ marginTop: 12 }}>
        <span>You'll receive</span>
        <span className="mono">{units > 0n ? (side === "buy" ? `~${tusd(p.tusdDelta)} tUSD` : `~${ada(p.lovelace)} ADA`) : "—"}</span>
      </div>
      <div className="kv">
        <span>Equity after</span>
        <span className="mono">{units > 0n ? `${ada(p.equityAfter)} ADA` : "—"}</span>
      </div>
      {units > 0n && (
        <p className="small" style={{ color: p.problem ? "#BE123C" : "#047857", margin: "8px 0" }} role="status">
          {p.problem ?? "✓ Within the vault rules"}
        </p>
      )}
      <button
        type="button"
        className="btn primary block"
        style={{ marginTop: 8 }}
        disabled={!isTrader || !walletApi || units <= 0n || Boolean(p.problem)}
        onClick={submit}
      >
        {!walletApi ? "Connect a wallet to trade" : !isTrader ? "Only the trader can trade" : side === "buy" ? "Buy tUSD" : "Sell tUSD"}
      </button>
      <p className="hint" style={{ marginTop: 10 }}>
        Every trade is checked by the vault validator. Fees are paid from your wallet.
      </p>
    </div>
  );
}

function MarketSimulator({ d, reload }: { d: Extract<Loaded, { kind: "live" }>; reload: () => Promise<void> }) {
  const { signedIn } = useWallet();
  const toast = useToast();
  const current = Number(d.price.priceNum) / Number(d.price.priceDen);
  const [value, setValue] = useState(current.toFixed(2));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const keeper = d.oracle.keeper ? d.oracle : null;

  const update = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const { txHash } = await api<{ txHash: string }>("/oracle/price", { method: "POST", body: { price: Number(value) } });
      toast("Price update submitted. It takes effect when the block lands (about 20 s).");
      setMsg(`Submitted ${txHash.slice(0, 8)}…`);
      setTimeout(() => void reload(), 25_000);
    } catch (err) {
      setMsg(err instanceof ApiError ? err.message : "The price update failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card dashed-amber">
      <div className="row center" style={{ justifyContent: "space-between", gap: 8 }}>
        <h2 style={{ fontSize: 16 }}>Market simulator</h2>
        <Chip tone="amber">Mock oracle · demo only</Chip>
      </div>
      <p className="muted xs" style={{ margin: "6px 0 14px" }}>
        Production uses Charli3 or Orcfax. Here the operator's demo feed moves the price, up to 25% per update.
      </p>
      {!keeper ? (
        <p className="small muted">The demo price feed isn't running on this server, so the price only changes when the operator updates it.</p>
      ) : (
        <>
          <div className="row center" style={{ gap: 8, flexWrap: "nowrap" }}>
            <input
              aria-label="New price, ADA per tUSD"
              className="input mono"
              inputMode="decimal"
              value={value}
              onChange={(e) => setValue(e.target.value.replace(/[^0-9.]/g, ""))}
            />
            <span className="muted small" style={{ whiteSpace: "nowrap" }}>
              ADA / tUSD
            </span>
          </div>
          <button type="button" className="btn warn block" style={{ marginTop: 10 }} disabled={busy || !signedIn || Boolean(keeper.pending)} onClick={update}>
            {keeper.pending ? "Update on its way…" : busy ? "Submitting…" : signedIn ? "Update price" : "Sign in to move the price"}
          </button>
          {msg && (
            <p className="hint" style={{ marginTop: 8 }} role="status">
              {msg}
            </p>
          )}
        </>
      )}
    </div>
  );
}

// -------------------------------- CLOSED -------------------------------------

function SettledView({ v, events }: { v: IndexedVault; events: VaultEvent[] }) {
  const { keyHash } = useWallet();
  const role = keyHash === v.trader_key_hash ? "trader" : keyHash === v.funder_key_hash ? "funder" : null;
  const final = v.trader_paid + v.funder_paid;
  const trades = events.filter((e) => e.kind === "buy" || e.kind === "sell");
  const tone = v.status === "paid_out" ? "green" : v.status === "liquidated" ? "red" : "gray";
  const label = v.status === "settled" && Date.now() > v.expiry ? "Expired" : CLOSED_LABEL[v.status];

  const split: { label: string; amount: number; color: string }[] =
    v.trader_paid > 0
      ? [
          { label: "Funder capital returned", amount: Math.min(v.initial_equity, v.funder_paid), color: "#3A424C" },
          {
            label: `Funder profit share (${100 - v.split_bps / 100}%)`,
            amount: Math.max(0, v.funder_paid - v.initial_equity),
            color: "#047857",
          },
          { label: `Trader payout via vesting (${v.split_bps / 100}%)`, amount: v.trader_paid, color: "#34A37B" },
        ]
      : [
          { label: "Returned to funder", amount: v.funder_paid, color: "#3A424C" },
          { label: "Trader payout", amount: 0, color: "#34A37B" },
        ];

  const summary =
    v.status === "paid_out"
      ? `Target hit${v.closed_at ? ` on ${shortDate(v.closed_at)}` : ""}. Profit split automatically, trader share streamed through vesting.`
      : v.status === "liquidated"
        ? `Equity fell below the ${ada(v.min_equity, 0)} ADA floor. Someone submitted a liquidation and the remaining funds went to the funder.`
        : v.trader_paid > 0
          ? "The deadline passed with the vault in profit and all ADA. Settled like a payout."
          : "The deadline passed below target. Settled by anyone after expiry; funds returned to the funder.";

  const timeline = [
    { label: "Vault funded", when: v.created_at, dot: "#C9C1B2" },
    ...(trades.length
      ? [{ label: `${trades.length} trade${trades.length === 1 ? "" : "s"}`, when: trades[trades.length - 1]!.at, dot: "#C9C1B2" }]
      : []),
    {
      label: v.status === "paid_out" ? "Target hit, payout triggered" : v.status === "liquidated" ? "Liquidated by anyone" : "Settled",
      when: v.closed_at ?? v.created_at,
      dot: v.status === "paid_out" ? "#047857" : v.status === "liquidated" ? "#E11D48" : "#5B6470",
    },
  ];

  return (
    <main className="page medium">
      <Link to="/vaults" className="muted small">
        ← All vaults
      </Link>
      <div className="row center" style={{ margin: "12px 0 8px", gap: 12 }}>
        <h1 style={{ fontSize: 30 }}>
          Vault <span className="mono">{vaultId(v.name)}</span>
        </h1>
        <Chip tone={tone}>{label}</Chip>
        {role && <Chip tone="outline">You: {role}</Chip>}
      </div>
      <p className="muted" style={{ marginBottom: 24, maxWidth: 640 }}>
        {summary}
      </p>
      <div className="row" style={{ alignItems: "flex-start" }}>
        <div className="main-col">
          <div className="card lg">
            <p className="muted small">Final value distributed</p>
            <p className="mono" style={{ fontSize: 36, margin: "6px 0 20px" }}>
              {ada(final)} <span className="muted" style={{ fontSize: 16 }}>ADA</span>
              {v.tusd > 0 && v.status === "liquidated" && <span className="muted" style={{ fontSize: 16 }}> + {tusd(v.tusd)} tUSD</span>}
            </p>
            <div style={{ display: "flex", height: 12, borderRadius: 6, overflow: "hidden", background: "#F1EEE7", marginBottom: 16 }}>
              {split.map((s) => (
                <div key={s.label} style={{ width: `${final ? (s.amount / final) * 100 : 0}%`, background: s.color }} />
              ))}
            </div>
            {split.map((s) => (
              <div key={s.label} className="kv">
                <span className="row center" style={{ gap: 8 }}>
                  <span className="dot" style={{ background: s.color }} />
                  {s.label}
                </span>
                <span className="mono">{ada(s.amount)} ADA</span>
              </div>
            ))}
            <p className="hint" style={{ marginTop: 12 }}>
              The beta charges no protocol fee. A 2% fee on profit is planned for mainnet.
            </p>
          </div>
        </div>
        <div className="side-col">
          <div className="card">
            <h2 className="section-title">Timeline</h2>
            {timeline.map((t, i) => (
              <div key={i} className="row" style={{ gap: 12, paddingBottom: 14, flexWrap: "nowrap" }}>
                <span className="dot" style={{ background: t.dot, marginTop: 6, flexShrink: 0 }} />
                <span style={{ flex: 1 }}>{t.label}</span>
                <span className="muted small">{shortDate(t.when)}</span>
              </div>
            ))}
            {v.closed_tx && (
              <a href={explorerTx(v.closed_tx)} target="_blank" rel="noreferrer" className="small">
                View closing tx ↗
              </a>
            )}
          </div>
          {role === "trader" && v.trader_paid > 0 && (
            <Link to="/payouts" className="btn primary block">
              Claim from Payouts
            </Link>
          )}
          {role === "funder" ? (
            <Link to={v.status === "paid_out" ? `/create?trader=${v.trader_key_hash}` : "/offers/new"} className="btn secondary block">
              {v.status === "paid_out" ? "Fund this trader again" : "Post a new offer"}
            </Link>
          ) : (
            <Link to="/vaults" className="btn secondary block">
              Back to your vaults
            </Link>
          )}
        </div>
      </div>
    </main>
  );
}
