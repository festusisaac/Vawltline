import { Link } from "react-router-dom";

import { Footer } from "../components/Shell";
import { Brand, Chip, EquityBar, ShieldIcon } from "../components/ui";

// The public landing page. Its sample vault card is an illustration, labelled
// as such; every number in the app itself comes from the chain.

const ATTACKS = [
  "Steal the capital",
  "Rewrite the profit split",
  "Trade past the drawdown floor",
  "Use a fake price oracle",
  "Funder pulls money mid-challenge",
];

const FAQ: [string, string][] = [
  [
    "What happens if the price crashes?",
    "If the vault's value falls below the floor, anyone can submit a liquidation and the remaining funds go back to the funder. The vault is valued using a price oracle with a safety margin.",
  ],
  [
    "Can the funder take the trader's profits?",
    "No. Once the target is hit, the payout is enforced by the contract. The trader's share goes into a vesting contract the funder can't touch during the vesting period.",
  ],
  ["Can the trader withdraw the capital?", "No. Every trade must return the full value to the vault. Sending funds anywhere else is rejected on-chain."],
  ["What if the trader disappears?", "After the deadline, anyone can settle the vault and the funds are returned according to the rules."],
  [
    "Is this live with real money?",
    "Not yet. Vawltline is in beta on Cardano's preprod testnet and uses a demo price oracle. Mainnet would use a production oracle such as Charli3 or Orcfax.",
  ],
  [
    "Who checks the price?",
    "In this beta, a demo oracle we operate. The vault only accepts prices from that specific oracle and rejects stale ones.",
  ],
];

export function LandingPage() {
  return (
    <div className="landing">
      <header className="site-header">
        <div className="nav">
          <Brand />
          <nav className="nav-links" aria-label="Sections">
            <a href="#how">How it works</a>
            <a href="#security">Security</a>
            <a href="#who">For funders</a>
            <a href="#who">For traders</a>
            <Link to="/marketplace">Get funded</Link>
            <a href="#faq">FAQ</a>
          </nav>
          <span className="beta-pill">Beta · Preprod</span>
          <Link to="/vaults" className="btn primary">
            Launch app
          </Link>
        </div>
      </header>

      <main>
        <div className="inner hero row center" style={{ gap: 48 }}>
          <div style={{ flex: "1 1 440px" }}>
            <p className="muted" style={{ marginBottom: 16 }}>
              Prop trading, enforced by Cardano
            </p>
            <h1>Anyone can be a prop firm.</h1>
            <p style={{ fontSize: 19, color: "#3A424C", margin: "20px 0 32px", maxWidth: 560 }}>
              Fund traders with capital they can trade but never steal. Drawdown limits, profit splits and payouts are enforced by smart contracts, not
              promises.
            </p>
            <div className="row tight">
              <Link to="/vaults" className="btn primary lg">
                Launch app
              </Link>
              <Link to="/break" className="btn secondary lg">
                Try to break it
              </Link>
            </div>
          </div>
          <div style={{ flex: "1 1 380px" }}>
            <div className="card lg" aria-label="Example vault (illustration)">
              <div className="row center" style={{ justifyContent: "space-between", marginBottom: 14 }}>
                <span className="mono">Example vault</span>
                <Chip tone="green">Active</Chip>
              </div>
              <p className="muted small">Equity</p>
              <p className="mono" style={{ fontSize: 34 }}>
                10,240.00 <span className="muted" style={{ fontSize: 16 }}>ADA</span>
              </p>
              <p className="mono small" style={{ color: "#047857", marginBottom: 20 }}>
                +240.00 (+2.4%)
              </p>
              <EquityBar equity={10_240e6} floor={9_000e6} start={10_000e6} target={11_000e6} labels={false} />
              <div className="row mono xs muted" style={{ justifyContent: "space-between", margin: "8px 0 16px" }}>
                <span>Floor 9,000</span>
                <span>Target 11,000</span>
              </div>
              <div className="row center tight small">
                <ShieldIcon size={18} /> Rules locked on-chain · Split 80/20
              </div>
            </div>
          </div>
        </div>

        <section>
          <div className="inner">
            <h2 style={{ marginBottom: 32 }}>Traders carry all the trust. Firms hold all the power.</h2>
            <div className="cards">
              {[
                ["Payouts denied", "Hit the target, then get told you broke a rule you never saw."],
                ["Rules that change", "Terms shift mid-challenge, and the trader has no say."],
                ["Firms that vanish", "When a firm collapses, traders' earnings go with it."],
              ].map(([t, b]) => (
                <div key={t} className="card">
                  <h3 style={{ fontSize: 18, marginBottom: 8 }}>{t}</h3>
                  <p className="muted">{b}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section id="how">
          <div className="inner">
            <h2 style={{ marginBottom: 32 }}>Three steps. No middleman.</h2>
            <div className="cards">
              {[
                ["01", "Fund a vault", "A funder locks capital in a Cardano smart contract and sets the rules: drawdown floor, profit target, split and deadline."],
                [
                  "02",
                  "Trade inside the rules",
                  "The trader trades the vault's capital. Every trade is checked on-chain. Anything that breaks the rules is rejected before it happens.",
                ],
                [
                  "03",
                  "Get paid automatically",
                  "Hit the target and anyone can trigger the payout. The trader's share streams to them through a vesting contract. The funder gets capital plus their share.",
                ],
              ].map(([n, t, b]) => (
                <div key={n}>
                  <p className="mono muted" style={{ marginBottom: 8 }}>
                    {n}
                  </p>
                  <h3 style={{ fontSize: 20, marginBottom: 8 }}>{t}</h3>
                  <p className="muted">{b}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section id="security" style={{ background: "#F3EFE6" }}>
          <div className="inner row center" style={{ gap: 48 }}>
            <div style={{ flex: "1 1 380px" }}>
              <h2>Don't trust us. Try to break it.</h2>
              <p className="muted" style={{ margin: "16px 0 24px" }}>
                Each attack is a real transaction built against a live vault and evaluated with the deployed validators. They reject every one.
              </p>
              <p className="mono" style={{ fontSize: 40, color: "#047857" }}>
                5 / 5 <span className="muted" style={{ fontSize: 16 }}>attacks blocked</span>
              </p>
              <Link to="/break" className="btn dark" style={{ marginTop: 20 }}>
                Open Break the Vault
              </Link>
            </div>
            <div className="card" style={{ flex: "1 1 380px" }}>
              {ATTACKS.map((a) => (
                <div key={a} className="list-row">
                  <span style={{ flex: 1 }}>{a}</span>
                  <span className="small" style={{ color: "#BE123C" }}>
                    ✕ rejected
                  </span>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section id="who">
          <div className="inner row" style={{ gap: 48 }}>
            {[
              [
                "For funders",
                [
                  "Your capital can be traded, never withdrawn by the trader.",
                  "Losses are capped at the floor you set.",
                  "Breach the floor and anyone can return what's left to you.",
                  "Earn your share of every profitable challenge.",
                ],
              ],
              [
                "For traders",
                [
                  "Rules are locked on-chain the moment the vault is created.",
                  "The funder can't close your vault early or change terms.",
                  "Hit the target and your payout can't be refused.",
                  "Your share streams to you on a fixed schedule.",
                ],
              ],
            ].map(([title, items]) => (
              <div key={title as string} style={{ flex: "1 1 380px" }}>
                <h2 style={{ marginBottom: 20 }}>{title as string}</h2>
                {(items as string[]).map((i) => (
                  <p key={i} className="row tight" style={{ padding: "8px 0", flexWrap: "nowrap" }}>
                    <span style={{ color: "#047857" }} aria-hidden="true">
                      ✓
                    </span>
                    {i}
                  </p>
                ))}
              </div>
            ))}
          </div>
        </section>

        <section>
          <div className="inner">
            <h2 style={{ marginBottom: 32 }}>Built to be sustainable.</h2>
            <div className="cards">
              {[
                ["Protocol fee", "A small share of profits on each successful payout."],
                ["Vault creation fee", "A flat fee for funders opening new vaults."],
                ["Pro tools", "Vault templates, risk profiles and a marketplace that matches funders with traders."],
              ].map(([t, b]) => (
                <div key={t} className="card">
                  <h3 style={{ fontSize: 18, marginBottom: 8 }}>{t}</h3>
                  <p className="muted">{b}</p>
                </div>
              ))}
            </div>
            <p className="muted small" style={{ marginTop: 16 }}>
              Fees are planned for mainnet. The preprod beta is free.
            </p>
          </div>
        </section>

        <section>
          <div className="inner">
            <h2>Open, verifiable, on-chain.</h2>
            <p className="muted" style={{ margin: "16px 0 24px", maxWidth: 720 }}>
              Validators written in Aiken. Payouts use the Linear Vesting contract from Input Output's Contracts Library. Every rule is public on GitHub.
            </p>
            <div className="row tight" style={{ marginBottom: 20 }}>
              {["Aiken", "MeshJS", "Contracts Library", "cardano-init", "Preprod"].map((t) => (
                <Chip key={t} tone="outline">
                  {t}
                </Chip>
              ))}
            </div>
            <a href="https://github.com/festusisaac/Vawltline" target="_blank" rel="noreferrer">
              View the code →
            </a>
          </div>
        </section>

        <section id="faq">
          <div className="inner">
            <h2 style={{ marginBottom: 24 }}>Questions</h2>
            {FAQ.map(([q, a]) => (
              <details key={q} className="card flat" style={{ marginBottom: 12 }}>
                <summary style={{ cursor: "pointer", fontWeight: 500 }}>{q}</summary>
                <p className="muted" style={{ marginTop: 10 }}>
                  {a}
                </p>
              </details>
            ))}
          </div>
        </section>

        <section style={{ background: "#14181E", color: "#fff" }}>
          <div className="inner row center" style={{ justifyContent: "space-between" }}>
            <h2 style={{ color: "#fff" }}>Fund a vault in under a minute.</h2>
            <div className="row tight">
              <Link to="/vaults" className="btn primary lg">
                Launch app
              </Link>
              <Link to="/help" className="btn secondary lg">
                Read the docs
              </Link>
            </div>
          </div>
        </section>
      </main>
      <Footer />
    </div>
  );
}
