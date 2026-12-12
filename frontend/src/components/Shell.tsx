import { type ReactNode, useEffect, useState } from "react";
import { Link, NavLink, Outlet, useLocation } from "react-router-dom";

import { api } from "../lib/api";
import { shortAddr } from "../lib/format";
import { useWallet } from "../lib/wallet";
import { Brand } from "./ui";

/** Unread inbox count, refreshed every 30 s while signed in. */
function useUnread(): number {
  const { signedIn, me } = useWallet();
  const [n, setN] = useState(me?.unread ?? 0);
  const { pathname } = useLocation();
  useEffect(() => {
    if (!signedIn) {
      setN(0);
      return;
    }
    const load = () => void api<{ unread: number }>("/me/alerts").then((r) => setN(r.unread)).catch(() => {});
    load();
    const t = setInterval(load, 30_000);
    // The inbox announces when it marks alerts read.
    const onRead = (e: Event) => setN((e as CustomEvent<number>).detail);
    window.addEventListener("vawltline:unread", onRead);
    return () => {
      clearInterval(t);
      window.removeEventListener("vawltline:unread", onRead);
    };
  }, [signedIn, pathname]);
  return n;
}

export function AppHeader() {
  const { address } = useWallet();
  const unread = useUnread();
  const links: [string, string][] = [
    ["/vaults", "Vaults"],
    ["/marketplace", "Marketplace"],
    ["/create", "Create"],
    ["/break", "Break the Vault"],
    ["/payouts", "Payouts"],
  ];
  return (
    <header className="site-header">
      <nav className="nav" aria-label="Main">
        <Brand />
        <div className="nav-links">
          {links.map(([to, label]) => (
            <NavLink key={to} to={to} className={({ isActive }) => (isActive ? "active" : "")}>
              {label}
            </NavLink>
          ))}
          <NavLink to="/inbox" className={({ isActive }) => (isActive ? "active" : "")}>
            Inbox
            {unread > 0 && (
              <span className="badge-count" aria-label={`${unread} unread`}>
                {unread}
              </span>
            )}
          </NavLink>
        </div>
        <span className="beta-pill">Beta · Preprod</span>
        {address ? (
          <Link to="/settings" aria-label="Account and settings" className="account">
            <span className="dot" />
            <span className="mono">{shortAddr(address)}</span>
          </Link>
        ) : (
          <Link to="/connect" className="btn primary">
            Connect wallet
          </Link>
        )}
      </nav>
    </header>
  );
}

export function NetworkBanner() {
  const { wrongNetwork, recheckNetwork } = useWallet();
  if (!wrongNetwork) return null;
  return (
    <div className="net-banner" role="alert">
      <div>
        <strong>Your wallet is on Mainnet.</strong>
        <span>Switch to Preprod in your wallet to use Vawltline. Actions are paused until then.</span>
        <span className="spacer" />
        <button type="button" className="btn danger" onClick={() => void recheckNetwork()}>
          I've switched, check again
        </button>
      </div>
    </div>
  );
}

export function Footer() {
  return (
    <footer className="footer">
      <div className="inner">
        <span>Vawltline · preprod beta · test ADA only · not audited</span>
        <span className="spacer" />
        <Link to="/help">Help</Link>
        <Link to="/terms">Terms and risks</Link>
        <a href="https://github.com/festusisaac/Vawltline" target="_blank" rel="noreferrer">
          GitHub
        </a>
      </div>
    </footer>
  );
}

export function AppLayout() {
  return (
    <>
      <AppHeader />
      <NetworkBanner />
      <Outlet />
      <Footer />
    </>
  );
}

/** Shown in place of a page that needs a connected wallet. */
export function NeedWallet({ title = "Connect to see your vaults", body }: { title?: string; body?: ReactNode }) {
  return (
    <div className="card empty">
      <div className="status-icon gray" aria-hidden="true">◎</div>
      <h2>{title}</h2>
      <p className="muted" style={{ maxWidth: 460 }}>
        {body ?? "You can still browse the marketplace and the docs without a wallet."}
      </p>
      <Link to="/connect" className="btn primary">
        Connect wallet
      </Link>
    </div>
  );
}

/** Shown in place of a page that needs a signed-in session (off-chain data). */
export function NeedSignIn({ what }: { what: string }) {
  const { address, signIn } = useWallet();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!address) return <NeedWallet title={`Connect to see ${what}`} />;
  return (
    <div className="card empty">
      <div className="status-icon gray" aria-hidden="true">✎</div>
      <h2>Sign in to see {what}</h2>
      <p className="muted" style={{ maxWidth: 480 }}>
        Your wallet signs a one-time message to prove it's you. It's free, sends no transaction, and can't move funds.
      </p>
      {error && <p className="error-text">{error}</p>}
      <button
        type="button"
        className="btn primary"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setError(null);
          try {
            await signIn();
          } catch (err) {
            setError(err instanceof Error ? err.message : "Sign-in failed");
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? "Check your wallet…" : "Sign in with wallet"}
      </button>
    </div>
  );
}
