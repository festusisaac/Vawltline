import { Link, useParams } from "react-router-dom";

import { NeedWallet } from "../components/Shell";
import { useToast } from "../components/toast";
import { Chip, CopyButton, ErrorState, Loading, useAsync } from "../components/ui";
import { api, type Profile } from "../lib/api";
import { initials, shortAddr, shortDate, vaultId } from "../lib/format";
import { CLOSED_LABEL } from "../lib/vaults";
import { useWallet } from "../lib/wallet";

// A trader's public profile: the editable "about" part, and the record the
// indexer reads from the chain (nobody can edit that, including us).

export function ProfilePage() {
  const { id = "me" } = useParams();
  const { keyHash } = useWallet();
  const toast = useToast();
  const target = id === "me" ? keyHash : id;
  const { data: p, error, loading, reload } = useAsync(() => (target ? api<Profile>(`/profiles/${encodeURIComponent(target)}`) : Promise.resolve(null)), [target]);

  if (id === "me" && !keyHash) {
    return (
      <main className="page medium">
        <NeedWallet title="Connect to see your profile" body="Your record is built from your vaults on-chain, under your wallet's key." />
      </main>
    );
  }
  if (error) {
    return (
      <main className="page medium">
        <ErrorState error={error} retry={reload} />
      </main>
    );
  }
  if (loading || !p) {
    return (
      <main className="page medium">
        <Loading />
      </main>
    );
  }

  const r = p.record;
  const mine = p.keyHash === keyHash;
  const name = p.handle ?? shortAddr(p.keyHash, 8, 4);
  const sub = [p.style, p.location, p.tradingSince && `trading since ${p.tradingSince}`].filter(Boolean).join(" · ");

  return (
    <main className="page medium">
      <Link to="/marketplace?tab=traders" className="muted small">
        ← Marketplace
      </Link>
      <div className="row center" style={{ gap: 20, margin: "16px 0 28px" }}>
        <span className="avatar lg green">{initials(p.handle ?? p.keyHash)}</span>
        <div style={{ flex: 1, minWidth: 240 }}>
          <div className="row center tight">
            <h1 style={{ fontSize: 30 }}>{name}</h1>
            <Chip tone="green">On-chain verified</Chip>
            {p.openToOffers && <Chip tone="outline">Open to offers</Chip>}
          </div>
          <p className="muted small" style={{ marginTop: 4 }}>
            {sub && `${sub} · `}
            <span className="mono">{p.address ? shortAddr(p.address) : shortAddr(p.keyHash, 8, 4)}</span>
          </p>
        </div>
        <div className="row tight">
          {mine ? (
            <Link to="/settings" className="btn secondary">
              Edit profile
            </Link>
          ) : (
            <Link to={`/create?trader=${p.keyHash}`} className="btn primary">
              Fund this trader
            </Link>
          )}
          <CopyButton text={`${window.location.origin}/profile/${p.handle ?? p.keyHash}`} label="Share profile" onCopied={() => toast("Profile link copied")} />
        </div>
      </div>

      <div className="card" style={{ marginBottom: 20 }}>
        <div className="grid-2" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 16 }}>
          <Stat label="Challenges passed" value={String(r.passed)} unit={`of ${r.challenges}`} />
          <Stat label="Total paid out" value={(r.paidOutLovelace / 1e6).toLocaleString("en-US", { maximumFractionDigits: 0 })} unit="ADA" />
          <Stat label="Worst drawdown used" value={r.worstDrawdownPct.toFixed(1)} unit="%" />
          <Stat label="Capital traded" value={(r.capitalTradedLovelace / 1e6).toLocaleString("en-US", { maximumFractionDigits: 0 })} unit="ADA" />
        </div>
      </div>

      <div className="row" style={{ alignItems: "flex-start" }}>
        <div className="main-col">
          <div className="card">
            <h2 className="section-title" style={{ marginBottom: 4 }}>
              Vault history
            </h2>
            <p className="muted xs" style={{ marginBottom: 12 }}>
              Read straight from the chain. Nobody can edit it, including Vawltline.
            </p>
            {r.vaults.length === 0 ? (
              <p className="muted small">No vaults yet.</p>
            ) : (
              <div className="table-wrap">
                <table className="data">
                  <thead>
                    <tr>
                      <th>Vault</th>
                      <th>Capital</th>
                      <th>Result</th>
                      <th>Outcome</th>
                      <th>Ended</th>
                    </tr>
                  </thead>
                  <tbody>
                    {r.vaults.map((v) => (
                      <tr key={v.name}>
                        <td className="mono">
                          <Link to={`/vaults/${v.name}`}>{vaultId(v.name)}</Link>
                        </td>
                        <td className="mono">{(v.capital / 1e6).toLocaleString("en-US", { maximumFractionDigits: 0 })}</td>
                        <td className="mono" style={{ color: v.resultPct === null ? undefined : v.resultPct >= 0 ? "#047857" : "#BE123C" }}>
                          {v.resultPct === null ? "—" : `${v.resultPct >= 0 ? "+" : "−"}${Math.abs(v.resultPct).toFixed(1)}%`}
                        </td>
                        <td>
                          <Chip tone={v.status === "live" ? "green" : v.status === "paid_out" ? "green" : v.status === "liquidated" ? "red" : "gray"}>
                            {v.status === "live" ? "Active" : CLOSED_LABEL[v.status]}
                          </Chip>
                        </td>
                        <td className="muted">{v.closedAt ? shortDate(v.closedAt) : "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
        <div className="side-col">
          <div className="card">
            <h2 className="section-title">About</h2>
            <p className={p.bio ? "" : "muted small"}>{p.bio || (mine ? "Add a short bio in settings so funders know how you trade." : "No bio yet.")}</p>
          </div>
          <div className="card">
            <h2 className="section-title">Looking for</h2>
            <div className="kv">
              <span>Capital</span>
              <span className="mono">{p.lookingFor.capital || "—"}</span>
            </div>
            <div className="kv">
              <span>Min split</span>
              <span className="mono">{p.lookingFor.split || "—"}</span>
            </div>
            <div className="kv">
              <span>Max drawdown</span>
              <span className="mono">{p.lookingFor.drawdown || "—"}</span>
            </div>
          </div>
        </div>
      </div>
    </main>
  );
}

const Stat = ({ label, value, unit }: { label: string; value: string; unit: string }) => (
  <div>
    <p className="muted small">{label}</p>
    <p className="mono" style={{ fontSize: 26 }}>
      {value} <span className="muted" style={{ fontSize: 14 }}>{unit}</span>
    </p>
  </div>
);
