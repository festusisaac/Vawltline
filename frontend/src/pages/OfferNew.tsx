import { useState } from "react";
import { Link } from "react-router-dom";

import { NeedSignIn } from "../components/Shell";
import { useToast } from "../components/toast";
import { Chip, Segmented, useAsync } from "../components/ui";
import { api, ApiError, type Offer } from "../lib/api";
import { initials } from "../lib/format";
import { useWallet } from "../lib/wallet";

// Post a funding offer (off-chain). Each approval later opens a vault with
// exactly these rules; capital is only locked when the funder funds a vault.

const DAY = 86_400_000;

export function OfferNewPage() {
  const { signedIn } = useWallet();
  const toast = useToast();
  const [name, setName] = useState("");
  const [cap, setCap] = useState("5000");
  const [slots, setSlots] = useState("1");
  const [dd, setDd] = useState("10");
  const [pt, setPt] = useState("10");
  const [duration, setDuration] = useState("30");
  const [split, setSplit] = useState(80);
  const [vest, setVest] = useState(String(7 * DAY));
  const [minPassed, setMinPassed] = useState("0");
  const [entry, setEntry] = useState("0");
  const [visibility, setVisibility] = useState<"public" | "invite">("public");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const mine = useAsync(() => (signedIn ? api<Offer[]>("/me/offers") : Promise.resolve([])), [signedIn]);

  if (!signedIn) {
    return (
      <main className="page narrow">
        <h1 style={{ fontSize: 32, marginBottom: 24 }}>Post a funding offer</h1>
        <NeedSignIn what="post offers" />
      </main>
    );
  }

  const capN = Number(cap) || 0;
  const slotsN = Number(slots);
  const ddN = Number(dd);
  const ptN = Number(pt);
  const loss = (capN * ddN) / 100;
  const win = (capN * ptN * (100 - split)) / 10_000;

  const post = async () => {
    setBusy(true);
    setErr(null);
    try {
      await api("/offers", {
        method: "POST",
        body: {
          name: name.trim() || "Untitled offer",
          capitalAda: Math.round(capN),
          slots: slotsN,
          drawdownPct: ddN,
          targetPct: ptN,
          durationDays: Number(duration),
          splitBps: split * 100,
          vestMs: Number(vest),
          minPassed: Number(minPassed),
          entryAda: Math.round(Number(entry) || 0),
          entryKind: "fee",
          visibility,
        },
      });
      toast("Offer posted", { link: { to: "/marketplace", label: "View" } });
      setName("");
      await mine.reload();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : "Couldn't post the offer");
    } finally {
      setBusy(false);
    }
  };

  const setStatus = async (o: Offer, status: Offer["status"]) => {
    try {
      await api(`/offers/${o.id}`, { method: "PATCH", body: { status } });
      await mine.reload();
    } catch (e) {
      toast(e instanceof ApiError ? e.message : "Couldn't update the offer", { tone: "warn" });
    }
  };

  const opts = (xs: [string, string][]) => xs.map(([value, label]) => ({ value, label }));

  return (
    <main className="page">
      <Chip tone="outline">You are the funder</Chip>
      <h1 style={{ fontSize: 32, margin: "12px 0 6px" }}>Post a funding offer</h1>
      <p className="muted" style={{ marginBottom: 28, maxWidth: 760 }}>
        Set your terms once. Traders apply, you approve, and each approval opens a vault with exactly these rules. Posting is free; capital is only locked
        when you fund a vault.
      </p>
      <div className="row" style={{ alignItems: "flex-start" }}>
        <div className="main-col">
          <div className="card lg stack">
            <h2 className="section-title" style={{ margin: 0 }}>
              Offer
            </h2>
            <div className="field">
              <label htmlFor="oname">Offer name</label>
              <input id="oname" className="input" maxLength={60} placeholder="e.g. Nova Capital" value={name} onChange={(e) => setName(e.target.value)} />
            </div>
            <div className="grid-2" style={{ gap: 20 }}>
              <div className="field">
                <label htmlFor="ocap">Capital per trader</label>
                <div className="row center tight" style={{ flexWrap: "nowrap" }}>
                  <input id="ocap" className="input mono" inputMode="numeric" value={cap} onChange={(e) => setCap(e.target.value.replace(/[^0-9]/g, ""))} />
                  <span className="muted">ADA</span>
                </div>
              </div>
              <div className="field">
                <span className="label">Traders to fund</span>
                <Segmented label="Traders to fund" value={slots} onChange={setSlots} options={opts([["1", "1"], ["3", "3"], ["5", "5"], ["10", "10"]])} />
              </div>
            </div>

            <h2 className="section-title" style={{ margin: "8px 0 0" }}>
              Rules (locked on-chain per vault)
            </h2>
            <div className="field">
              <span className="label">Max drawdown</span>
              <Segmented label="Max drawdown" value={dd} onChange={setDd} options={opts([["6", "6%"], ["8", "8%"], ["10", "10%"], ["12", "12%"]])} />
            </div>
            <div className="field">
              <span className="label">Profit target</span>
              <Segmented label="Profit target" value={pt} onChange={setPt} options={opts([["8", "+8%"], ["10", "+10%"], ["12", "+12%"]])} />
            </div>
            <div className="field">
              <span className="label">Duration</span>
              <Segmented label="Duration" value={duration} onChange={setDuration} options={opts([["14", "14 days"], ["30", "30 days"], ["45", "45 days"]])} />
            </div>
            <div className="field">
              <label htmlFor="osplit">
                Trader's share of profit{" "}
                <span className="mono" style={{ color: "#14181E" }}>
                  {split} / {100 - split}
                </span>
              </label>
              <input id="osplit" type="range" min={5} max={95} step={5} value={split} onChange={(e) => setSplit(Number(e.target.value))} style={{ accentColor: "#047857" }} />
            </div>
            <div className="field">
              <span className="label">Payout vesting</span>
              <Segmented
                label="Payout vesting"
                value={vest}
                onChange={setVest}
                options={opts([
                  [String(7 * DAY), "7 days"],
                  [String(DAY), "1 day"],
                  [String(14 * DAY), "14 days"],
                ])}
              />
            </div>

            <h2 className="section-title" style={{ margin: "8px 0 0" }}>
              Who can apply
            </h2>
            <div className="field">
              <label htmlFor="omin">Minimum challenges passed</label>
              <select id="omin" className="input" value={minPassed} onChange={(e) => setMinPassed(e.target.value)}>
                <option value="0">None (new traders welcome)</option>
                <option value="1">1 or more</option>
                <option value="3">3 or more</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="oentry">Entry fee</label>
              <div className="row center tight" style={{ flexWrap: "nowrap" }}>
                <input id="oentry" className="input mono" inputMode="numeric" value={entry} onChange={(e) => setEntry(e.target.value.replace(/[^0-9]/g, ""))} />
                <span className="muted">ADA</span>
              </div>
              <span className="hint">
                0 for free. Paid only after you approve, straight to your wallet. Refundable deposits need an escrow contract and aren't available in the
                beta.
              </span>
            </div>
            <div className="field">
              <span className="label">Visibility</span>
              <Segmented<"public" | "invite">
                label="Visibility"
                value={visibility}
                onChange={setVisibility}
                options={[
                  { value: "public", label: "Public in the marketplace" },
                  { value: "invite", label: "Invite link only" },
                ]}
              />
            </div>
          </div>
        </div>

        <div className="side-col">
          <div className="card">
            <p className="label" style={{ marginBottom: 10 }}>
              Preview in the marketplace
            </p>
            <div className="panel">
              <div className="row center" style={{ gap: 10, marginBottom: 10, flexWrap: "nowrap" }}>
                <span className="avatar">{initials(name || "New offer")}</span>
                <strong style={{ flex: 1 }}>{name || "Untitled offer"}</strong>
                <Chip tone={Number(entry) > 0 ? "amber" : "green"}>{Number(entry) > 0 ? `${entry} ADA entry fee` : "No entry fee"}</Chip>
              </div>
              <p className="mono" style={{ fontSize: 22 }}>
                {capN.toLocaleString("en-US")} <span className="muted small">ADA</span>
              </p>
              <div className="kv">
                <span>Max drawdown</span>
                <span className="mono">{dd}%</span>
              </div>
              <div className="kv">
                <span>Profit target</span>
                <span className="mono">+{pt}%</span>
              </div>
              <div className="kv">
                <span>Trader split</span>
                <span className="mono">
                  {split} / {100 - split}
                </span>
              </div>
              <div className="kv">
                <span>Open slots</span>
                <span className="mono">{slots}</span>
              </div>
            </div>
            <h2 className="section-title" style={{ margin: "20px 0 8px" }}>
              Your exposure
            </h2>
            <div className="kv">
              <span>Capital if all slots fill</span>
              <span className="mono">{(capN * slotsN).toLocaleString("en-US")} ADA</span>
            </div>
            <div className="kv">
              <span>Max loss per vault</span>
              <span className="mono">{loss.toLocaleString("en-US")} ADA</span>
            </div>
            <div className="kv">
              <span>Your profit per winning vault</span>
              <span className="mono">{win.toLocaleString("en-US")} ADA</span>
            </div>
            <div className="kv">
              <span>Protocol fee</span>
              <span className="small">None in the beta</span>
            </div>
            {err && <p className="error-text">{err}</p>}
            <button type="button" className="btn primary block lg" style={{ marginTop: 16 }} disabled={busy || capN < 100} onClick={post}>
              {busy ? "Posting…" : "Post offer"}
            </button>
            <p className="hint" style={{ marginTop: 10 }}>
              Offers can be paused or closed anytime. Vaults already funded keep their rules.
            </p>
          </div>

          {Boolean(mine.data?.length) && (
            <div className="card">
              <h2 className="section-title">Live offers</h2>
              {mine.data!.map((o) => (
                <div key={o.id} className="list-row">
                  <span style={{ flex: 1 }}>
                    <strong>{o.name}</strong> · <span className="mono">{o.capitalAda.toLocaleString("en-US")}</span>
                    <br />
                    <span className="muted small">
                      {o.status === "open" ? `${o.funded}/${o.slots} funded · ${o.pendingApplications} new` : o.status === "paused" ? "Paused" : "Closed"}
                    </span>
                  </span>
                  {o.status === "open" && (
                    <>
                      <Link to="/inbox" className="btn secondary">
                        Review
                      </Link>
                      <button type="button" className="btn ghost" onClick={() => void setStatus(o, "paused")}>
                        Pause
                      </button>
                    </>
                  )}
                  {o.status === "paused" && (
                    <button type="button" className="btn secondary" onClick={() => void setStatus(o, "open")}>
                      Resume
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </main>
  );
}
