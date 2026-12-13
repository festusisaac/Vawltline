import { type BuiltTx, TxBuildError } from "@meshsdk/core";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useRef, useState } from "react";

import { chain, waitForTx, withTimeout } from "../lib/chain";
import { ada, explorerTx, shortHash } from "../lib/format";
import { useToast } from "./toast";

// One modal for every transaction in the app (create, trade, payout,
// liquidate, settle, claim, entry fee). The transaction is built first, which
// runs the validators locally: a rule-breaking transaction is shown as
// rejected with the validator's error before anything is signed. Then the
// wallet signs, the transaction is submitted, and we wait for the block.

export type TxRequest = {
  /** "Confirm trade" */
  title: string;
  /** Rows shown on the review step. */
  rows?: { label: string; value: ReactNode }[];
  /** A line under the rows, e.g. "Within the vault rules." */
  note?: ReactNode;
  build: () => Promise<BuiltTx>;
  /** "Trade confirmed" */
  successTitle: string;
  successDetail?: ReactNode;
  /** Plain-words explanation when the validators reject it. */
  explainRejection?: ReactNode;
  confirmLabel?: string;
  onConfirmed?: (txHash: string) => void | Promise<void>;
};

type Phase =
  | { step: "building" }
  | { step: "review"; tx: BuiltTx }
  | { step: "signing"; tx: BuiltTx }
  | { step: "confirming"; txHash: string }
  | { step: "confirmed"; txHash: string }
  | { step: "rejected"; error: string; part?: string }
  | { step: "declined" }
  | { step: "error"; message: string; title?: string; hint?: string };

type Run = (req: TxRequest) => void;
const Ctx = createContext<Run>(() => {});

function isDecline(err: unknown): boolean {
  const e = err as { code?: number; info?: string; message?: string; cause?: unknown };
  const text = `${e?.info ?? ""} ${e?.message ?? ""}`.toLowerCase();
  return e?.code === 2 || e?.code === -3 || /declin|reject|cancel|denied|refused by user|user abort/.test(text) || (e?.cause ? isDecline(e.cause) : false);
}

export function TxProvider({ children }: { children: ReactNode }) {
  const [req, setReq] = useState<TxRequest | null>(null);
  const [phase, setPhase] = useState<Phase>({ step: "building" });
  const toast = useToast();
  const alive = useRef(0);

  const build = useCallback(async (r: TxRequest, run: number) => {
    setPhase({ step: "building" });
    try {
      const tx = await withTimeout(
        r.build(),
        120_000,
        "Building the transaction took over two minutes. Check your connection and that your wallet is unlocked, then try again.",
      );
      if (alive.current === run) setPhase({ step: "review", tx });
    } catch (err) {
      if (alive.current !== run) return;
      if (err instanceof TxBuildError && err.code === "EVALUATION_FAILED") {
        const failures = (err.details as { failures?: { message: string; part: string; label?: string }[] }).failures ?? [];
        const f = failures[0];
        setPhase({ step: "rejected", error: f ? f.message : err.message, part: f ? f.label ?? f.part : undefined });
      } else if (isDecline(err)) {
        setPhase({ step: "declined" });
      } else {
        const message = err instanceof Error ? err.message : String(err);
        const short = /^(\d+) lovelace are missing/.exec(message);
        setPhase(
          short
            ? {
                step: "error",
                message,
                title: "Not enough ADA in your wallet",
                hint: `You need about ${ada(BigInt(short[1]))} ADA more to cover the amount, the network fee and the change your wallet must keep. Lower the amount or add test ADA from the faucet.`,
              }
            : { step: "error", message },
        );
      }
    }
  }, []);

  const run = useCallback<Run>(
    (r) => {
      alive.current += 1;
      setReq(r);
      void build(r, alive.current);
    },
    [build],
  );

  const close = () => {
    alive.current += 1;
    setReq(null);
  };

  const confirm = async (tx: BuiltTx) => {
    const r = req!;
    const myRun = alive.current;
    setPhase({ step: "signing", tx });
    try {
      await tx.sign();
    } catch (err) {
      if (alive.current === myRun) setPhase(isDecline(err) ? { step: "declined" } : { step: "error", message: err instanceof Error ? err.message : String(err) });
      return;
    }
    try {
      await tx.submit();
    } catch (err) {
      if (alive.current === myRun) setPhase({ step: "error", message: err instanceof Error ? err.message : String(err) });
      return;
    }
    setPhase({ step: "confirming", txHash: tx.txHash });
    try {
      const { client } = await chain();
      await waitForTx(client, tx.txHash);
      await r.onConfirmed?.(tx.txHash);
      if (alive.current === myRun) setPhase({ step: "confirmed", txHash: tx.txHash });
      else toast(r.successTitle);
    } catch (err) {
      if (alive.current === myRun) setPhase({ step: "error", message: err instanceof Error ? err.message : String(err) });
    }
  };

  // Escape closes the modal unless the wallet is mid-signature.
  useEffect(() => {
    if (!req) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && phase.step !== "signing") close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return (
    <Ctx.Provider value={run}>
      {children}
      {req && (
        <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && phase.step !== "signing" && close()}>
          <div className="modal" role="dialog" aria-modal="true" aria-labelledby="tx-title">
            <TxBody req={req} phase={phase} close={close} confirm={confirm} retry={() => run(req)} />
          </div>
        </div>
      )}
    </Ctx.Provider>
  );
}

function TxBody({ req, phase, close, confirm, retry }: { req: TxRequest; phase: Phase; close: () => void; confirm: (tx: BuiltTx) => void; retry: () => void }) {
  switch (phase.step) {
    case "building":
      return (
        <div style={{ textAlign: "center" }}>
          <div className="spinner" style={{ margin: "8px auto 16px" }} />
          <h2 id="tx-title">{req.title}</h2>
          <p className="muted" style={{ marginTop: 8 }}>Building the transaction and checking it against the vault's rules…</p>
        </div>
      );
    case "review":
      return (
        <div>
          <h2 id="tx-title" style={{ marginBottom: 16 }}>{req.title}</h2>
          <div className="panel" style={{ marginBottom: 12 }}>
            {(req.rows ?? []).map((r) => (
              <div key={r.label} className="kv" style={{ padding: "8px 0" }}>
                <span>{r.label}</span>
                <span className="mono">{r.value}</span>
              </div>
            ))}
            <div className="kv" style={{ padding: "8px 0" }}>
              <span>Network fee</span>
              <span className="mono">~{ada(phase.tx.fee as bigint)} ADA</span>
            </div>
          </div>
          <p className="small green" style={{ marginBottom: 20 }}>{req.note ?? "Checked against the validators: this transaction is allowed."}</p>
          <div className="row tight">
            <button type="button" className="btn secondary grow" onClick={close}>Cancel</button>
            <button type="button" className="btn primary grow" onClick={() => confirm(phase.tx)} autoFocus>{req.confirmLabel ?? "Confirm"}</button>
          </div>
        </div>
      );
    case "signing":
      return (
        <div style={{ textAlign: "center" }}>
          <div className="spinner" style={{ margin: "8px auto 16px" }} />
          <h2 id="tx-title">Approve in your wallet</h2>
          <p className="muted" style={{ marginTop: 8 }}>Your wallet opened a window. Check the amounts and sign. Nothing is sent until you do.</p>
        </div>
      );
    case "confirming":
      return (
        <div style={{ textAlign: "center" }}>
          <div className="spinner" style={{ margin: "8px auto 16px" }} />
          <h2 id="tx-title">Submitted</h2>
          <p className="muted" style={{ margin: "8px 0" }}>Waiting for the next block. Usually under a minute.</p>
          <a className="mono small" href={explorerTx(phase.txHash)} target="_blank" rel="noreferrer">tx {shortHash(phase.txHash)} ↗</a>
          <p className="muted small" style={{ marginTop: 16 }}>You can close this. We'll let you know when it lands.</p>
          <button type="button" className="btn secondary block" style={{ marginTop: 16 }} onClick={close}>Close</button>
        </div>
      );
    case "confirmed":
      return (
        <div style={{ textAlign: "center" }}>
          <div className="status-icon green" aria-hidden="true">✓</div>
          <h2 id="tx-title">{req.successTitle}</h2>
          {req.successDetail && <p className="mono small muted" style={{ marginTop: 8 }}>{req.successDetail}</p>}
          <a href={explorerTx(phase.txHash)} target="_blank" rel="noreferrer" style={{ display: "inline-block", marginTop: 12 }}>View on explorer ↗</a>
          <button type="button" className="btn primary block" style={{ marginTop: 20 }} onClick={close} autoFocus>Done</button>
        </div>
      );
    case "rejected":
      return (
        <div>
          <div className="status-icon red" aria-hidden="true">✕</div>
          <h2 id="tx-title" style={{ textAlign: "center" }}>The vault said no</h2>
          <p className="muted" style={{ margin: "12px 0", textAlign: "center" }}>{req.explainRejection ?? "This transaction breaks one of the vault's rules, so the validators rejected it."}</p>
          <p className="label" style={{ marginBottom: 6 }}>Validator error{phase.part ? ` (${phase.part})` : ""}</p>
          <div className="code-box">{phase.error}</div>
          <p className="muted small" style={{ margin: "12px 0 20px" }}>Nothing was sent and no fee was charged.</p>
          <button type="button" className="btn secondary block" onClick={close} autoFocus>Adjust</button>
        </div>
      );
    case "declined":
      return (
        <div style={{ textAlign: "center" }}>
          <div className="status-icon gray" aria-hidden="true">–</div>
          <h2 id="tx-title">You declined in your wallet</h2>
          <p className="muted" style={{ margin: "8px 0 20px" }}>No transaction was sent. You can try again whenever you're ready.</p>
          <div className="row tight">
            <button type="button" className="btn secondary grow" onClick={close}>Close</button>
            <button type="button" className="btn primary grow" onClick={retry}>Try again</button>
          </div>
        </div>
      );
    case "error":
      return (
        <div style={{ textAlign: "center" }}>
          <div className="status-icon red" aria-hidden="true">!</div>
          <h2 id="tx-title">{phase.title ?? "Something went wrong"}</h2>
          <p className="muted" style={{ margin: "8px 0" }}>
            {phase.hint ?? "Nothing was signed or sent, so your funds are safe. The details are below."}
          </p>
          <div className="code-box" style={{ textAlign: "left", margin: "12px 0 20px" }}>{phase.message}</div>
          <div className="row tight">
            <button type="button" className="btn secondary grow" onClick={close}>Close</button>
            <button type="button" className="btn primary grow" onClick={retry}>Try again</button>
          </div>
        </div>
      );
  }
}

export const useTx = () => useContext(Ctx);
