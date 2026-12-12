import { useState } from "react";
import { Link } from "react-router-dom";
import { equity, type AttackResult, type OracleDatum, type Vault, type VawltlineClient } from "vawltline-app-off-chain";

import { NeedWallet } from "../components/Shell";
import { useTx } from "../components/tx";
import { Chip, ErrorState, Loading, useAsync } from "../components/ui";
import { chain } from "../lib/chain";
import { ada, vaultId } from "../lib/format";
import { live, snapTusd, STATE_LABEL } from "../lib/vaults";
import { useWallet } from "../lib/wallet";
import { asPayer } from "./Vault";

// Break the Vault: each card builds a real malicious transaction against a
// live vault and asks for it to be evaluated with the deployed validators.
// A rejected transaction is never signed or submitted; the evidence is the
// validator's own error. Attacks only target Vawltline's own contracts.

type Payer = ReturnType<typeof asPayer>;
type Ctx = { client: VawltlineClient; vault: Vault; price: OracleDatum; payer: Payer; haircutBps: bigint };

type Attack = {
  id: string;
  title: string;
  desc: (c: Ctx | null) => string;
  why: string;
  /** Why the attack can't be built against this vault, if so. */
  blocked?: (c: Ctx) => string | null;
  run: (c: Ctx) => Promise<AttackResult>;
};

const FAKE_KEY = "vawltline.fakeOracle";
type Fake = { unit: string; address: string };
const savedFake = (): Fake | null => {
  try {
    return JSON.parse(localStorage.getItem(FAKE_KEY) ?? "null") as Fake | null;
  } catch {
    return null;
  }
};

/** The smallest purchase that takes equity below the floor, if the vault can afford it. */
function breachingBuy(c: Ctx): bigint | null {
  const { vault: v, price: p, haircutBps } = c;
  const eq = equity(v.ada, v.tusd, p.priceNum, p.priceDen, haircutBps);
  const headroom = eq - v.datum.minEquity;
  if (headroom < 0n) return null;
  // Buying q tUSD loses q·price·haircut of equity to the haircut.
  let q = snapTusd(((headroom + 1n) * p.priceDen * 10_000n) / (p.priceNum * haircutBps), p);
  const step = snapTusd(p.priceDen * 1_000n, p) || p.priceDen;
  for (let i = 0; i < 4; i++) {
    const after = equity(v.ada - (q * p.priceNum) / p.priceDen, v.tusd + q, p.priceNum, p.priceDen, haircutBps);
    if (after < v.datum.minEquity) break;
    q += step;
  }
  return (q * p.priceNum) / p.priceDen <= v.ada - 2_000_000n ? q : null;
}

const ATTACKS: Attack[] = [
  {
    id: "A1",
    title: "Steal capital",
    desc: () => "The trader signs a trade that sends 10 ADA from the vault to their own wallet while staying above the floor.",
    why: "A trade cannot reduce the vault's total value. Funds can only move to the approved pool.",
    run: (c) => c.client.attackStealCapital(c.payer, c.vault, 10_000_000n),
  },
  {
    id: "A2",
    title: "Rewrite the rules",
    desc: () => "The trader keeps the funds in the vault but changes the datum to a 100/0 split and a lower target.",
    why: "The vault's rules must be byte-identical before and after every trade.",
    run: (c) => c.client.attackRewriteRules(c.payer, c.vault),
  },
  {
    id: "A3",
    title: "Bypass the risk limit",
    desc: (c) =>
      `The trader buys so much tUSD that oracle-valued equity drops below the ${c ? ada(c.vault.datum.minEquity, 0) : "floor"} ADA floor.`,
    why: "Equity after the trade, valued with the oracle and haircut, must stay at or above the floor.",
    blocked: (c) =>
      breachingBuy(c) === null
        ? "This vault has too much room above its floor for one purchase to breach it (the haircut is 5%). Use a practice vault, which has a tight floor."
        : null,
    run: (c) => c.client.attackBypassRiskLimit(c.payer, c.vault, breachingBuy(c)!),
  },
  {
    id: "A4",
    title: "Fake oracle",
    desc: () => "The attacker attaches a look-alike oracle with a crashed price (0.001 ADA per tUSD) to force a liquidation.",
    why: "Only the oracle NFT fixed when the contracts were deployed is accepted.",
    blocked: () => (savedFake() ? null : "Deploy your counterfeit oracle first (one transaction from your wallet, about 2 ADA locked)."),
    run: (c) => {
      const f = savedFake()!;
      return c.client.attackFakeOracle(c.payer, c.vault, f.unit, f.address);
    },
  },
  {
    id: "A5",
    title: "Funder rug-pull",
    desc: () => "The funder tries to withdraw their capital while the vault is healthy and the challenge is running.",
    why: "There is no early-exit path for the funder. Only breach, payout or expiry can close a vault.",
    run: (c) => c.client.attackFunderRugPull(c.payer, c.vault),
  },
];

type Outcome = { state: "running" } | { state: "rejected"; error: string; parts: string[] } | { state: "accepted" } | { state: "error"; message: string };

export function BreakPage() {
  const { address, api: walletApi, keyHash } = useWallet();
  const run = useTx();
  const [target, setTarget] = useState<string | null>(null);
  const [results, setResults] = useState<Record<string, Outcome>>({});
  const [fakeVersion, setFakeVersion] = useState(0);

  const { data, error, loading, reload } = useAsync(
    async () => {
      const { client, record } = await chain();
      const [vaults, price] = await Promise.all([client.listVaults(), client.oraclePrice()]);
      const rows = vaults
        .map((v) => live(client, v, price, keyHash))
        .filter((l) => l.status !== "EXPIRED" && l.status !== "LIQUIDATION")
        .sort((a, b) => (a.role === "viewer" ? 1 : 0) - (b.role === "viewer" ? 1 : 0));
      return { client, price, rows, haircutBps: BigInt(record.risk.haircutBps) };
    },
    [keyHash, fakeVersion],
  );

  if (!address || !walletApi) {
    return (
      <main className="page">
        <Intro />
        <NeedWallet
          title="Connect to run the attacks"
          body="Your wallet signs nothing here: it only supplies the inputs the transactions need to be evaluated. Rejected transactions never reach the chain."
        />
      </main>
    );
  }
  if (error) {
    return (
      <main className="page">
        <Intro />
        <ErrorState error={error} retry={reload} />
      </main>
    );
  }
  if (loading || !data) {
    return (
      <main className="page">
        <Intro />
        <Loading />
      </main>
    );
  }

  const selected = data.rows.find((r) => r.vault.datum.vaultName === target) ?? data.rows[0] ?? null;
  const ctx: Ctx | null = selected
    ? { client: data.client, vault: selected.vault, price: data.price, payer: asPayer(walletApi), haircutBps: data.haircutBps }
    : null;
  const blockedCount = Object.values(results).filter((r) => r.state === "rejected").length;

  const attack = async (a: Attack) => {
    if (!ctx) return;
    setResults((r) => ({ ...r, [a.id]: { state: "running" } }));
    try {
      const res = await a.run(ctx);
      setResults((r) => ({
        ...r,
        [a.id]: res.rejected ? { state: "rejected", error: res.reason, parts: res.failedParts } : { state: "accepted" },
      }));
    } catch (err) {
      setResults((r) => ({ ...r, [a.id]: { state: "error", message: err instanceof Error ? err.message : String(err) } }));
    }
  };

  const runAll = async () => {
    for (const a of ATTACKS) if (ctx && !a.blocked?.(ctx)) await attack(a);
  };

  const deployFake = () =>
    run({
      title: "Deploy a counterfeit oracle",
      rows: [
        { label: "Price", value: "0.001 ADA per tUSD (crashed)" },
        { label: "Locked", value: "2 ADA, at a script only you control" },
      ],
      note: "A real transaction from your wallet: an oracle that looks like ours but carries a different NFT. A4 then tries to use it.",
      build: async () => {
        const r = await data.client.deployOracleInstance(asPayer(walletApi), { num: 1n, den: 1_000n });
        localStorage.setItem(FAKE_KEY, JSON.stringify({ unit: r.unit, address: r.address }));
        return r.tx;
      },
      successTitle: "Counterfeit oracle deployed",
      successDetail: "Now run A4 against the vault.",
      onConfirmed: () => setFakeVersion((n) => n + 1),
    });

  const createPractice = () => {
    if (!keyHash) return;
    let name = "";
    run({
      title: "Create a practice vault",
      rows: [
        { label: "Capital", value: "50 ADA (you are funder and trader)" },
        { label: "Floor / target", value: "48.50 / 55 ADA" },
        { label: "Deadline", value: "24 hours" },
      ],
      note: "A tight floor so every attack applies. Settle it after the deadline to get the ADA back.",
      build: async () => {
        const r = await data.client.createVault(asPayer(walletApi), {
          trader: keyHash,
          initialEquity: 50_000_000n,
          minEquity: 48_500_000n,
          targetEquity: 55_000_000n,
          traderSplitBps: 8_000n,
          expiry: Date.now() + 86_400_000,
          payoutVestDurationMs: 300_000,
          payoutRecoveryDelayMs: 86_400_000,
        });
        name = r.vaultName;
        return r.tx;
      },
      successTitle: "Practice vault created",
      onConfirmed: async () => {
        setTarget(name);
        setResults({});
        await reload();
      },
    });
  };

  return (
    <main className="page">
      <Intro />
      <div className="card" style={{ marginBottom: 24 }}>
        <div className="row center" style={{ gap: 24 }}>
          <div>
            <p className="muted small">Attacks blocked</p>
            <p className="mono" style={{ fontSize: 32, color: blockedCount === ATTACKS.length ? "#047857" : "#14181E" }}>
              {blockedCount} / {ATTACKS.length}
            </p>
          </div>
          <div className="field grow" style={{ minWidth: 260 }}>
            <label htmlFor="target">Target vault</label>
            {data.rows.length ? (
              <select
                id="target"
                className="input"
                value={selected?.vault.datum.vaultName ?? ""}
                onChange={(e) => {
                  setTarget(e.target.value);
                  setResults({});
                }}
              >
                {data.rows.map((r) => (
                  <option key={r.vault.datum.vaultName} value={r.vault.datum.vaultName}>
                    Vault {vaultId(r.vault.datum.vaultName)} · {ada(r.equity, 0)} ADA · {STATE_LABEL[r.status]}
                    {r.role !== "viewer" ? ` · yours (${r.role})` : ""}
                  </option>
                ))}
              </select>
            ) : (
              <p className="small muted">No live vault to attack yet.</p>
            )}
          </div>
          <div className="row tight">
            <button type="button" className="btn ghost" onClick={createPractice}>
              New practice vault
            </button>
            <button type="button" className="btn ghost" onClick={() => setResults({})}>
              Reset
            </button>
            <button type="button" className="btn dark" disabled={!ctx} onClick={() => void runAll()}>
              Run all attacks
            </button>
          </div>
        </div>
      </div>

      <div className="cards" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 380px), 1fr))" }}>
        {ATTACKS.map((a) => {
          const r = results[a.id];
          const cant = ctx ? a.blocked?.(ctx) ?? null : "Pick a target vault.";
          const done = r?.state === "rejected";
          return (
            <div key={a.id} className="card" style={{ borderColor: done ? "#A9D9C2" : r?.state === "accepted" ? "#F4B9C6" : undefined }}>
              <div className="row center" style={{ justifyContent: "space-between", marginBottom: 10 }}>
                <span className="row center tight">
                  <Chip tone="gray">{a.id}</Chip>
                  <strong>{a.title}</strong>
                </span>
                <button type="button" className="btn secondary" disabled={Boolean(cant) || r?.state === "running"} onClick={() => void attack(a)}>
                  {r?.state === "running" ? "Evaluating…" : "Run attack"}
                </button>
              </div>
              <p className="small" style={{ marginBottom: 12 }}>
                {a.desc(ctx)}
              </p>
              <div className="kv">
                <span>Expected</span>
                <span>rejected</span>
              </div>
              <div className="kv">
                <span>Actual</span>
                <span
                  style={{
                    color: done ? "#047857" : r?.state === "running" ? "#A1500A" : r?.state === "accepted" || r?.state === "error" ? "#BE123C" : "#5B6470",
                  }}
                >
                  {!r ? "not run" : r.state === "running" ? "evaluating…" : r.state === "rejected" ? `rejected by ${r.parts.join(", ")} ✓` : r.state === "accepted" ? "accepted (not submitted)" : "could not build"}
                </span>
              </div>
              {cant && !r && (
                <p className="hint" style={{ marginTop: 10 }}>
                  {cant}{" "}
                  {a.id === "A4" && (
                    <button type="button" className="link-btn" onClick={deployFake}>
                      Deploy counterfeit oracle
                    </button>
                  )}
                </p>
              )}
              {done && (
                <>
                  <p className="small" style={{ marginTop: 10 }}>
                    <b>Why:</b> {a.why}
                  </p>
                  <p className="label" style={{ marginTop: 10 }}>
                    Validator error
                  </p>
                  <pre className="code-box">{r.error}</pre>
                </>
              )}
              {r?.state === "accepted" && (
                <p className="error-text" style={{ marginTop: 10 }}>
                  The validators accepted this transaction. It was not signed or submitted. Please report it.
                </p>
              )}
              {r?.state === "error" && (
                <p className="error-text" style={{ marginTop: 10 }}>
                  {r.message}
                </p>
              )}
            </div>
          );
        })}
      </div>
      <p className="hint" style={{ marginTop: 20, maxWidth: 720 }}>
        Rejected transactions never reach the chain, so there is no explorer link. The evidence is the validator's own error, returned when the
        transaction is evaluated. The full list of attacks and the checks that stop them is in the <Link to="/help">security model</Link>.
      </p>
    </main>
  );
}

function Intro() {
  return (
    <>
      <h1 style={{ fontSize: 36, marginBottom: 8 }}>Try to break it.</h1>
      <p className="muted" style={{ marginBottom: 28, maxWidth: 720 }}>
        Each card builds a real malicious transaction against a live vault on preprod and runs the deployed validators' exact scripts on it. The validators decide. Nothing is faked.
      </p>
    </>
  );
}
