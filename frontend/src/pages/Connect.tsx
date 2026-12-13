import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";

import { Brand } from "../components/ui";
import { api, type Me } from "../lib/api";
import { shortAddr } from "../lib/format";
import { useWallet } from "../lib/wallet";

// Connect a CIP-30 wallet (step 1), then choose where to start (step 2).

/** PUT /me/profile replaces every field: send the current profile with a change. */
export function profileBody(me: Me, patch: Record<string, unknown> = {}) {
  return {
    handle: me.handle ?? "",
    bio: me.bio,
    location: me.location,
    tradingSince: me.tradingSince,
    style: me.style,
    lookingCapital: me.lookingFor.capital,
    lookingSplit: me.lookingFor.split,
    lookingDrawdown: me.lookingFor.drawdown,
    openToOffers: me.openToOffers,
    role: me.role,
    ...patch,
  };
}

export function ConnectPage() {
  const w = useWallet();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const step = w.address && !w.wrongNetwork ? 2 : 1;

  // Already onboarded (wallet back and signed in): skip straight into the app.
  useEffect(() => {
    if (!busy && step === 2 && w.signedIn && w.me) {
      navigate("/vaults", { replace: true });
    }
  }, [busy, step, w.signedIn, w.me, navigate]);

  const choose = async (role: "funder" | "trader") => {
    setBusy(true);
    try {
      if (!w.signedIn) await w.signIn();
      const me = await api<Me>("/me");
      await api("/me/profile", { method: "PUT", body: profileBody(me, { role }) });
      await w.refreshMe();
    } catch {
      // Signing in is optional here; the role only sets where you start.
    } finally {
      setBusy(false);
      navigate(role === "funder" ? "/offers/new" : "/marketplace");
    }
  };

  return (
    <div style={{ minHeight: "100vh", display: "flex", flexDirection: "column", alignItems: "center", padding: "48px 16px" }}>
      <Brand />
      <div className="card lg" style={{ width: "100%", maxWidth: 520, marginTop: 32 }}>
        <p className="muted small" style={{ marginBottom: 6 }}>
          Step {step} of 2
        </p>
        {step === 1 ? (
          <>
            <h1 style={{ fontSize: 26, marginBottom: 6 }}>Connect a Cardano wallet</h1>
            <p className="muted" style={{ marginBottom: 20 }}>
              Your wallet signs every action. Vawltline never holds your keys or your funds.
            </p>
            {w.wrongNetwork ? (
              <div className="banner amber" style={{ marginBottom: 16 }}>
                <div style={{ flex: 1 }}>
                  <strong>Your wallet is on Mainnet</strong>
                  <p style={{ marginTop: 4 }}>
                    Switch it to Preprod in your wallet's settings, then try again. Vawltline's beta only runs on preprod with test ADA.
                  </p>
                  <button type="button" className="btn warn" style={{ marginTop: 10 }} onClick={() => void w.recheckNetwork()}>
                    I've switched, check again
                  </button>
                </div>
              </div>
            ) : null}
            <div className="stack tight">
              {w.wallets.length === 0 ? (
                <div className="panel">
                  <strong>No wallet found</strong>
                  <p className="small muted" style={{ marginTop: 4 }}>
                    <a href="https://www.lace.io" target="_blank" rel="noreferrer">
                      Install Lace
                    </a>
                    , switch it to Preprod and get test ADA from the{" "}
                    <a href="https://docs.cardano.org/cardano-testnets/tools/faucet" target="_blank" rel="noreferrer">
                      Cardano faucet
                    </a>
                    .
                  </p>
                </div>
              ) : (
                w.wallets.map((x) => (
                  <button
                    key={x.id}
                    type="button"
                    className="btn secondary block"
                    style={{ justifyContent: "flex-start", gap: 12, padding: "12px 16px" }}
                    disabled={w.connecting}
                    onClick={() => void w.connect(x.id)}
                  >
                    {x.icon ? <img src={x.icon} alt="" width={24} height={24} /> : <span className="avatar">{x.name[0]}</span>}
                    <span style={{ flex: 1, textAlign: "left" }}>{x.name}</span>
                    <span className="muted small">{w.connecting && w.walletId === x.id ? "Connecting…" : "Detected"}</span>
                  </button>
                ))
              )}
            </div>
            {w.error && (
              <p className="error-text" style={{ marginTop: 12 }}>
                {w.error}
              </p>
            )}
            {w.wallets.length > 0 && (
              <p className="hint" style={{ marginTop: 16 }}>
                No wallet? <a href="https://www.lace.io">Install Lace</a>, switch it to Preprod and get test ADA from the{" "}
                <a href="https://docs.cardano.org/cardano-testnets/tools/faucet">Cardano faucet</a>.
              </p>
            )}
          </>
        ) : (
          <>
            <p className="small" style={{ color: "#047857", marginBottom: 12 }}>
              <span className="dot" /> Connected · <span className="mono">{shortAddr(w.address)}</span> · Preprod
            </p>
            <h1 style={{ fontSize: 26, marginBottom: 6 }}>What brings you here?</h1>
            <p className="muted" style={{ marginBottom: 20 }}>
              You can do both later. This only sets where you start.
            </p>
            <div className="stack tight">
              <button type="button" className="btn secondary block" style={{ flexDirection: "column", alignItems: "flex-start", padding: 16 }} disabled={busy} onClick={() => void choose("funder")}>
                <strong>I want to fund traders</strong>
                <span className="muted small">Post an offer or open a vault for a trader you trust.</span>
              </button>
              <button type="button" className="btn secondary block" style={{ flexDirection: "column", alignItems: "flex-start", padding: 16 }} disabled={busy} onClick={() => void choose("trader")}>
                <strong>I want to get funded</strong>
                <span className="muted small">Browse offers and apply with your track record.</span>
              </button>
            </div>
            <p className="hint" style={{ marginTop: 12 }}>
              Your wallet may ask you to sign a one-time message to sign in. It sends no transaction.
            </p>
            <button type="button" className="link-btn small" style={{ marginTop: 16 }} onClick={w.disconnect}>
              ← Use a different wallet
            </button>
          </>
        )}
      </div>
      <p className="hint" style={{ marginTop: 20, textAlign: "center", maxWidth: 520 }}>
        Beta on Cardano preprod. Test ADA only. Not audited. By connecting you agree to the <Link to="/terms">terms</Link>.
      </p>
    </div>
  );
}
