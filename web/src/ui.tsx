import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ApiError, api, isRx, loadPharmacists, type Medicine, type Staff } from "./api";
import { formatRs } from "./format";

export interface Loadable<T> {
  data: T | undefined;
  error: unknown;
  loading: boolean;
  reload: () => void;
  setData: (fn: (d: T | undefined) => T | undefined) => void;
}

/** Run an API call on mount / when deps change. Errors are kept, never thrown. */
export function useApi<T>(fn: () => Promise<T>, deps: unknown[] = []): Loadable<T> {
  const [data, setDataState] = useState<T | undefined>(undefined);
  const [error, setError] = useState<unknown>(undefined);
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);
  const fnRef = useRef(fn);
  fnRef.current = fn;
  useEffect(() => {
    let alive = true;
    setLoading(true);
    fnRef.current().then(
      (d) => {
        if (!alive) return;
        setDataState(d);
        setError(undefined);
        setLoading(false);
      },
      (e) => {
        if (!alive) return;
        setError(e);
        setLoading(false);
      },
    );
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick, ...deps]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  const setData = useCallback((f: (d: T | undefined) => T | undefined) => setDataState((d) => f(d)), []);
  return { data, error, loading, reload, setData };
}

/** Run a mutation, tracking busy state and a message. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
    setBusy(true);
    setError(null);
    try {
      return await fn();
    } catch (e) {
      setError(errorText(e));
      return undefined;
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, error, setError, run };
}

export function errorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.unavailable) return "Yeh feature abhi server par tayyar nahin (" + (e.status || "offline") + "). Thori dair baad try karein.";
    return e.message;
  }
  return e instanceof Error ? e.message : String(e);
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty" role="status">
      <div className="empty-title">{title}</div>
      {children && <div className="muted">{children}</div>}
    </div>
  );
}

/** Loading / friendly error wrapper for a Loadable. */
export function Load<T>({ state, children, emptyTitle }: { state: Loadable<T>; children: (d: T) => ReactNode; emptyTitle?: string }) {
  if (state.loading && state.data === undefined) return <div className="muted pad">Load ho raha hai…</div>;
  if (state.error && state.data === undefined) {
    const unavailable = state.error instanceof ApiError && state.error.unavailable;
    return (
      <Empty title={unavailable ? emptyTitle ?? "Abhi koi data nahin" : "Kuch masla ho gaya"}>
        {unavailable ? "Server par yeh hissa abhi chalu nahin hua. Jaise hi tayyar hoga, yahan data aa jaye ga." : errorText(state.error)}
        <div>
          <button className="btn small" onClick={state.reload}>Dobara try karein</button>
        </div>
      </Empty>
    );
  }
  if (state.data === undefined) return null;
  return <>{children(state.data)}</>;
}

export function ErrorLine({ error }: { error: string | null }) {
  return error ? <div className="error-line" role="alert">{error}</div> : null;
}

export function Stat({ label, value, hint, tone }: { label: string; value: ReactNode; hint?: ReactNode; tone?: "good" | "warn" | "bad" }) {
  return (
    <div className={`stat ${tone ?? ""}`}>
      <div className="stat-label">{label}</div>
      <div className="stat-value">{value}</div>
      {hint && <div className="stat-hint">{hint}</div>}
    </div>
  );
}

export function RxBadge() {
  return <span className="badge rx" title="Prescription only: pharmacist must approve">Rx</span>;
}

/** Search medicines by brand or salt and pick one. */
export function MedicinePicker({ onPick, placeholder, autoFocus }: { onPick: (m: Medicine) => void; placeholder?: string; autoFocus?: boolean }) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<Medicine[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!q.trim()) {
      setResults([]);
      return;
    }
    let alive = true;
    const t = setTimeout(() => {
      api.medicines(q.trim()).then(
        (r) => {
          if (!alive) return;
          setResults(r.slice(0, 12));
          setErr(null);
          setOpen(true);
        },
        (e) => alive && setErr(errorText(e)),
      );
    }, 200);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [q]);
  return (
    <div className="picker">
      <input
        type="search"
        value={q}
        autoFocus={autoFocus}
        placeholder={placeholder ?? "Dawai ka naam ya salt (e.g. Panadol, amlodipine)"}
        onChange={(e) => setQ(e.target.value)}
        onFocus={() => setOpen(true)}
        aria-label="Search medicine"
      />
      {err && <div className="error-line">{err}</div>}
      {open && results.length > 0 && (
        <ul className="picker-list" role="listbox">
          {results.map((m) => (
            <li key={m.id}>
              <button
                type="button"
                onClick={() => {
                  onPick(m);
                  setQ("");
                  setResults([]);
                  setOpen(false);
                }}
              >
                <span>
                  <b>{m.brandName}</b> {isRx(m) && <RxBadge />}
                  <span className="muted small"> · {m.salt}</span>
                </span>
                <span className="muted small">
                  {formatRs(m.retailPricePerUnit)}/goli · stock {m.stockUnits ?? "?"}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {open && q.trim() && results.length === 0 && !err && <div className="muted small pad-s">Koi dawai nahin mili</div>}
    </div>
  );
}

/** Pharmacist chooser; loads GET /staff with a fallback to the seeded pharmacist. */
export function PharmacistSelect({ value, onChange }: { value: number | ""; onChange: (id: number | "") => void }) {
  const [list, setList] = useState<Staff[]>([]);
  useEffect(() => {
    loadPharmacists().then(setList);
  }, []);
  return (
    <select value={value} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : "")} aria-label="Pharmacist">
      <option value="">Pharmacist chunein…</option>
      {list.map((s) => (
        <option key={s.id} value={s.id}>
          {s.name}
        </option>
      ))}
    </select>
  );
}

export function WaButton({ href, children = "WhatsApp", onClick }: { href: string; children?: ReactNode; onClick?: () => void }) {
  return (
    <a className="btn wa" href={href} target="_blank" rel="noreferrer" onClick={onClick}>
      {children}
    </a>
  );
}
