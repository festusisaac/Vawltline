import { output } from "@meshsdk/core";
import { useState } from "react";
import { Link } from "react-router-dom";

import { NeedSignIn } from "../components/Shell";
import { useToast } from "../components/toast";
import { useTx } from "../components/tx";
import { Chip, Empty, ErrorState, SkeletonCard, Tabs, type Tone, useAsync } from "../components/ui";
import { api, ApiError, type Application, type AppStatus } from "../lib/api";
import { chain } from "../lib/chain";
import { initials, shortDate, vaultId } from "../lib/format";
import { useWallet } from "../lib/wallet";
import { funderName, offerTerms } from "./Marketplace";
import { asPayer } from "./Vault";

// The trader's applications, from first look to a funded vault. The entry fee
// is a plain payment to the funder; the server checks it on-chain.

type Tab = "all" | "pending" | "approved" | "funded" | "closed";

const STATUS: Record<AppStatus, { label: string; tone: Tone }> = {
  applied: { label: "Under review", tone: "gray" },
  approved: { label: "Approved", tone: "green" },
  entry_paid: { label: "Entry paid", tone: "green" },
  funded: { label: "Funded", tone: "green" },
  declined: { label: "Declined", tone: "red" },
  withdrawn: { label: "Withdrawn", tone: "gray" },
};

const inTab = (a: Application, t: Tab) =>
  t === "all" ||
  (t === "pending" && a.status === "applied") ||
  (t === "approved" && (a.status === "approved" || a.status === "entry_paid")) ||
  (t === "funded" && a.status === "funded") ||
  (t === "closed" && (a.status === "declined" || a.status === "withdrawn"));

export function ApplicationsPage() {
  const { signedIn, api: walletApi } = useWallet();
  const toast = useToast();
  const run = useTx();
  const [tab, setTab] = useState<Tab>("all");
  const { data, error, loading, reload } = useAsync(() => (signedIn ? api<Application[]>("/me/applications") : Promise.resolve([])), [signedIn], 30_000);

  if (!signedIn) {
    return (
      <main className="page medium">
        <h1 style={{ fontSize: 32, marginBottom: 24 }}>My applications</h1>
        <NeedSignIn what="your applications" />
      </main>
    );
  }

  const withdraw = async (a: Application) => {
    try {
      await api(`/applications/${a.id}`, { method: "PATCH", body: { action: "withdraw" } });
      await reload();
    } catch (e) {
      toast(e instanceof ApiError ? e.message : "Couldn't withdraw", { tone: "warn" });
    }
  };

  const payEntry = (a: Application) => {
    if (!walletApi) return;
    const lovelace = BigInt(a.offer.entryAda) * 1_000_000n;
    run({
      title: `Pay ${a.offer.entryAda} ADA entry fee`,
      rows: [
        { label: "To", value: funderName(a.offer) },
        { label: "Amount", value: `${a.offer.entryAda} ADA` },
      ],
      note: "A plain payment to the funder's wallet. It isn't refundable.",
      build: async () => {
        const { client } = await chain();
        return client.builder.build([output({ address: a.offer.funder.address, value: { lovelace } })], { payer: asPayer(walletApi) });
      },
      successTitle: "Entry fee paid",
      successDetail: "The funder has been told. They can open your vault now.",
      onConfirmed: async (txHash) => {
        await api(`/applications/${a.id}`, { method: "PATCH", body: { action: "entry_paid", entryTx: txHash } });
        await reload();
      },
    });
  };

  const rows = (data ?? []).filter((a) => inTab(a, tab));
  const count = (t: Tab) => (data ?? []).filter((a) => inTab(a, t)).length;

  return (
    <main className="page medium">
      <Chip tone="outline">You are the trader</Chip>
      <div className="row center" style={{ margin: "12px 0 6px", gap: 16 }}>
        <h1 style={{ fontSize: 32, flex: 1 }}>My applications</h1>
        <Link to="/marketplace" className="btn secondary">
          Browse offers
        </Link>
      </div>
      <p className="muted" style={{ marginBottom: 20 }}>
        Track every offer you've applied to, from first look to a funded vault.
      </p>
      <div style={{ marginBottom: 20 }}>
        <Tabs<Tab>
          label="Filter applications"
          value={tab}
          onChange={setTab}
          options={(
            [
              ["all", "All"],
              ["pending", "Under review"],
              ["approved", "Approved"],
              ["funded", "Funded"],
              ["closed", "Closed"],
            ] as [Tab, string][]
          ).map(([value, label]) => ({ value, label: `${label} ${count(value)}` }))}
        />
      </div>

      {error ? (
        <ErrorState error={error} retry={reload} />
      ) : loading && !data ? (
        <SkeletonCard />
      ) : rows.length === 0 ? (
        <Empty title="Nothing here yet" body="Applications in this state will show up here.">
          <Link to="/marketplace" className="btn primary">
            Browse offers
          </Link>
        </Empty>
      ) : (
        <div className="stack">
          {rows.map((a) => (
            <div key={a.id} className="card">
              <div className="row center" style={{ gap: 12, marginBottom: 14, flexWrap: "nowrap" }}>
                <span className="avatar">{initials(a.offer.funder.handle ?? a.offer.name)}</span>
                <span style={{ flex: 1, minWidth: 0 }}>
                  <strong>
                    {a.offer.name} · {funderName(a.offer)}
                  </strong>
                  <br />
                  <span className="muted small">{offerTerms(a.offer)}</span>
                </span>
                <Chip tone={STATUS[a.status].tone}>{STATUS[a.status].label}</Chip>
              </div>
              <ol className="row" style={{ listStyle: "none", padding: 0, gap: 0, marginBottom: 14 }}>
                {a.history.map((h, i) => (
                  <li key={i} className="row center tight small" style={{ marginRight: 16 }}>
                    <span className="dot" style={{ background: h.status === "declined" ? "#E11D48" : h.status === "withdrawn" ? "#C9C1B2" : "#047857" }} />
                    {STATUS[h.status].label}
                    <span className="muted xs">{shortDate(h.at)}</span>
                  </li>
                ))}
              </ol>
              <p className="muted small" style={{ marginBottom: 12 }}>
                {a.status === "applied"
                  ? "The funder is reviewing your record. You'll get an alert when they decide."
                  : a.status === "approved"
                    ? a.offer.entryAda > 0
                      ? `Approved. Pay the ${a.offer.entryAda} ADA entry fee and the funder can open your vault.`
                      : "Approved. The funder can now open your vault; you'll get an alert when it's live."
                    : a.status === "entry_paid"
                      ? "Entry fee received. Waiting for the funder to open your vault."
                      : a.status === "funded"
                        ? "Your vault is live. Trade within its rules to reach the target."
                        : a.status === "declined"
                          ? "Not this time. Your record stays yours."
                          : "You withdrew this application."}
              </p>
              <div className="row tight">
                {a.status === "approved" && a.offer.entryAda > 0 && (
                  <button type="button" className="btn primary" disabled={!walletApi} onClick={() => payEntry(a)}>
                    Pay {a.offer.entryAda} ADA entry fee
                  </button>
                )}
                {a.status === "funded" && a.vaultName && (
                  <Link to={`/vaults/${a.vaultName}`} className="btn primary">
                    Open vault {vaultId(a.vaultName)} →
                  </Link>
                )}
                {(a.status === "applied" || a.status === "approved") && (
                  <button type="button" className="btn ghost" onClick={() => void withdraw(a)}>
                    Withdraw application
                  </button>
                )}
                {(a.status === "declined" || a.status === "withdrawn") && (
                  <Link to="/marketplace" className="btn secondary">
                    Find similar offers
                  </Link>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </main>
  );
}
