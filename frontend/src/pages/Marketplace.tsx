import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";

import { NeedSignIn } from "../components/Shell";
import { useToast } from "../components/toast";
import { Chip, Empty, ErrorState, SkeletonCard, Tabs, useAsync } from "../components/ui";
import { api, ApiError, type Offer, type Profile } from "../lib/api";
import { initials, shortAddr } from "../lib/format";
import { useWallet } from "../lib/wallet";
import { humanMs } from "./Vault";

// The marketplace: funders' offers (off-chain listings) and, for funders,
// traders open to offers ranked by their indexed on-chain record.

type Tab = "offers" | "traders";
type Capital = "any" | "small" | "medium" | "large";
type Sort = "split" | "capital" | "newest";

export const funderName = (o: Offer) => o.funder.handle ?? shortAddr(o.funder.address);
export const offerTerms = (o: Offer) =>
  `${o.capitalAda.toLocaleString("en-US")} ADA · ${o.drawdownPct}% drawdown · +${o.targetPct}% target · ${o.splitBps / 100}/${100 - o.splitBps / 100} split`;
export const entryLabel = (o: Offer) => (o.entryAda > 0 ? `${o.entryAda} ADA entry fee` : "No entry fee");

export function MarketplacePage() {
  const [params, setParams] = useSearchParams();
  const tab: Tab = params.get("tab") === "traders" ? "traders" : "offers";
  return (
    <main className="page">
      <div className="row center" style={{ marginBottom: 8, gap: 16 }}>
        <h1 style={{ fontSize: 32, flex: 1 }}>{tab === "offers" ? "Get funded" : "Find traders"}</h1>
        <Link to="/profile/me" className="btn secondary">
          Your trader profile
        </Link>
        <Link to="/offers/new" className="btn primary">
          Post an offer
        </Link>
      </div>
      <p className="muted" style={{ maxWidth: 760, marginBottom: 20 }}>
        {tab === "offers"
          ? "Funders post offers with their rules up front. Apply with your on-chain track record. If a funder approves you, they open a vault in your name and the rules lock on-chain."
          : "For funders: traders open to offers, ranked by verified on-chain results."}
      </p>
      <div style={{ marginBottom: 20 }}>
        <Tabs<Tab>
          label="Marketplace"
          value={tab}
          onChange={(t) => setParams(t === "offers" ? {} : { tab: t })}
          options={[
            { value: "offers", label: "Offers" },
            { value: "traders", label: "Traders" },
          ]}
        />
      </div>
      {tab === "offers" ? <Offers /> : <Traders />}
    </main>
  );
}

function Offers() {
  const [capital, setCapital] = useState<Capital>("any");
  const [sort, setSort] = useState<Sort>("newest");
  const [pick, setPick] = useState<Offer | null>(null);
  const { data, error, loading, reload } = useAsync(() => api<Offer[]>(`/offers?capital=${capital}&sort=${sort}`), [capital, sort]);

  return (
    <div className="row" style={{ alignItems: "flex-start" }}>
      <div className="main-col">
        <div className="row center" style={{ gap: 12 }}>
          <label className="row center tight small muted">
            Capital
            <select className="input" style={{ width: "auto" }} value={capital} onChange={(e) => setCapital(e.target.value as Capital)}>
              <option value="any">Any size</option>
              <option value="small">Up to 5,000 ADA</option>
              <option value="medium">5,000–25,000 ADA</option>
              <option value="large">25,000+ ADA</option>
            </select>
          </label>
          <label className="row center tight small muted">
            Sort
            <select className="input" style={{ width: "auto" }} value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
              <option value="split">Best split</option>
              <option value="capital">Largest capital</option>
              <option value="newest">Newest</option>
            </select>
          </label>
        </div>
        {error ? (
          <ErrorState error={error} retry={reload} />
        ) : loading && !data ? (
          <div className="cards">
            <SkeletonCard />
            <SkeletonCard />
          </div>
        ) : !data?.length ? (
          <Empty title="No open offers yet" body="Funders post offers here. Be the first.">
            <Link to="/offers/new" className="btn primary">
              Post an offer
            </Link>
          </Empty>
        ) : (
          <div className="cards" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 320px), 1fr))" }}>
            {data.map((o) => (
              <div key={o.id} className="card" style={{ borderColor: pick?.id === o.id ? "#047857" : undefined }}>
                <div className="row center" style={{ gap: 12, marginBottom: 14, flexWrap: "nowrap" }}>
                  <span className="avatar">{initials(o.funder.handle ?? o.name)}</span>
                  <span style={{ flex: 1, minWidth: 0 }}>
                    <strong>{o.name}</strong>
                    <br />
                    <span className="muted small">
                      by {funderName(o)} · {o.funded}/{o.slots} funded
                    </span>
                  </span>
                  <Chip tone={o.entryAda > 0 ? "amber" : "green"}>{entryLabel(o)}</Chip>
                </div>
                <p className="mono" style={{ fontSize: 26, marginBottom: 10 }}>
                  {o.capitalAda.toLocaleString("en-US")} <span className="muted" style={{ fontSize: 14 }}>ADA</span>
                </p>
                <div className="kv">
                  <span>Max drawdown</span>
                  <span className="mono">{o.drawdownPct}%</span>
                </div>
                <div className="kv">
                  <span>Profit target</span>
                  <span className="mono">+{o.targetPct}%</span>
                </div>
                <div className="kv">
                  <span>Your split</span>
                  <span className="mono">
                    {o.splitBps / 100} / {100 - o.splitBps / 100}
                  </span>
                </div>
                <div className="kv">
                  <span>Duration</span>
                  <span>{o.durationDays} days · vests {humanMs(o.vestMs)}</span>
                </div>
                {o.minPassed > 0 && <p className="hint">Needs {o.minPassed}+ passed challenge(s)</p>}
                <button type="button" className={`btn ${pick?.id === o.id ? "primary" : "secondary"} block`} style={{ marginTop: 12 }} onClick={() => setPick(o)}>
                  {pick?.id === o.id ? "Selected" : "Apply"}
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="side-col" style={{ position: "sticky", top: 88 }}>
        <ApplyPanel pick={pick} />
      </div>
    </div>
  );
}

function ApplyPanel({ pick }: { pick: Offer | null }) {
  const { signedIn, me, address } = useWallet();
  const toast = useToast();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [sent, setSent] = useState<number | null>(null);

  if (!pick) {
    return (
      <div className="card empty">
        <h2>Pick an offer</h2>
        <p className="muted small">Select any offer to see what you'll share and send an application.</p>
      </div>
    );
  }
  if (!signedIn || !me) return <NeedSignIn what="apply to offers" />;
  const r = me.record;
  const own = pick.funder.address === address;

  const submit = async () => {
    setBusy(true);
    setErr(null);
    try {
      await api(`/offers/${pick.id}/applications`, { method: "POST", body: { message } });
      setSent(pick.id);
      toast("Application sent", { link: { to: "/applications", label: "Track it" } });
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : "Couldn't send the application");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card">
      <h2 className="section-title" style={{ marginBottom: 4 }}>
        Apply to {funderName(pick)}
      </h2>
      <p className="muted small" style={{ marginBottom: 16 }}>
        {offerTerms(pick)}
      </p>
      <div className="panel" style={{ marginBottom: 16 }}>
        <p className="label">Shared with the funder</p>
        <p className="small" style={{ marginTop: 4 }}>
          Your on-chain record: {r.passed} of {r.challenges} challenges passed, +{(r.paidOutLovelace / 1e6).toLocaleString("en-US")} ADA paid out, worst
          drawdown used {r.worstDrawdownPct.toFixed(1)}%.
        </p>
      </div>
      <div className="field">
        <label htmlFor="msg">Message to the funder</label>
        <textarea
          id="msg"
          className="input"
          rows={4}
          maxLength={1000}
          placeholder="How you trade, and how you'll keep drawdown under control."
          value={message}
          onChange={(e) => setMessage(e.target.value)}
        />
      </div>
      <div className="kv" style={{ marginTop: 8 }}>
        <span>Entry</span>
        <span>{entryLabel(pick)}</span>
      </div>
      {err && <p className="error-text">{err}</p>}
      <button type="button" className="btn primary block" style={{ marginTop: 12 }} disabled={busy || own || sent === pick.id} onClick={submit}>
        {own ? "This is your offer" : sent === pick.id ? "Application sent" : busy ? "Sending…" : "Send application"}
      </button>
      <p className="hint" style={{ marginTop: 10 }}>
        <Link to="/applications">Track your applications</Link>. Entry fees are paid to the funder when you're approved, not before. Applications are stored
        off-chain; the vault and its rules are on-chain.
      </p>
    </div>
  );
}

function Traders() {
  const { data, error, loading, reload } = useAsync(() => api<Profile[]>("/traders"), []);
  if (error) return <ErrorState error={error} retry={reload} />;
  if (loading && !data) return <SkeletonCard />;
  if (!data?.length) {
    return <Empty title="No traders open to offers yet" body="Traders appear here when they turn on “Open to offers” in their profile." />;
  }
  return (
    <div className="cards" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 300px), 1fr))" }}>
      {data.map((t) => (
        <Link key={t.keyHash} to={`/profile/${t.handle ?? t.keyHash}`} className="card" style={{ color: "#14181E", display: "block" }}>
          <div className="row center" style={{ gap: 12, marginBottom: 14, flexWrap: "nowrap" }}>
            <span className="avatar green">{initials(t.handle ?? t.keyHash)}</span>
            <span style={{ flex: 1 }}>
              <strong>{t.handle ?? shortAddr(t.keyHash, 8, 4)}</strong>
              <br />
              <span className="muted xs">✓ On-chain verified</span>
            </span>
          </div>
          <div className="kv">
            <span>Passed</span>
            <span className="mono">
              {t.record.passed} of {t.record.challenges}
            </span>
          </div>
          <div className="kv">
            <span>Paid out</span>
            <span className="mono">{(t.record.paidOutLovelace / 1e6).toLocaleString("en-US", { maximumFractionDigits: 0 })} ADA</span>
          </div>
          <div className="kv">
            <span>Worst drawdown</span>
            <span className="mono">{t.record.worstDrawdownPct.toFixed(1)}%</span>
          </div>
        </Link>
      ))}
    </div>
  );
}
