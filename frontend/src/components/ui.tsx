import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";

import { ada } from "../lib/format";

export function Logo({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true">
      <rect x="3" y="3" width="42" height="42" rx="10" fill="none" stroke="#047857" strokeWidth="3" />
      <polyline points="11,16 19,27 26,20 37,32" fill="none" stroke="#14181E" strokeWidth="3.2" strokeLinejoin="round" strokeLinecap="round" />
      <line x1="10" y1="37" x2="38" y2="37" stroke="#047857" strokeWidth="3.2" strokeLinecap="round" />
    </svg>
  );
}

export function Brand() {
  return (
    <Link to="/" aria-label="Vawltline home" className="brand">
      <Logo />
      <span className="brand-word">
        vawlt<span>line</span>
      </span>
    </Link>
  );
}

export type Tone = "green" | "amber" | "red" | "gray" | "outline";

export function Chip({ tone = "gray", children }: { tone?: Tone; children: ReactNode }) {
  return <span className={`chip ${tone}`}>{children}</span>;
}

export const LockIcon = ({ color = "#047857", size = 16 }: { color?: string; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2" aria-hidden="true">
    <rect x="5" y="11" width="14" height="10" rx="2" />
    <path d="M8 11V7a4 4 0 0 1 8 0v4" />
  </svg>
);

export const ShieldIcon = ({ color = "#047857", size = 22 }: { color?: string; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6z" />
  </svg>
);

/**
 * The equity bar: fill from the floor to the target, with lines at the floor,
 * restricted level, warning level, starting capital and target.
 */
export function EquityBar({
  equity,
  floor,
  restricted,
  warning,
  start,
  target,
  thin = false,
  labels = true,
}: {
  equity: number;
  floor: number;
  restricted?: number;
  warning?: number;
  start: number;
  target: number;
  thin?: boolean;
  labels?: boolean;
}) {
  const span = Math.max(1, target - floor);
  const pos = (v: number) => Math.max(0, Math.min(100, ((v - floor) / span) * 100));
  const fill = pos(equity);
  const color = warning !== undefined && equity < warning ? "#D97706" : equity < floor ? "#BE123C" : "#047857";
  const fmt = (l: number) => ada(l, 0);
  const marks: { at: number; style: React.CSSProperties; label: string; color: string; key: string }[] = [
    { key: "floor", at: 0, style: { background: "#E11D48", width: 2 }, label: `Floor\n${fmt(floor)}`, color: "#BE123C" },
  ];
  if (restricted !== undefined && restricted > floor)
    marks.push({ key: "restricted", at: pos(restricted), style: { borderLeft: "2px dashed #D97706" }, label: `Restricted\n${fmt(restricted)}`, color: "#A1500A" });
  if (warning !== undefined && warning > (restricted ?? floor))
    marks.push({ key: "warning", at: pos(warning), style: { borderLeft: "2px dotted #D97706" }, label: `Warning\n${fmt(warning)}`, color: "#A1500A" });
  marks.push({ key: "start", at: pos(start), style: { background: "#5B6470", width: 2 }, label: `Start\n${fmt(start)}`, color: "#5B6470" });

  // Labels that would collide are dropped (the lines stay).
  const shown: typeof marks = [];
  for (const m of marks) if (!shown.some((s) => Math.abs(s.at - m.at) < 11) && m.at < 86) shown.push(m);

  return (
    <div>
      <div className={`bar${thin ? " thin" : ""}`} role="img" aria-label={`Equity ${fmt(equity)} ADA; floor ${fmt(floor)}, target ${fmt(target)}`}>
        <div className="bar-fill" style={{ width: `${fill}%`, background: color }} />
        {marks.map((m) => (
          <div key={m.key} className="bar-mark" style={{ left: `${m.at}%`, ...m.style }} />
        ))}
        <div className="bar-mark" style={{ right: 0, background: "#047857", width: 2 }} />
      </div>
      {labels && (
        <div className="bar-labels">
          {shown.map((m) => (
            <span key={m.key} style={{ left: `${m.at}%`, color: m.color, paddingLeft: m.at === 0 ? 0 : 6, whiteSpace: "pre" }}>
              {m.label}
            </span>
          ))}
          <span style={{ right: 0, color: "#047857", textAlign: "right", whiteSpace: "pre" }}>{`Target\n${fmt(target)}`}</span>
        </div>
      )}
    </div>
  );
}

export function Empty({ title, body, children }: { title: string; body?: ReactNode; children?: ReactNode }) {
  return (
    <div className="card empty">
      <svg width="48" height="48" viewBox="0 0 48 48" aria-hidden="true">
        <rect x="6" y="10" width="36" height="28" rx="6" fill="none" stroke="#D8D1C2" strokeWidth="2.5" />
        <path d="M6 20h36" stroke="#D8D1C2" strokeWidth="2.5" />
      </svg>
      <h2>{title}</h2>
      {body && <p className="muted" style={{ maxWidth: 440 }}>{body}</p>}
      {children && <div className="row tight" style={{ justifyContent: "center", marginTop: 8 }}>{children}</div>}
    </div>
  );
}

export function Loading({ label = "Reading the chain…" }: { label?: string }) {
  return (
    <div className="empty" role="status" aria-live="polite">
      <div className="spinner" />
      <p className="muted">{label}</p>
    </div>
  );
}

export function SkeletonCard({ height = 160 }: { height?: number }) {
  return <div className="skeleton" style={{ height }} aria-hidden="true" />;
}

export function ErrorState({ error, retry }: { error: unknown; retry?: () => void }) {
  const msg = error instanceof Error ? error.message : String(error);
  return (
    <div className="card empty" role="alert">
      <div className="status-icon red" aria-hidden="true">!</div>
      <h2>We can't load this right now</h2>
      <p className="muted" style={{ maxWidth: 480 }}>{msg}</p>
      <p className="muted small">Vaults and funds are unaffected; they live on-chain.</p>
      {retry && (
        <button type="button" className="btn secondary" onClick={retry}>
          Retry
        </button>
      )}
    </div>
  );
}

export function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <span className="toggle">
      <input type="checkbox" role="switch" aria-label={label} checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span />
    </span>
  );
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
  label: string;
}) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={value === o.value} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Tabs<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: { value: T; label: ReactNode }[];
  onChange: (v: T) => void;
  label: string;
}) {
  return (
    <div className="tabs" role="tablist" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" role="tab" aria-selected={value === o.value} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Load data with loading / error / reload, and optional polling. */
export function useAsync<T>(fn: () => Promise<T>, deps: unknown[], pollMs?: number) {
  const [data, setData] = useState<T | undefined>(undefined);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      setData(await fnRef.current());
      setError(null);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void load();
    if (!pollMs) return;
    const t = setInterval(() => void load(true), pollMs);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return { data, error, loading, reload: () => load(true), setData };
}

export function CopyButton({ text, label = "Copy", onCopied }: { text: string; label?: string; onCopied?: () => void }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="btn secondary"
      onClick={() => {
        void navigator.clipboard.writeText(text).then(() => {
          setDone(true);
          onCopied?.();
          setTimeout(() => setDone(false), 1500);
        });
      }}
    >
      {done ? "Copied" : label}
    </button>
  );
}
