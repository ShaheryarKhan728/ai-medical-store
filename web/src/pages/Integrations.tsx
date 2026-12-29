import { useEffect, useState } from "react";
import {
  api, templateCsvUrl, TEMPLATE_XLSX_URL, type ImportKind, type IntegrationSource, type PosMode, type PosSystem, type SheetImport,
  type SheetPreview, type UnmatchedItem, type UploadResult,
} from "../api";
import { formatDate, formatRs } from "../format";
import { Empty, ErrorLine, Load, MedicinePicker, useAction, useApi, type Loadable } from "../ui";

const KIND_LABEL: Record<ImportKind, string> = { sales: "Sales (bikri)", customers: "Customers", stock: "Stock" };

/** POS link: keep your current POS, upload its data (our Excel template or CSV) to get refills + expiry radar. */
export default function Integrations() {
  const sources = useApi(() => api.integrationSources(), []);
  const [sourceId, setSourceId] = useState<number | null>(null);
  const [runsTick, setRunsTick] = useState(0);
  useEffect(() => {
    if (sourceId === null && sources.data?.length) setSourceId(sources.data[0]!.id);
  }, [sources.data, sourceId]);
  const onImported = () => setRunsTick((t) => t + 1);
  return (
    <section>
      <header className="page-head">
        <h1>POS link</h1>
        <a className="btn" href={TEMPLATE_XLSX_URL} download>Template download karein</a>
      </header>
      <p className="muted">
        Apna purana POS chalate rahein. Hamara Excel template bhar kar (ya CSV) upload karein: refill reminders, expiry radar aur
        reports chalte rahein ge. Wohi file dobara upload karne se kuch double nahin hota.
      </p>
      <div className="grid-2">
        <ModeCard />
        <SourcesCard state={sources} sourceId={sourceId} onSelect={setSourceId} />
      </div>
      {sourceId !== null ? (
        <>
          <UploadCard sourceId={sourceId} onImported={onImported} />
          <RunsCard sourceId={sourceId} tick={runsTick} />
        </>
      ) : (
        <Empty title="Pehle aik source banayein">Source = aap ka POS computer. Upload aur API key usi se judte hain.</Empty>
      )}
      <UnmatchedCard tick={runsTick} />
    </section>
  );
}

function ModeCard() {
  const state = useApi(() => api.posMode(), []);
  const action = useAction();
  const set = async (m: PosMode) => {
    const r = await action.run(() => api.setPosMode(m));
    if (r) state.setData(() => r);
  };
  return (
    <div className="card">
      <h2>Store mode</h2>
      <Load state={state} emptyTitle="Mode abhi available nahin">
        {(s) => (
          <>
            <div className="seg" role="group" aria-label="Store mode">
              <button className={s.posMode === "builtin" ? "on" : ""} aria-pressed={s.posMode === "builtin"} disabled={action.busy} onClick={() => set("builtin")}>
                Hamara POS
              </button>
              <button className={s.posMode === "external" ? "on" : ""} aria-pressed={s.posMode === "external"} disabled={action.busy} onClick={() => set("external")}>
                Bahar ka POS
              </button>
            </div>
            <p className="muted small">
              {s.posMode === "builtin"
                ? "Bikri hamare Counter se hoti hai. Doosre POS ki sales import nahin hoti (warna double ginti hogi)."
                : "Bikri aap ke purane POS mein hoti hai. Uski sales import hoti hain, stock nahin ghatta; stock aap ki stock list se aata hai."}
            </p>
          </>
        )}
      </Load>
      <ErrorLine error={action.error} />
    </div>
  );
}

function SourcesCard({ state, sourceId, onSelect }: {
  state: Loadable<IntegrationSource[]>; sourceId: number | null; onSelect: (id: number) => void;
}) {
  const profiles = useApi(() => api.posProfiles(), []);
  const [name, setName] = useState("");
  const [pos, setPos] = useState<PosSystem>("generic");
  const [newKey, setNewKey] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const action = useAction();
  const create = async () => {
    const r = await action.run(() => api.createIntegrationSource(name.trim(), pos));
    if (r) {
      setNewKey(r.apiKey ?? null);
      setCopied(false);
      setName("");
      state.setData((d) => [...(d ?? []), { ...r, apiKey: undefined }]);
      onSelect(r.id);
    }
  };
  const copy = async () => {
    if (!newKey) return;
    try {
      await navigator.clipboard.writeText(newKey);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  const selected = state.data?.find((s) => s.id === sourceId);
  return (
    <div className="card">
      <h2>Sources</h2>
      <Load state={state} emptyTitle="Sources abhi available nahin">
        {(list) =>
          list.length ? (
            <label className="small">
              Source
              <select value={sourceId ?? ""} onChange={(e) => onSelect(Number(e.target.value))} aria-label="Source">
                {list.map((s) => (
                  <option key={s.id} value={s.id}>{s.name} · {s.preset.label}</option>
                ))}
              </select>
            </label>
          ) : (
            <p className="muted small">Abhi koi source nahin.</p>
          )
        }
      </Load>
      {selected && (
        <p className="muted small">
          {selected.preset.note} {selected.lastSyncAt ? `Aakhri sync: ${formatDate(selected.lastSyncAt.slice(0, 10))}.` : ""}
        </p>
      )}
      <div className="form-row">
        <input value={name} placeholder="Naya source, e.g. Counter PC" onChange={(e) => setName(e.target.value)} aria-label="Source name" />
        <select value={pos} onChange={(e) => setPos(e.target.value as PosSystem)} aria-label="POS system">
          {(profiles.data ?? [{ posSystem: "generic" as PosSystem, label: "AI Medical Store template (recommended)" }]).map((p) => (
            <option key={p.posSystem} value={p.posSystem}>{p.label}</option>
          ))}
        </select>
        <button className="btn primary" onClick={create} disabled={action.busy || !name.trim()}>Source banayein</button>
      </div>
      {newKey && (
        <div className="rx-box" role="status">
          <div>
            <b>API key (sirf aik dafa dikhai degi):</b> <code data-testid="api-key">{newKey}</code>
            <div className="muted small">Sirf sync script / POS vendor ke liye (header x-api-key). Mehfooz jagah rakhein.</div>
          </div>
          <button className="btn small" onClick={copy}>{copied ? "Copy ho gayi ✓" : "Copy"}</button>
        </div>
      )}
      <ErrorLine error={action.error} />
    </div>
  );
}

function UploadCard({ sourceId, onImported }: { sourceId: number; onImported: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [kind, setKind] = useState<ImportKind | "">("");
  const [full, setFull] = useState(false);
  const [preview, setPreview] = useState<UploadResult | null>(null);
  const [result, setResult] = useState<UploadResult | null>(null);
  const action = useAction();
  const opts = () => ({ kind: kind || undefined, full });
  const doPreview = async () => {
    if (!file) return;
    setResult(null);
    const r = await action.run(() => api.uploadPosFile(sourceId, file, { ...opts(), preview: true }));
    setPreview(r ?? null);
  };
  const doImport = async () => {
    if (!file) return;
    const r = await action.run(() => api.uploadPosFile(sourceId, file, opts()));
    if (r) {
      setResult(r);
      setPreview(null);
      onImported();
    }
  };
  return (
    <div className="card">
      <h2>File upload karein</h2>
      <p className="muted small">
        Excel (.xlsx) ya CSV, 10 MB tak. Template ki Sales / Customers / Stock sheets khud pehchani jaati hain.{" "}
        CSV templates: <a href={templateCsvUrl("sales")}>sales</a> · <a href={templateCsvUrl("customers")}>customers</a> ·{" "}
        <a href={templateCsvUrl("stock")}>stock</a>
      </p>
      <div className="form-row">
        <input
          type="file"
          accept=".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv"
          aria-label="Excel or CSV file"
          onChange={(e) => {
            setFile(e.target.files?.[0] ?? null);
            setPreview(null);
            setResult(null);
          }}
        />
        <select value={kind} onChange={(e) => setKind(e.target.value as ImportKind | "")} aria-label="Kind">
          <option value="">Khud pehchanein (auto)</option>
          <option value="sales">Sales</option>
          <option value="customers">Customers</option>
          <option value="stock">Stock</option>
        </select>
      </div>
      <label className="check">
        <input type="checkbox" checked={full} onChange={(e) => setFull(e.target.checked)} />
        Poori stock list hai (jo batch list mein nahin, us ka stock 0)
      </label>
      <div className="actions">
        <button className="btn" onClick={doPreview} disabled={!file || action.busy}>Preview dekhein</button>
        <button className="btn primary" onClick={doImport} disabled={!file || !preview || action.busy}>Import karein</button>
      </div>
      <ErrorLine error={action.error} />
      {preview && preview.sheets.map((s) => (
        <div key={s.sheet + s.kind} className="pad-s">
          <h3>{s.sheet} → {KIND_LABEL[s.kind]}</h3>
          {s.ok && s.preview ? <PreviewView p={s.preview} /> : <div className="error-line">{s.error}</div>}
        </div>
      ))}
      {result && (
        <div className="pad-s" role="status">
          {result.sheets.map((s) => (
            <div key={s.sheet + s.kind}>
              <h3>{s.sheet} → {KIND_LABEL[s.kind]}</h3>
              {s.ok && s.result ? <ResultView r={s.result} /> : <div className="error-line">{s.error}</div>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

const snake = (k: string) => k.replace(/[A-Z]/g, (c) => "_" + c.toLowerCase());

function recordSummary(r: Record<string, unknown> | undefined): string {
  if (!r) return "";
  const parts: string[] = [];
  for (const k of ["invoiceNo", "date", "itemName", "brandName", "name", "phone", "batchNo", "expiry"]) if (r[k]) parts.push(String(r[k]));
  if (r.qtyUnits != null) parts.push(`${r.qtyUnits} units`);
  else if (r.qty != null) parts.push(`${r.qty} ${r.unit ?? ""}`.trim());
  if (typeof r.lineTotal === "number") parts.push(formatRs(r.lineTotal));
  if (r.paymentMethod) parts.push(String(r.paymentMethod));
  return parts.join(" · ");
}

function PreviewView({ p }: { p: SheetPreview }) {
  return (
    <>
      {!p.preset.verified && <p className="muted small">⚠ {p.preset.note}</p>}
      {p.missingRequired.length > 0 && (
        <div className="error-line">Yeh columns nahin mile: {p.missingRequired.join("; ")}. Template istemal karein ya headers theek karein.</div>
      )}
      {p.kind === "sales" && p.posMode === "builtin" && (
        <div className="error-line">Store "Hamara POS" mode mein hai: sales import nahin hon gi. Upar mode "Bahar ka POS" karein.</div>
      )}
      <div className="table-wrap">
        <table>
          <caption className="muted small">Columns ({p.totalRows} rows)</caption>
          <thead><tr><th>Hamara field</th><th>Aap ka column</th></tr></thead>
          <tbody>
            {Object.entries(p.mapping).map(([f, h]) => (
              <tr key={f}><td><code>{snake(f)}</code></td><td>{h ?? <span className="muted">—</span>}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
      {p.unmappedHeaders.length > 0 && <p className="muted small">Ignore hon ge: {p.unmappedHeaders.join(", ")}</p>}
      <ul className="mini-list">
        {p.rows.map((r) => (
          <li key={r.row}>
            <span className="muted small">Row {r.row}: </span>
            {r.ok ? recordSummary(r.record) : <span className="red">{r.error}</span>}
            {r.match !== undefined && (r.match ? <span className="tag"> {r.match.brandName}</span> : <span className="muted small"> (dawai nahin mili)</span>)}
          </li>
        ))}
      </ul>
    </>
  );
}

function ResultView({ r }: { r: SheetImport }) {
  const d = r.details ?? {};
  return (
    <>
      <p className="ok-line">
        ✓ {r.created} naye · {r.updated} update · {r.skipped} pehle se the ({r.rows} rows)
      </p>
      {typeof d.unmatchedLines === "number" && d.unmatchedLines > 0 && (
        <p className="muted small">{d.unmatchedLines} lines ki dawai nahin mili: neeche "Unmatched items" mein jorein.</p>
      )}
      {typeof d.refillPlansUpdated === "number" && d.refillPlansUpdated > 0 && <p className="muted small">{d.refillPlansUpdated} refill plans update hue.</p>}
      <ErrorList errors={r.errors} />
    </>
  );
}

function ErrorList({ errors }: { errors: { row: number; error: string }[] }) {
  if (!errors.length) return null;
  return (
    <ul className="error-list">
      {errors.slice(0, 20).map((e, i) => (
        <li key={i}>Row {e.row}: {e.error}</li>
      ))}
      {errors.length > 20 && <li>…aur {errors.length - 20}</li>}
    </ul>
  );
}

function RunsCard({ sourceId, tick }: { sourceId: number; tick: number }) {
  const runs = useApi(() => api.importRuns(sourceId), [sourceId, tick]);
  return (
    <div className="card">
      <h2>Import history</h2>
      <Load state={runs} emptyTitle="History abhi available nahin">
        {(list) =>
          list.length ? (
            <ul className="rows">
              {list.map((r) => (
                <li key={r.id} className="row">
                  <div className="row-main">
                    <div className="row-title">
                      {KIND_LABEL[r.kind]} <span className="muted small">· {r.via} · {formatDate(r.createdAt.slice(0, 10))}</span>
                    </div>
                    <div className="row-sub">
                      {r.created} naye · {r.updated} update · {r.skipped} pehle se · {r.rows} rows
                      {r.errors.length > 0 && <span className="red">{r.errors.length} errors</span>}
                    </div>
                    {r.errors.length > 0 && (
                      <details>
                        <summary className="small">Errors dekhein</summary>
                        <ErrorList errors={r.errors} />
                      </details>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted small">Abhi koi import nahin hua.</p>
          )
        }
      </Load>
    </div>
  );
}

function UnmatchedCard({ tick }: { tick: number }) {
  const items = useApi(() => api.unmatchedItems(), [tick]);
  const action = useAction();
  const resolve = async (u: UnmatchedItem, medicineId: number) => {
    const r = await action.run(() => api.resolveUnmatched(u.id, medicineId));
    if (r) items.setData((d) => d?.filter((x) => x.id !== u.id));
  };
  return (
    <div className="card">
      <h2>Unmatched items</h2>
      <p className="muted small">POS ki yeh dawaiyan hamari list se match nahin huin. Sahi dawai chunein: agli dafa khud match ho jaye gi (file dobara upload karein to chhooti lines bhi aa jayen gi).</p>
      <Load state={items} emptyTitle="Unmatched list abhi available nahin">
        {(list) =>
          list.length ? (
            <ul className="lines">
              {list.map((u) => (
                <li key={u.id} className="line">
                  <div className="line-head">
                    <span>
                      <b>{u.rawName}</b>
                      {u.externalCode && <span className="muted small"> · code {u.externalCode}</span>}
                    </span>
                    <span className="muted small">{u.seenCount}× · {u.sourceName}</span>
                  </div>
                  {u.suggestions.length > 0 && (
                    <div className="subs">
                      {u.suggestions.map((s) => (
                        <button key={s.medicineId} className="chip" disabled={action.busy} onClick={() => resolve(u, s.medicineId)}>
                          {s.brandName} <span className="muted small">{s.salt}</span>
                        </button>
                      ))}
                    </div>
                  )}
                  <MedicinePicker placeholder="Dawai dhoondein aur chunein" onPick={(m) => resolve(u, m.id)} />
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted small">Sab items match ho gaye ✓</p>
          )
        }
      </Load>
      <ErrorLine error={action.error} />
    </div>
  );
}
