import { deserializeAddress } from "@meshsdk/core";
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";

import { NeedWallet } from "../components/Shell";
import { useTx } from "../components/tx";
import { Chip } from "../components/ui";
import { api, type Application, type Profile } from "../lib/api";
import { chain } from "../lib/chain";
import { ada, shortAddr } from "../lib/format";
import { useWallet } from "../lib/wallet";
import { asPayer } from "./Vault";

// Fund a vault: the funder locks capital and fixes the rules in the datum.
// Pre-filled from an approved application (?application=ID) or a trader
// (?trader=keyHash|handle|address).

const DAY = 86_400_000;
const VESTING = [
  { label: "7 days", ms: 7 * DAY, recovery: 30 * DAY },
  { label: "1 day", ms: DAY, recovery: 7 * DAY },
  { label: "5 minutes (demo)", ms: 5 * 60_000, recovery: DAY },
];
/** Restricted mode starts 15% of the way from the floor to the capital. */
const RESTRICTED_FRACTION = 0.15;

const ADA = 1_000_000;
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** A trader given as a key hash, an address or a handle → key hash. */
async function resolveTrader(input: string): Promise<{ keyHash: string; label: string } | null> {
  const s = input.trim();
  if (/^[0-9a-f]{56}$/i.test(s)) return { keyHash: s.toLowerCase(), label: shortAddr(s, 8, 4) };
  if (/^addr/.test(s)) {
    try {
      const h = deserializeAddress(s).pubKeyHash;
      return h ? { keyHash: h, label: shortAddr(s) } : null;
    } catch {
      return null;
    }
  }
  if (s.length >= 3) {
    const p = await api<Profile>(`/profiles/${encodeURIComponent(s.replace(/^@/, ""))}`).catch(() => null);
    if (p) return { keyHash: p.keyHash, label: p.handle ?? s };
  }
  return null;
}

export function CreatePage() {
  const { address, api: walletApi, keyHash } = useWallet();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const run = useTx();

  const [traderInput, setTraderInput] = useState(params.get("trader") ?? "");
  const [trader, setTrader] = useState<{ keyHash: string; label: string } | null>(null);
  const [fromApp, setFromApp] = useState<Application | null>(null);
  const [cap, setCap] = useState("1000");
  const [dd, setDd] = useState("10");
  const [pt, setPt] = useState("10");
  const [split, setSplit] = useState(80);
  const [deadline, setDeadline] = useState(isoDay(Date.now() + 30 * DAY));
  const [vest, setVest] = useState(0);

  // Pre-fill from an approved application.
  useEffect(() => {
    const id = params.get("application");
    if (!id) return;
    void api<Application[]>("/me/received-applications")
      .then((apps) => {
        const a = apps.find((x) => String(x.id) === id);
        if (!a) return;
        setFromApp(a);
        setTraderInput(a.traderAddress);
        setCap(String(a.offer.capitalAda));
        setDd(String(a.offer.drawdownPct));
        setPt(String(a.offer.targetPct));
        setSplit(a.offer.splitBps / 100);
        setDeadline(isoDay(Date.now() + a.offer.durationDays * DAY));
        const v = VESTING.findIndex((x) => x.ms === a.offer.vestMs);
        if (v >= 0) setVest(v);
      })
      .catch(() => {});
  }, [params]);

  useEffect(() => {
    let live = true;
    void resolveTrader(traderInput).then((t) => live && setTrader(t));
    return () => {
      live = false;
    };
  }, [traderInput]);

  const capN = Number(cap) || 0;
  const ddN = Number(dd) || 0;
  const ptN = Number(pt) || 0;
  const floor = Math.floor(capN * (1 - ddN / 100) * ADA);
  const target = Math.ceil(capN * (1 + ptN / 100) * ADA);
  const capL = Math.round(capN * ADA);
  const restricted = floor + Math.floor((capL - floor) * RESTRICTED_FRACTION);
  const traderEarns = Math.floor(((target - capL) * split) / 100);
  const expiry = new Date(`${deadline}T23:59:00`).getTime();

  const err = useMemo(() => {
    if (!trader) return traderInput ? "Enter a trader's address, key hash or handle we can find." : "Choose a trader.";
    if (trader.keyHash === keyHash) return "You can't fund yourself here. Break the Vault has a practice vault for that.";
    if (capN < 100) return "Enter at least 100 ADA.";
    if (ddN <= 0 || ddN >= 100) return "Drawdown must be between 0 and 100%.";
    if (ptN <= 0) return "Profit target must be above 0%.";
    if (split <= 0 || split > 100) return "The trader's share must be between 1 and 100%.";
    if (!(expiry > Date.now() + 3_600_000)) return "The deadline must be at least an hour away.";
    return null;
  }, [trader, traderInput, keyHash, capN, ddN, ptN, split, expiry]);

  if (!address || !walletApi) {
    return (
      <main className="page narrow">
        <h1 style={{ fontSize: 32, marginBottom: 24 }}>Fund a vault</h1>
        <NeedWallet title="Connect to fund a vault" body="The funder's wallet locks the capital and signs the vault's creation." />
      </main>
    );
  }

  const create = () => {
    if (err || !trader) return;
    const payer = asPayer(walletApi);
    const v = VESTING[vest]!;
    let vaultName = "";
    run({
      title: "Create vault",
      rows: [
        { label: "Trader", value: trader.label },
        { label: "You lock", value: `${ada(capL)} ADA` },
        { label: "Floor / target", value: `${ada(floor, 0)} / ${ada(target, 0)} ADA` },
        { label: "Split", value: `${split} / ${100 - split}` },
      ],
      note: "The rules go into the vault's datum. Nobody can change them, including you.",
      build: async () => {
        const { client } = await chain();
        const r = await client.createVault(payer, {
          trader: trader.keyHash,
          initialEquity: BigInt(capL),
          minEquity: BigInt(floor),
          restrictedEquity: BigInt(restricted),
          targetEquity: BigInt(target),
          traderSplitBps: BigInt(split * 100),
          expiry,
          payoutVestDurationMs: v.ms,
          payoutRecoveryDelayMs: v.recovery,
        });
        vaultName = r.vaultName;
        return r.tx;
      },
      successTitle: "Vault created",
      successDetail: "The capital is locked under the vault's rules. The trader can start trading now.",
      confirmLabel: "Create vault",
      onConfirmed: () => navigate(`/vaults/${vaultName}`),
    });
  };

  return (
    <main className="page medium">
      <Chip tone="outline">You are the funder</Chip>
      <h1 style={{ fontSize: 32, margin: "12px 0 6px" }}>Fund a vault</h1>
      <p className="muted" style={{ marginBottom: 28 }}>
        Lock capital and set the rules. Once created, nobody can change them, including you.
      </p>

      <div className="row" style={{ alignItems: "flex-start" }}>
        <div className="main-col">
          <div className="card lg stack">
            <div className="field">
              <label htmlFor="trader">Trader address</label>
              <input
                id="trader"
                className="input mono"
                placeholder="addr_test1…, key hash or handle"
                value={traderInput}
                onChange={(e) => {
                  setTraderInput(e.target.value);
                  setFromApp(null);
                }}
              />
              <span className="hint">
                {fromApp
                  ? `Pre-filled from ${fromApp.trader.handle ?? "the trader"}'s approved application to “${fromApp.offer.name}”.`
                  : trader
                    ? `Trader key ${shortAddr(trader.keyHash, 8, 4)}`
                    : "Paste an address, or pick a trader from the marketplace."}{" "}
                <Link to="/marketplace?tab=traders">Choose another trader</Link>
              </span>
            </div>

            <div className="grid-2" style={{ gap: 20 }}>
              <div className="field">
                <label htmlFor="cap">Capital</label>
                <div className="row center tight" style={{ flexWrap: "nowrap" }}>
                  <input id="cap" className="input mono" inputMode="decimal" value={cap} onChange={(e) => setCap(e.target.value.replace(/[^0-9.]/g, ""))} />
                  <span className="muted">ADA</span>
                </div>
              </div>
              <div className="field">
                <label htmlFor="dd">Max drawdown</label>
                <div className="row center tight" style={{ flexWrap: "nowrap" }}>
                  <input id="dd" className="input mono" inputMode="decimal" value={dd} onChange={(e) => setDd(e.target.value.replace(/[^0-9.]/g, ""))} />
                  <span className="muted">%</span>
                </div>
                <span className="hint mono">Floor {ada(floor, 0)} ADA</span>
              </div>
              <div className="field">
                <label htmlFor="pt">Profit target</label>
                <div className="row center tight" style={{ flexWrap: "nowrap" }}>
                  <input id="pt" className="input mono" inputMode="decimal" value={pt} onChange={(e) => setPt(e.target.value.replace(/[^0-9.]/g, ""))} />
                  <span className="muted">%</span>
                </div>
                <span className="hint mono">Target {ada(target, 0)} ADA</span>
              </div>
              <div className="field">
                <label htmlFor="deadline">Deadline</label>
                <input id="deadline" type="date" className="input" value={deadline} min={isoDay(Date.now() + DAY)} onChange={(e) => setDeadline(e.target.value)} />
              </div>
            </div>

            <div className="field">
              <label htmlFor="split">
                Trader's share of profit{" "}
                <span className="mono" style={{ color: "#14181E" }}>
                  {split}% / {100 - split}%
                </span>
              </label>
              <input id="split" type="range" min={5} max={95} step={5} value={split} onChange={(e) => setSplit(Number(e.target.value))} style={{ accentColor: "#047857" }} />
            </div>

            <div className="field">
              <span className="label">Payout vesting period</span>
              <div className="segmented" role="group" aria-label="Payout vesting period">
                {VESTING.map((v, i) => (
                  <button key={v.label} type="button" aria-pressed={vest === i} onClick={() => setVest(i)}>
                    {v.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>

        <div className="side-col">
          <div className="card">
            <h2 className="section-title">What you're agreeing to</h2>
            <Agree icon="↓">
              The trader can lose up to <b className="mono">{ada(capL - floor, 0)} ADA</b> before the vault can be liquidated.
            </Agree>
            <Agree icon="↑">
              At <b className="mono">{ada(target, 0)} ADA</b>, the trader earns <b className="mono">{ada(traderEarns, 0)} ADA</b>, streamed over{" "}
              {VESTING[vest]!.label.replace(" (demo)", "")}.
            </Agree>
            <Agree icon="↩">
              You get <b className="mono">{ada(target - traderEarns, 0)} ADA</b> back.
            </Agree>
            <Agree icon="!">You can't withdraw before the deadline unless the floor is breached.</Agree>
            <div className="kv" style={{ marginTop: 8 }}>
              <span>Protocol fee</span>
              <span className="small">None in the beta (2% of profit planned for mainnet)</span>
            </div>
            <div className="kv">
              <span>You lock now</span>
              <span className="mono">{ada(capL, 0)} ADA + fees</span>
            </div>
            <p className="small" style={{ color: err ? "#BE123C" : "#047857", margin: "12px 0" }} role="status">
              {err ?? "Ready to create."}
            </p>
            <button type="button" className="btn primary block lg" disabled={Boolean(err)} onClick={create}>
              Create vault
            </button>
            <p className="hint" style={{ marginTop: 10 }}>
              Your wallet will ask you to sign. The vault gets a unique NFT so it can't be copied.
            </p>
          </div>
        </div>
      </div>
    </main>
  );
}

const Agree = ({ icon, children }: { icon: string; children: React.ReactNode }) => (
  <div className="row" style={{ gap: 12, padding: "8px 0", flexWrap: "nowrap" }}>
    <span aria-hidden="true" className="mono" style={{ width: 18, color: "#5B6470" }}>
      {icon}
    </span>
    <span className="small">{children}</span>
  </div>
);
