import { createContext, type ReactNode, useCallback, useContext, useState } from "react";
import { Link } from "react-router-dom";

type Toast = { id: number; text: string; tone: "ok" | "warn"; link?: { to: string; label: string } };
type Push = (text: string, opts?: { tone?: "ok" | "warn"; link?: { to: string; label: string } }) => void;

const Ctx = createContext<Push>(() => {});

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const push = useCallback<Push>((text, opts = {}) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t.slice(-2), { id, text, tone: opts.tone ?? "ok", link: opts.link }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 5000);
  }, []);
  return (
    <Ctx.Provider value={push}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className="toast">
            <span aria-hidden="true" style={{ color: t.tone === "ok" ? "#86efac" : "#fcd34d" }}>
              {t.tone === "ok" ? "✓" : "!"}
            </span>
            <span style={{ flex: 1 }}>{t.text}</span>
            {t.link && <Link to={t.link.to}>{t.link.label}</Link>}
          </div>
        ))}
      </div>
    </Ctx.Provider>
  );
}

export const useToast = () => useContext(Ctx);
