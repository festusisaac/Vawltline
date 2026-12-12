import { Link } from "react-router-dom";

import { NeedSignIn } from "../components/Shell";
import { useToast } from "../components/toast";
import { Chip, ErrorState, SkeletonCard, useAsync } from "../components/ui";
import { api, ApiError, type Alert, type Application } from "../lib/api";
import { ago, initials, shortAddr } from "../lib/format";
import { useWallet } from "../lib/wallet";

// The inbox: applications to your offers (approve / decline / fund) and the
// alerts the server raises from indexed chain events.

const SEVERITY_DOT: Record<Alert["severity"], string> = {
  info: "#5B6470",
  success: "#047857",
  warning: "#D97706",
  critical: "#E11D48",
};

export function InboxPage() {
  const { signedIn } = useWallet();
  const toast = useToast();
  const apps = useAsync(() => (signedIn ? api<Application[]>("/me/received-applications") : Promise.resolve([])), [signedIn], 30_000);
  const alerts = useAsync(
    () => (signedIn ? api<{ alerts: Alert[]; unread: number }>("/me/alerts") : Promise.resolve({ alerts: [], unread: 0 })),
    [signedIn],
    30_000,
  );

  if (!signedIn) {
    return (
      <main className="page">
        <h1 style={{ fontSize: 32, marginBottom: 24 }}>Inbox</h1>
        <NeedSignIn what="your inbox" />
      </main>
    );
  }

  const decide = async (a: Application, action: "approve" | "decline") => {
    try {
      await api(`/applications/${a.id}`, { method: "PATCH", body: { action } });
      toast(action === "approve" ? `Approved ${a.trader.handle ?? "the trader"}` : "Application declined");
      await apps.reload();
    } catch (e) {
      toast(e instanceof ApiError ? e.message : "Couldn't update the application", { tone: "warn" });
    }
  };

  const markRead = async (id?: number) => {
    const r = await api<{ unread: number }>("/me/alerts/read", { method: "POST", body: id === undefined ? {} : { id } });
    window.dispatchEvent(new CustomEvent("vawltline:unread", { detail: r.unread }));
    await alerts.reload();
  };

  const open = (apps.data ?? []).filter((a) => a.status !== "withdrawn");

  return (
    <main className="page">
      <h1 style={{ fontSize: 32, marginBottom: 24 }}>Inbox</h1>
      <div className="row" style={{ alignItems: "flex-start" }}>
        <div className="main-col">
          <div className="row center" style={{ gap: 12 }}>
            <h2 style={{ fontSize: 20, flex: 1 }}>Applications</h2>
            <Link to="/offers/new" className="btn secondary">
              Manage offers
            </Link>
          </div>
          <p className="muted small" style={{ marginTop: -8 }}>
            Traders who applied to your offers. Approving opens a pre-filled vault for them.
          </p>
          {apps.error ? (
            <ErrorState error={apps.error} retry={apps.reload} />
          ) : apps.loading && !apps.data ? (
            <SkeletonCard />
          ) : open.length === 0 ? (
            <div className="card empty">
              <h2>No applications yet</h2>
              <p className="muted small">When traders apply to your offers they show up here with their on-chain record.</p>
            </div>
          ) : (
            open.map((a) => {
              const r = a.trader.record;
              const name = a.trader.handle ?? shortAddr(a.traderAddress);
              return (
                <div key={a.id} className="card">
                  <div className="row center" style={{ gap: 12, marginBottom: 12, flexWrap: "nowrap" }}>
                    <span className="avatar green">{initials(a.trader.handle ?? a.trader.keyHash)}</span>
                    <span style={{ flex: 1, minWidth: 0 }}>
                      <strong>{name}</strong>
                      <br />
                      <span className="muted small">
                        Applied {ago(a.createdAt)} to {a.offer.name}
                      </span>
                    </span>
                    <Chip tone={a.status === "applied" ? "amber" : a.status === "declined" ? "red" : "green"}>
                      {a.status === "applied" ? "New" : a.status === "entry_paid" ? "Entry paid" : a.status[0]!.toUpperCase() + a.status.slice(1)}
                    </Chip>
                  </div>
                  <div className="grid-2" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(110px, 1fr))", marginBottom: 12 }}>
                    <Mini label="Passed" value={`${r.passed} of ${r.challenges}`} />
                    <Mini label="Paid out" value={`${(r.paidOutLovelace / 1e6).toLocaleString("en-US", { maximumFractionDigits: 0 })} ADA`} />
                    <Mini label="Worst drawdown" value={`${r.worstDrawdownPct.toFixed(1)}%`} />
                    <Mini label="Liquidations" value={String(r.liquidations)} />
                  </div>
                  {a.message && <p className="small" style={{ fontStyle: "italic", marginBottom: 12 }}>“{a.message}”</p>}
                  <div className="row tight">
                    {a.status === "applied" && (
                      <>
                        <button type="button" className="btn primary" onClick={() => void decide(a, "approve")}>
                          Approve
                        </button>
                        <button type="button" className="btn ghost" onClick={() => void decide(a, "decline")}>
                          Decline
                        </button>
                      </>
                    )}
                    {a.status === "approved" && a.offer.entryAda > 0 && (
                      <span className="muted small" style={{ alignSelf: "center" }}>
                        Waiting for the {a.offer.entryAda} ADA entry fee.
                      </span>
                    )}
                    {(a.status === "entry_paid" || (a.status === "approved" && a.offer.entryAda === 0)) && (
                      <Link to={`/create?application=${a.id}`} className="btn primary">
                        Fund vault for {name} →
                      </Link>
                    )}
                    {a.status === "funded" && a.vaultName && (
                      <Link to={`/vaults/${a.vaultName}`} className="btn secondary">
                        Open vault →
                      </Link>
                    )}
                    <Link to={`/profile/${a.trader.handle ?? a.trader.keyHash}`} className="btn ghost">
                      View full record
                    </Link>
                  </div>
                </div>
              );
            })
          )}
        </div>

        <div className="side-col">
          <div className="card">
            <div className="row center" style={{ justifyContent: "space-between", marginBottom: 8 }}>
              <h2 style={{ fontSize: 17 }}>Alerts</h2>
              <button type="button" className="link-btn small" disabled={!alerts.data?.unread} onClick={() => void markRead()}>
                Mark all read
              </button>
            </div>
            {alerts.error ? (
              <ErrorState error={alerts.error} retry={alerts.reload} />
            ) : !alerts.data?.alerts.length ? (
              <p className="muted small">No alerts yet. Vault events and application updates appear here.</p>
            ) : (
              alerts.data.alerts.map((al) => (
                <Link
                  key={al.id}
                  to={al.link || "/inbox"}
                  className="list-row"
                  style={{ color: "#14181E", alignItems: "flex-start", flexWrap: "nowrap", opacity: al.read ? 0.65 : 1 }}
                  onClick={() => !al.read && void markRead(al.id)}
                >
                  <span className="dot" style={{ background: SEVERITY_DOT[al.severity], marginTop: 6, flexShrink: 0 }} />
                  <span style={{ flex: 1 }}>
                    <strong className="small">{al.title}</strong>
                    <br />
                    <span className="muted small">{al.body}</span>
                  </span>
                  <span className="muted xs" style={{ whiteSpace: "nowrap" }}>
                    {ago(al.created_at)}
                  </span>
                </Link>
              ))
            )}
            <p className="hint" style={{ marginTop: 12 }}>
              Alerts arrive here in the app. Email and Telegram delivery aren't live in the beta; you can save those settings now.
            </p>
          </div>
        </div>
      </div>
    </main>
  );
}

const Mini = ({ label, value }: { label: string; value: string }) => (
  <div>
    <p className="muted xs">{label}</p>
    <p className="mono small">{value}</p>
  </div>
);
