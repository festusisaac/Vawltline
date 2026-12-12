import { useState } from "react";
import { Link } from "react-router-dom";

import { NeedWallet } from "../components/Shell";
import { Chip, Empty, ErrorState, SkeletonCard, useAsync } from "../components/ui";
import { chain } from "../lib/chain";
import { ada, until, vaultId } from "../lib/format";
import { CLOSED_LABEL, levels, myClosedVaults, myLiveVaults, STATE_LABEL, STATE_TONE } from "../lib/vaults";
import { useWallet } from "../lib/wallet";

type Filter = "all" | "funder" | "trader";

export function VaultsPage() {
  const { address, api: walletApi, keyHash } = useWallet();
  const [filter, setFilter] = useState<Filter>("all");

  const { data, error, loading, reload } = useAsync(
    async () => {
      if (!keyHash) return null;
      const { client } = await chain();
      const [liveVaults, closed] = await Promise.all([myLiveVaults(client, keyHash), myClosedVaults(keyHash)]);
      return { liveVaults, closed };
    },
    [keyHash],
    30_000,
  );

  if (!address || !walletApi) {
    return (
      <main className="page">
        <h1 style={{ fontSize: 32, marginBottom: 24 }}>Your vaults</h1>
        <NeedWallet />
      </main>
    );
  }

  const liveCards = (data?.liveVaults ?? []).filter((l) => filter === "all" || l.role === filter);
  const closedCards = (data?.closed ?? []).filter((v) => filter === "all" || v.role === filter);

  return (
    <main className="page">
      <div className="row center" style={{ marginBottom: 24, gap: 16 }}>
        <h1 style={{ fontSize: 32, flex: 1 }}>Your vaults</h1>
        <Link to="/applications" className="btn secondary">
          My applications
        </Link>
        <Link to="/create" className="btn primary">
          Create vault
        </Link>
      </div>

      <div role="group" aria-label="Filter vaults" className="row tight" style={{ marginBottom: 24 }}>
        {(
          [
            ["all", "All"],
            ["funder", "As funder"],
            ["trader", "As trader"],
          ] as [Filter, string][]
        ).map(([v, label]) => (
          <button
            key={v}
            type="button"
            aria-pressed={filter === v}
            onClick={() => setFilter(v)}
            style={{
              border: `1px solid ${filter === v ? "#C9C1B2" : "#E5DFD3"}`,
              background: filter === v ? "#F1EEE7" : "transparent",
              color: filter === v ? "#14181E" : "#5B6470",
              borderRadius: 999,
              padding: "8px 16px",
              fontSize: 14,
              minHeight: 40,
            }}
          >
            {label}
          </button>
        ))}
      </div>

      {error ? (
        <ErrorState error={error} retry={reload} />
      ) : loading && !data ? (
        <div className="cards">
          <SkeletonCard />
          <SkeletonCard />
          <SkeletonCard />
        </div>
      ) : liveCards.length + closedCards.length === 0 ? (
        <Empty title="Start your first vault" body="Fund a trader, or apply to an offer to get funded.">
          <Link to="/offers/new" className="btn primary">
            Post an offer
          </Link>
          <Link to="/marketplace" className="btn secondary">
            Get funded
          </Link>
        </Empty>
      ) : (
        <div className="cards" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 360px), 1fr))", gap: 16 }}>
          {liveCards.map(({ vault, equity, status, role }) => {
            const l = levels(vault);
            const pct = Math.max(0, Math.min(100, ((equity - l.floor) / (l.target - l.floor)) * 100));
            return (
              <Link key={vault.datum.vaultName} to={`/vaults/${vault.datum.vaultName}`} className="card" style={{ color: "#14181E", display: "block" }}>
                <div className="row center" style={{ justifyContent: "space-between", marginBottom: 16 }}>
                  <span className="mono" style={{ fontSize: 15 }}>
                    Vault {vaultId(vault.datum.vaultName)}
                  </span>
                  <div className="row tight">
                    <Chip tone="outline">{role === "trader" ? "Trader" : "Funder"}</Chip>
                    <Chip tone={STATE_TONE[status]}>{STATE_LABEL[status]}</Chip>
                  </div>
                </div>
                <p className="muted small">Equity</p>
                <p className="mono" style={{ fontSize: 28, marginBottom: 14 }}>
                  {ada(equity)} <span className="muted" style={{ fontSize: 14 }}>ADA</span>
                </p>
                <div style={{ position: "relative", height: 8, background: "#F1EEE7", borderRadius: 4, marginBottom: 8 }}>
                  <div style={{ position: "absolute", left: 0, top: 0, bottom: 0, width: `${pct}%`, background: status === "WARNING" || status === "RESTRICTED" ? "#D97706" : status === "LIQUIDATION" ? "#BE123C" : "#047857", borderRadius: 4 }} />
                </div>
                <div className="mono xs muted row" style={{ justifyContent: "space-between", gap: 8 }}>
                  <span>Floor {ada(l.floor, 0)}</span>
                  <span>{Date.now() > vault.datum.expiry ? "Ended" : `${until(vault.datum.expiry)} left`}</span>
                  <span>Target {ada(l.target, 0)}</span>
                </div>
              </Link>
            );
          })}
          {closedCards.map((v) => (
            <Link key={v.name} to={`/vaults/${v.name}`} className="card" style={{ color: "#14181E", display: "block" }}>
              <div className="row center" style={{ justifyContent: "space-between", marginBottom: 16 }}>
                <span className="mono" style={{ fontSize: 15 }}>
                  Vault {vaultId(v.name)}
                </span>
                <div className="row tight">
                  <Chip tone="outline">{v.role === "trader" ? "Trader" : "Funder"}</Chip>
                  <Chip tone={v.status === "liquidated" ? "red" : v.status === "paid_out" ? "green" : "gray"}>{CLOSED_LABEL[v.status]}</Chip>
                </div>
              </div>
              <p className="muted small">Final payout to trader</p>
              <p className="mono" style={{ fontSize: 28, marginBottom: 14 }}>
                {ada(v.trader_paid)} <span className="muted" style={{ fontSize: 14 }}>ADA</span>
              </p>
              <div style={{ height: 8, background: "#F1EEE7", borderRadius: 4, marginBottom: 8 }} />
              <div className="mono xs muted row" style={{ justifyContent: "space-between" }}>
                <span>Floor {ada(v.min_equity, 0)}</span>
                <span>Closed</span>
                <span>Target {ada(v.target_equity, 0)}</span>
              </div>
            </Link>
          ))}
        </div>
      )}
    </main>
  );
}
