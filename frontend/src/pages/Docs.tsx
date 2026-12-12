import type { ReactNode } from "react";
import { Link } from "react-router-dom";

import { Chip, useAsync } from "../components/ui";
import { api, type AppConfig } from "../lib/api";
import { explorerAddr } from "../lib/format";

// Help (with the live deployment table), Terms and risks, and 404.

const REPO = "https://github.com/festusisaac/Vawltline";
const ISSUES = `${REPO}/issues`;
const explorerPolicy = (id: string) => `https://preprod.cardanoscan.io/tokenPolicy/${id}`;

export function HelpPage() {
  const { data } = useAsync(() => api<AppConfig>("/config"), []);
  const d = data?.deployment;
  const rows: [string, string | undefined, string | undefined][] = d
    ? [
        ["Vault validator", d.vault.address, explorerAddr(d.vault.address)],
        ["Vault NFT policy", d.vault.scriptHash, explorerPolicy(d.vault.scriptHash)],
        ["Oracle", d.oracle.address, explorerAddr(d.oracle.address)],
        ["Swap pool", d.pool.address, explorerAddr(d.pool.address)],
        ["tUSD policy (test token)", d.tusd.policyId, explorerPolicy(d.tusd.policyId)],
        ["Linear Vesting (IOG)", d.vesting.address, explorerAddr(d.vesting.address)],
      ]
    : [];

  return (
    <main className="page medium">
      <h1 style={{ fontSize: 32, marginBottom: 8 }}>Help and docs</h1>
      <p className="muted" style={{ marginBottom: 28 }}>
        Everything you need to fund, trade and verify. Short answers first, details after.
      </p>
      <div className="row" style={{ alignItems: "flex-start" }}>
        <Steps
          title="Start as a funder"
          steps={[
            <>Connect a Cardano wallet on preprod and get test ADA from the faucet.</>,
            <>
              <Link to="/offers/new">Post an offer</Link> with your capital, drawdown, target and split.
            </>,
            <>
              Review applications in your <Link to="/inbox">Inbox</Link> and approve a trader.
            </>,
            <>
              <Link to="/create">Fund the vault</Link>. The rules lock on-chain the moment it's created.
            </>,
            <>Watch it from your vault page. You'll get alerts on warning, breach and target.</>,
          ]}
        />
        <Steps
          title="Start as a trader"
          steps={[
            <>
              Connect your wallet and fill in your <Link to="/settings">profile</Link>.
            </>,
            <>
              Browse the <Link to="/marketplace">marketplace</Link> and apply to offers that fit you.
            </>,
            <>
              Once funded, trade from the <Link to="/vaults">vault dashboard</Link>. Every trade is checked on-chain.
            </>,
            <>Hit the target and trigger the payout. Your share streams to you through vesting.</>,
            <>
              Claim from <Link to="/payouts">Payouts</Link> whenever you like.
            </>,
          ]}
        />
      </div>

      <div className="card" style={{ marginTop: 20 }}>
        <h2 className="section-title">Glossary</h2>
        {[
          ["Equity", "The vault's value in ADA: its ADA plus its tUSD valued at the oracle price, minus the haircut."],
          ["Haircut", "A 5% safety discount on tUSD so holdings are never overvalued."],
          ["Floor", "The lowest equity allowed. Below it, anyone can liquidate and the funder gets what's left."],
          ["Restricted", "Just above the floor. Only trades that reduce risk (selling tUSD) are allowed."],
          ["Target", "The equity at which profit can be paid out. The vault must be all ADA, so profits are real, not on paper."],
          ["Vesting", "The trader's payout unlocks gradually through Input Output's Linear Vesting contract."],
          ["Oracle", "The price source the vault trusts. In beta, a demo oracle we operate; prices older than 10 minutes are rejected."],
        ].map(([k, v]) => (
          <div key={k} className="kv" style={{ alignItems: "flex-start" }}>
            <span style={{ minWidth: 110 }}>{k}</span>
            <span style={{ flex: 1 }}>{v}</span>
          </div>
        ))}
      </div>

      <div className="card" style={{ marginTop: 20 }} id="security">
        <h2 className="section-title" style={{ marginBottom: 4 }}>
          Verify it yourself
        </h2>
        <p className="muted small" style={{ marginBottom: 12 }}>
          Every contract is public on {data?.network ?? "preprod"}. Compare these with the code on <a href={REPO}>GitHub</a>.
        </p>
        {!d ? (
          <p className="muted small">The server hasn't published a deployment yet.</p>
        ) : (
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th>Contract</th>
                  <th>Address or policy ID</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {rows.map(([label, value, link]) => (
                  <tr key={label}>
                    <td>{label}</td>
                    <td className="mono xs" style={{ wordBreak: "break-all" }}>
                      {value}
                    </td>
                    <td>
                      <a href={link} target="_blank" rel="noreferrer" className="small" style={{ whiteSpace: "nowrap" }}>
                        Explorer ↗
                      </a>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="cards" style={{ marginTop: 20 }}>
        <Link to="/break" className="card" style={{ color: "#14181E" }}>
          <strong>Security model →</strong>
          <p className="muted small">See every attack we test and run them yourself. The full table is in the repository's spec/vault.md.</p>
        </Link>
        <Link to="/terms" className="card" style={{ color: "#14181E" }}>
          <strong>Terms and risks →</strong>
          <p className="muted small">What the beta does and doesn't protect you from.</p>
        </Link>
        <a href={ISSUES} target="_blank" rel="noreferrer" className="card" style={{ color: "#14181E" }}>
          <strong>Contact →</strong>
          <p className="muted small">Open an issue on GitHub.</p>
        </a>
      </div>
    </main>
  );
}

function Steps({ title, steps }: { title: string; steps: ReactNode[] }) {
  return (
    <div className="card" style={{ flex: "1 1 380px" }}>
      <h2 className="section-title">{title}</h2>
      <ol style={{ paddingLeft: 20, display: "flex", flexDirection: "column", gap: 10 }}>
        {steps.map((s, i) => (
          <li key={i}>{s}</li>
        ))}
      </ol>
    </div>
  );
}

const TERMS: [string, string][] = [
  [
    "1. What Vawltline is",
    "Software that lets a funder lock capital in a Cardano smart contract and a trader trade it under rules the contract enforces. Vawltline is not a broker, exchange, custodian or investment adviser.",
  ],
  [
    "2. Smart-contract risk",
    "Code can contain bugs. A flaw could lock or lose funds in ways the rules don't intend. We test against known attacks, but testing is not a guarantee, and the contracts are unaudited.",
  ],
  [
    "3. Oracle and market risk",
    "The vault values tUSD using one price source. If that source is wrong, late or offline, trades may be rejected or liquidations may trigger at prices that differ from the market. The vault enforces its rules; it does not protect against market losses within those rules.",
  ],
  [
    "4. Liquidation and settlement",
    "Cardano doesn't watch prices on its own. A breached vault is only liquidated when someone submits a transaction, so equity can fall further below the floor before that happens.",
  ],
  [
    "5. Off-chain features",
    "Offers, applications, profiles and alerts are stored on our servers, not on-chain. They can be unavailable. Vault rules, balances and payouts live on-chain and don't depend on our servers.",
  ],
  [
    "6. Fees",
    "During the preprod beta, Vawltline charges no fees. Planned mainnet fees (a share of profit on payout and a vault creation fee) will be shown before you sign. Entry fees between funders and traders are set by funders.",
  ],
  ["7. Eligibility", "You must be 18 or older and allowed to use these services where you live."],
];

export function TermsPage() {
  return (
    <main className="page narrow">
      <Chip tone="amber">Draft · needs legal review before mainnet</Chip>
      <h1 style={{ fontSize: 32, margin: "12px 0 4px" }}>Terms and risks</h1>
      <p className="muted small" style={{ marginBottom: 24 }}>
        Last updated 12 Dec 2026
      </p>
      <div className="card" style={{ marginBottom: 24 }}>
        <h2 className="section-title">The short version</h2>
        <ul style={{ paddingLeft: 20, display: "flex", flexDirection: "column", gap: 8 }}>
          <li>Vawltline is a beta on Cardano's preprod testnet. It uses test ADA with no real value.</li>
          <li>The smart contracts have not been audited.</li>
          <li>Prices come from a demo oracle we operate. That is a trust assumption.</li>
          <li>We never hold your keys or your funds. Your wallet signs everything.</li>
          <li>Nothing here is financial advice.</li>
        </ul>
      </div>
      {TERMS.map(([h, p]) => (
        <section key={h} style={{ marginBottom: 20 }}>
          <h2 style={{ fontSize: 18, marginBottom: 6 }}>{h}</h2>
          <p className="muted">{p}</p>
        </section>
      ))}
      <section style={{ marginBottom: 20 }}>
        <h2 style={{ fontSize: 18, marginBottom: 6 }}>8. Contact</h2>
        <p className="muted">
          Open an issue on <a href={ISSUES}>GitHub</a>.
        </p>
      </section>
      <Link to="/help">← Back to help</Link>
    </main>
  );
}

export function NotFoundPage() {
  return (
    <main className="page narrow">
      <div className="card empty">
        <div className="status-icon gray" aria-hidden="true">
          ?
        </div>
        <h2>Page not found</h2>
        <p className="muted">That link doesn't lead anywhere. Your vaults are safe; they live on-chain, not on this page.</p>
        <Link to="/vaults" className="btn primary">
          Your vaults
        </Link>
      </div>
    </main>
  );
}
