import { useState } from "react";

import { NeedSignIn } from "../components/Shell";
import { useToast } from "../components/toast";
import { CopyButton, Segmented, Tabs, Toggle, useAsync } from "../components/ui";
import { api, ApiError, type Settings } from "../lib/api";
import { shortAddr } from "../lib/format";
import { useWallet } from "../lib/wallet";
import { profileBody } from "./Connect";

type Tab = "profile" | "notifications" | "wallet" | "display";

export function SettingsPage() {
  const { signedIn } = useWallet();
  const [tab, setTab] = useState<Tab>("profile");
  if (!signedIn) {
    return (
      <main className="page narrow">
        <h1 style={{ fontSize: 32, marginBottom: 24 }}>Settings</h1>
        <NeedSignIn what="your settings" />
      </main>
    );
  }
  return (
    <main className="page narrow">
      <h1 style={{ fontSize: 32, marginBottom: 20 }}>Settings</h1>
      <div style={{ marginBottom: 20 }}>
        <Tabs<Tab>
          label="Settings sections"
          value={tab}
          onChange={setTab}
          options={[
            { value: "profile", label: "Profile" },
            { value: "notifications", label: "Notifications" },
            { value: "wallet", label: "Wallet and network" },
            { value: "display", label: "Display" },
          ]}
        />
      </div>
      {tab === "profile" && <ProfileForm />}
      {tab === "notifications" && <Notifications />}
      {tab === "wallet" && <WalletSection />}
      {tab === "display" && <Display />}
    </main>
  );
}

function ProfileForm() {
  const { me, refreshMe } = useWallet();
  const toast = useToast();
  const [f, setF] = useState(() => ({
    handle: me?.handle ?? "",
    location: me?.location ?? "",
    bio: me?.bio ?? "",
    style: me?.style ?? "",
    tradingSince: me?.tradingSince ?? "",
    lookingCapital: me?.lookingFor.capital ?? "",
    lookingSplit: me?.lookingFor.split || "75 / 25",
    lookingDrawdown: me?.lookingFor.drawdown || "8–10%",
    openToOffers: me?.openToOffers ?? true,
  }));
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!me) return null;
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  const save = async () => {
    setBusy(true);
    setErr(null);
    try {
      await api("/me/profile", { method: "PUT", body: profileBody(me, f) });
      await refreshMe();
      toast("Profile saved");
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : "Couldn't save");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card lg stack">
      <div>
        <h2 className="section-title" style={{ marginBottom: 4 }}>
          Public profile
        </h2>
        <p className="muted small">Funders see this next to your on-chain record. Your record itself can't be edited.</p>
      </div>
      <div className="grid-2" style={{ gap: 16 }}>
        <div className="field">
          <label htmlFor="handle">Handle</label>
          <input id="handle" className="input" maxLength={20} placeholder="ade.trades" value={f.handle} onChange={set("handle")} />
        </div>
        <div className="field">
          <label htmlFor="loc">Location</label>
          <input id="loc" className="input" maxLength={60} value={f.location} onChange={set("location")} />
        </div>
        <div className="field">
          <label htmlFor="style">Style</label>
          <input id="style" className="input" maxLength={60} placeholder="Swing trader" value={f.style} onChange={set("style")} />
        </div>
        <div className="field">
          <label htmlFor="since">Trading since</label>
          <input id="since" className="input" maxLength={20} placeholder="2022" value={f.tradingSince} onChange={set("tradingSince")} />
        </div>
      </div>
      <div className="field">
        <label htmlFor="bio">About</label>
        <textarea id="bio" className="input" rows={3} maxLength={600} value={f.bio} onChange={set("bio")} />
      </div>
      <div className="field">
        <label htmlFor="cap">Capital wanted</label>
        <input id="cap" className="input" maxLength={40} placeholder="10,000–30,000" value={f.lookingCapital} onChange={set("lookingCapital")} />
      </div>
      <div className="field">
        <span className="label">Min split</span>
        <Segmented
          label="Min split"
          value={f.lookingSplit}
          onChange={(v) => setF({ ...f, lookingSplit: v })}
          options={["70 / 30", "75 / 25", "80 / 20"].map((v) => ({ value: v, label: v }))}
        />
      </div>
      <div className="field">
        <span className="label">Drawdown range</span>
        <Segmented
          label="Drawdown range"
          value={f.lookingDrawdown}
          onChange={(v) => setF({ ...f, lookingDrawdown: v })}
          options={["6–8%", "8–10%", "10–12%"].map((v) => ({ value: v, label: v }))}
        />
      </div>
      <div className="row center" style={{ justifyContent: "space-between" }}>
        <span>
          <strong>Open to offers</strong>
          <br />
          <span className="muted small">Show my profile in the Traders tab of the marketplace</span>
        </span>
        <Toggle label="Open to offers" checked={f.openToOffers} onChange={(v) => setF({ ...f, openToOffers: v })} />
      </div>
      {err && <p className="error-text">{err}</p>}
      <button type="button" className="btn primary" style={{ alignSelf: "flex-start" }} disabled={busy} onClick={save}>
        {busy ? "Saving…" : "Save profile"}
      </button>
    </div>
  );
}

const EVENTS: [keyof Settings["events"], string][] = [
  ["funded", "Vault funded"],
  ["warning", "Vault enters warning"],
  ["liquidation", "Liquidation possible"],
  ["target", "Target hit, payout ready"],
  ["applications", "New application or decision"],
  ["payout", "Payout started or vault closed"],
];

function useSettings() {
  const toast = useToast();
  const { data, setData } = useAsync(() => api<Settings>("/me/settings"), []);
  const [err, setErr] = useState<string | null>(null);
  const save = async (next: Settings) => {
    setErr(null);
    try {
      setData(await api<Settings>("/me/settings", { method: "PUT", body: next }));
      toast("Settings saved");
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : "Couldn't save");
    }
  };
  return { s: data, setS: setData, save, err };
}

function Notifications() {
  const { s, setS, save, err } = useSettings();
  if (!s) return null;
  return (
    <div className="card lg stack">
      <h2 className="section-title" style={{ margin: 0 }}>
        Notifications
      </h2>
      <div className="banner gray">
        Alerts arrive in your in-app inbox. Email and Telegram delivery aren't live in the beta: you can save the details now and they'll be used once it is.
      </div>
      <div className="grid-2" style={{ gap: 16 }}>
        <div className="field">
          <label htmlFor="email">Email</label>
          <input id="email" className="input" type="email" value={s.email} onChange={(e) => setS({ ...s, email: e.target.value })} />
        </div>
        <div className="field">
          <label htmlFor="tg">Telegram</label>
          <input id="tg" className="input" placeholder="@handle" value={s.telegram} onChange={(e) => setS({ ...s, telegram: e.target.value })} />
        </div>
      </div>
      <div className="table-wrap">
        <table className="data">
          <thead>
            <tr>
              <th>Event</th>
              <th>Notify me</th>
            </tr>
          </thead>
          <tbody>
            {EVENTS.map(([k, label]) => (
              <tr key={k}>
                <td>{label}</td>
                <td>
                  <Toggle label={label} checked={s.events[k]} onChange={(v) => setS({ ...s, events: { ...s.events, [k]: v } })} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {err && <p className="error-text">{err}</p>}
      <button type="button" className="btn primary" style={{ alignSelf: "flex-start" }} onClick={() => void save(s)}>
        Save notifications
      </button>
    </div>
  );
}

function WalletSection() {
  const { address, walletId, wallets, disconnect } = useWallet();
  const name = wallets.find((w) => w.id === walletId)?.name ?? walletId ?? "Wallet";
  return (
    <div className="card lg stack">
      <h2 className="section-title" style={{ margin: 0 }}>
        Wallet and network
      </h2>
      <div className="row center" style={{ gap: 12 }}>
        <span className="avatar">{name[0]?.toUpperCase()}</span>
        <span style={{ flex: 1 }}>
          <strong>{name}</strong>
          <br />
          <span className="mono small muted">{shortAddr(address, 14, 6)}</span>
        </span>
        <span className="chip green">Preprod</span>
      </div>
      <div className="row tight">
        {address && <CopyButton text={address} label="Copy address" />}
        <button type="button" className="btn danger" onClick={disconnect}>
          Disconnect
        </button>
      </div>
      <p className="hint">Vawltline never holds your keys. Disconnecting only signs you out of this browser.</p>
    </div>
  );
}

function Display() {
  return (
    <div className="card lg stack">
      <h2 className="section-title" style={{ margin: 0 }}>
        Display
      </h2>
      <div className="kv">
        <span>Show values in</span>
        <span>ADA only</span>
      </div>
      <div className="kv">
        <span>Time zone</span>
        <span>{Intl.DateTimeFormat().resolvedOptions().timeZone} (from your browser)</span>
      </div>
      <p className="hint">A USD estimate would need a real price feed; the beta's oracle is a demo, so values stay in ADA.</p>
    </div>
  );
}
