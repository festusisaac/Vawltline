import { Link } from "react-router-dom";
import { decodeVestingDatum } from "vawltline-app-off-chain";

import { NeedWallet } from "../components/Shell";
import { useTx } from "../components/tx";
import { Chip, Empty, ErrorState, SkeletonCard, useAsync } from "../components/ui";
import { chain } from "../lib/chain";
import { ada, explorerTx, shortDate, until, vaultId } from "../lib/format";
import { myClosedVaults } from "../lib/vaults";
import { useWallet } from "../lib/wallet";
import { asPayer } from "./Vault";

// Your payouts: the vesting UTxOs (contracts-library Linear Vesting) whose
// beneficiary is your key, read from the chain, plus completed payouts from
// the indexed history. Claiming uses the library's own claim transaction.

/** Vested amount at `now`, as the vesting validator computes it (linear, floored). */
export function vestedAt(total: bigint, start: number, end: number, now = Date.now()): bigint {
  if (now <= start) return 0n;
  if (now >= end) return total;
  return (total * BigInt(Math.floor(now - start))) / BigInt(end - start);
}

export function PayoutsPage() {
  const { address, api: walletApi, keyHash } = useWallet();
  const run = useTx();

  const { data, error, loading, reload } = useAsync(
    async () => {
      if (!keyHash) return null;
      const { client, record } = await chain();
      const [utxos, closed] = await Promise.all([client.provider.fetchAddressUTxOs(record.vesting.address), myClosedVaults(keyHash)]);
      const paid = closed.filter((v) => v.role === "trader" && v.trader_paid > 0);
      const streams = utxos.flatMap((u) => {
        try {
          const datum = decodeVestingDatum(u.output.plutusData!);
          if (datum.beneficiary.hash !== keyHash) return [];
          const total = datum.vesting[0]?.total ?? 0n;
          const remaining = BigInt(u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0");
          const claimed = total > remaining ? total - remaining : 0n;
          const vested = vestedAt(total, datum.startTime, datum.endTime);
          const from = paid.find((v) => v.trader_paid === Number(total) && Math.abs((v.closed_at ?? 0) - datum.startTime) < 600_000);
          return [{ utxo: u, datum, total, claimed, vested, claimable: vested > claimed ? vested - claimed : 0n, from }];
        } catch {
          return [];
        }
      });
      const done = paid.filter((v) => !streams.some((s) => s.from?.name === v.name));
      return { client, streams, done };
    },
    [keyHash],
    30_000,
  );

  if (!address || !walletApi) {
    return (
      <main className="page medium">
        <h1 style={{ fontSize: 32, marginBottom: 24 }}>Your payouts</h1>
        <NeedWallet title="Connect to see your payouts" body="Payouts are locked to the trader's key in Linear Vesting. Connect that wallet to claim." />
      </main>
    );
  }

  const streams = data?.streams ?? [];
  const done = data?.done ?? [];
  const totalEarned = streams.reduce((s, x) => s + Number(x.total), 0) + done.reduce((s, v) => s + v.trader_paid, 0);
  const claimed = streams.reduce((s, x) => s + Number(x.claimed), 0) + done.reduce((s, v) => s + v.trader_paid, 0);
  const claimable = streams.reduce((s, x) => s + Number(x.claimable), 0);

  return (
    <main className="page medium">
      <h1 style={{ fontSize: 32, marginBottom: 8 }}>Your payouts</h1>
      <p className="muted" style={{ marginBottom: 24, maxWidth: 680 }}>
        Payouts stream through Input Output's Linear Vesting contract. The funder can't touch them during the vesting period.
      </p>

      {error ? (
        <ErrorState error={error} retry={reload} />
      ) : loading && !data ? (
        <SkeletonCard />
      ) : streams.length + done.length === 0 ? (
        <Empty title="No payouts yet" body="When one of your vaults hits its target, your share appears here and unlocks every second.">
          <Link to="/vaults" className="btn secondary">
            Your vaults
          </Link>
        </Empty>
      ) : (
        <>
          <div className="card" style={{ marginBottom: 20 }}>
            <div className="grid-2" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: 16 }}>
              <Stat label="Total earned" value={`${ada(totalEarned)} ADA`} />
              <Stat label="Claimed" value={`${ada(claimed)} ADA`} />
              <Stat label="Claimable now" value={`${ada(claimable)} ADA`} tone="#047857" />
            </div>
          </div>
          <div className="stack">
            {streams.map((s) => {
              const pct = s.total ? Number((s.vested * 100n) / s.total) : 0;
              const finished = Date.now() >= s.datum.endTime;
              return (
                <div key={`${s.utxo.input.txHash}#${s.utxo.input.outputIndex}`} className="card">
                  <div className="row center" style={{ justifyContent: "space-between", marginBottom: 12 }}>
                    <div>
                      <p className="muted small">From vault</p>
                      <p className="mono" style={{ fontSize: 18 }}>
                        {s.from ? <Link to={`/vaults/${s.from.name}`}>{vaultId(s.from.name)}</Link> : "Payout"}
                      </p>
                      <p className="muted small">
                        Started {shortDate(s.datum.startTime)} · {finished ? "fully vested" : `vests until ${shortDate(s.datum.endTime)}`}
                      </p>
                    </div>
                    <div className="row center tight">
                      <Chip tone={finished ? "green" : "amber"}>{finished ? "Vested" : "Vesting"}</Chip>
                      <button
                        type="button"
                        className="btn primary"
                        disabled={s.claimable <= 0n}
                        onClick={() =>
                          run({
                            title: "Claim payout",
                            rows: [
                              { label: "Claimable now", value: `${ada(s.claimable)} ADA` },
                              { label: "Still vesting", value: `${ada(s.total - s.vested)} ADA` },
                            ],
                            note: "Claimed with the Linear Vesting contract's own claim transaction. What isn't vested yet stays locked for you.",
                            build: () => data!.client.claimPayout(asPayer(walletApi), s.utxo, s.datum),
                            successTitle: "Payout claimed",
                            explainRejection: "The vesting contract refused the claim. The vested amount is read at the transaction's start time.",
                            onConfirmed: () => reload(),
                          })
                        }
                      >
                        Claim {ada(s.claimable)} ADA
                      </button>
                    </div>
                  </div>
                  <div style={{ height: 8, background: "#F1EEE7", borderRadius: 4, overflow: "hidden", marginBottom: 12 }}>
                    <div style={{ width: `${pct}%`, height: "100%", background: "#34A37B" }} />
                  </div>
                  <div className="grid-2 mono small" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))" }}>
                    <span>Total {ada(s.total)}</span>
                    <span>Vested {ada(s.vested)}</span>
                    <span>Claimed {ada(s.claimed)}</span>
                    <span>{finished ? "Complete" : `${until(s.datum.endTime)} left`}</span>
                  </div>
                </div>
              );
            })}
            {done.map((v) => (
              <div key={v.name} className="card">
                <div className="row center" style={{ justifyContent: "space-between" }}>
                  <div>
                    <p className="muted small">From vault</p>
                    <p className="mono" style={{ fontSize: 18 }}>
                      <Link to={`/vaults/${v.name}`}>{vaultId(v.name)}</Link>
                    </p>
                    <p className="muted small">Target hit on {shortDate(v.closed_at ?? v.created_at)} · fully claimed</p>
                  </div>
                  <div className="row center tight">
                    <Chip tone="green">Complete</Chip>
                    <span className="mono">{ada(v.trader_paid)} ADA</span>
                    {v.closed_tx && (
                      <a href={explorerTx(v.closed_tx)} target="_blank" rel="noreferrer" className="small">
                        View payout ↗
                      </a>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </main>
  );
}

const Stat = ({ label, value, tone }: { label: string; value: string; tone?: string }) => (
  <div>
    <p className="muted small">{label}</p>
    <p className="mono" style={{ fontSize: 22, color: tone }}>
      {value}
    </p>
  </div>
);
