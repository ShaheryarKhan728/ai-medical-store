import { useState } from "react";
import { useSearchParams } from "react-router";
import { api, isRx, type ImportResult, type Medicine } from "../api";
import { firstOfMonthPK, formatDate, formatRs, rupeesToPaisa, stockLabel, todayPK } from "../format";
import { Empty, ErrorLine, Load, MedicinePicker, RxBadge, useAction, useApi, WaButton } from "../ui";

type Tab = "list" | "purchase" | "import" | "reorder";

export default function Stock() {
  const [params, setParams] = useSearchParams();
  const tab = (["list", "purchase", "import", "reorder"].includes(params.get("tab") ?? "") ? params.get("tab") : "list") as Tab;
  const setTab = (t: Tab) => setParams(t === "list" ? {} : { tab: t }, { replace: true });
  return (
    <section>
      <header className="page-head">
        <h1>Stock</h1>
      </header>
      <div className="tabs" role="tablist">
        {([
          ["list", "Dawaiyan"],
          ["purchase", "Purchase entry"],
          ["import", "CSV import"],
          ["reorder", "Reorder"],
        ] as [Tab, string][]).map(([id, label]) => (
          <button key={id} role="tab" aria-selected={tab === id} className={tab === id ? "on" : ""} onClick={() => setTab(id)}>
            {label}
          </button>
        ))}
      </div>
      {tab === "list" && <MedicineList />}
      {tab === "purchase" && <PurchaseForm />}
      {tab === "import" && <CsvImport />}
      {tab === "reorder" && <Reorder />}
    </section>
  );
}

function MedicineList() {
  const [q, setQ] = useState("");
  const [selected, setSelected] = useState<number | null>(null);
  const state = useApi(() => api.medicines(q.trim() || undefined), [q]);
  return (
    <div className="grid-2">
      <div className="card">
        <input type="search" placeholder="Brand ya salt se search" value={q} onChange={(e) => setQ(e.target.value)} />
        <Load state={state} emptyTitle="Inventory abhi available nahin">
          {(meds) =>
            meds.length === 0 ? (
              <Empty title="Koi dawai nahin mili" />
            ) : (
              <ul className="rows compact">
                {meds.map((m) => (
                  <li key={m.id} className={`row clickable ${selected === m.id ? "selected" : ""}`} onClick={() => setSelected(m.id)}>
                    <div className="row-main">
                      <div className="row-title">
                        {m.brandName} {isRx(m) && <RxBadge />}
                      </div>
                      <div className="row-sub muted">{m.salt}</div>
                    </div>
                    <div className="right small">
                      <div className={(m.stockUnits ?? 0) <= (m.reorderLevel ?? 0) ? "red" : ""}>{stockLabel(m.stockUnits ?? 0, m.unitsPerStrip)}</div>
                      <div className="muted">exp {formatDate(m.nearestExpiry)}</div>
                    </div>
                  </li>
                ))}
              </ul>
            )
          }
        </Load>
      </div>
      <div className="card">{selected ? <MedicineDetail id={selected} /> : <p className="muted">Dawai chunein: batches aur substitutes yahan.</p>}</div>
    </div>
  );
}

function MedicineDetail({ id }: { id: number }) {
  const med = useApi(() => api.medicine(id), [id]);
  const subs = useApi(() => api.substitutes(id), [id]);
  return (
    <>
      <Load state={med}>
        {(m) => (
          <>
            <h2>
              {m.brandName} {isRx(m) && <RxBadge />}
            </h2>
            <p className="muted">
              {m.salt} · {m.company ?? ""} · {m.form} · {m.unitsPerStrip}/patta · {m.stripsPerBox} patte/dabba · {formatRs(m.retailPricePerUnit)}/goli
            </p>
            <h3>Batches</h3>
            {m.batches?.length ? (
              <table>
                <thead>
                  <tr><th>Batch</th><th>Expiry</th><th className="num">Qty</th><th>Status</th></tr>
                </thead>
                <tbody>
                  {m.batches.map((b) => (
                    <tr key={b.id} className={b.expired ? "band-expired" : undefined}>
                      <td>{b.batchNo}<div className="muted small">{b.supplierName ?? ""}</div></td>
                      <td>{formatDate(b.expiryDate)}{b.daysLeft != null && <div className="muted small">{b.daysLeft} din</div>}</td>
                      <td className="num">{b.qtyUnits}</td>
                      <td>{b.expired ? "expired" : b.status ?? "active"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="muted">Koi batch nahin</p>
            )}
          </>
        )}
      </Load>
      <h3>Substitutes (same salt)</h3>
      <Load state={subs} emptyTitle="Substitutes abhi available nahin">
        {(list: Medicine[]) =>
          list.length === 0 ? (
            <p className="muted">Is salt ki koi aur dawai stock mein nahin.</p>
          ) : (
            <ul className="mini-list">
              {list.map((s) => (
                <li key={s.id}>
                  <b>{s.brandName}</b> <span className="muted">{s.company}</span> · {formatRs(s.retailPricePerUnit)}/goli · stock {s.stockUnits ?? "?"}
                </li>
              ))}
            </ul>
          )
        }
      </Load>
    </>
  );
}

interface PLine {
  key: number;
  med: Medicine;
  batchNo: string;
  expiryDate: string;
  qtyUnits: string;
  cost: string;
}

function PurchaseForm() {
  const [lines, setLines] = useState<PLine[]>([]);
  const [supplierId, setSupplierId] = useState("");
  const [done, setDone] = useState(false);
  const action = useAction();
  const upd = (k: number, p: Partial<PLine>) => setLines((ls) => ls.map((l) => (l.key === k ? { ...l, ...p } : l)));
  const save = async () => {
    const bad = lines.find((l) => !l.batchNo || !l.expiryDate || !(Number(l.qtyUnits) > 0) || Number.isNaN(rupeesToPaisa(l.cost)));
    if (!lines.length || bad) return action.setError("Har line mein batch, expiry, qty aur cost bharein.");
    const r = await action.run(() =>
      api.purchase({
        supplierId: supplierId ? Number(supplierId) : undefined,
        lines: lines.map((l) => ({
          medicineId: l.med.id,
          batchNo: l.batchNo.trim(),
          expiryDate: l.expiryDate,
          qtyUnits: Math.round(Number(l.qtyUnits)),
          costPricePerUnit: rupeesToPaisa(l.cost),
        })),
      }),
    );
    if (r !== undefined) {
      setLines([]);
      setDone(true);
    }
  };
  return (
    <div className="card">
      <h2>Purchase entry</h2>
      <div className="form-row">
        <label className="small">
          Supplier (optional)
          <SupplierSelect value={supplierId} onChange={setSupplierId} />
        </label>
      </div>
      <MedicinePicker
        onPick={(med) => {
          setDone(false);
          setLines((ls) => [...ls, { key: Date.now() + Math.random(), med, batchNo: "", expiryDate: "", qtyUnits: "", cost: "" }]);
        }}
      />
      {lines.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr><th>Dawai</th><th>Batch</th><th>Expiry</th><th>Qty (goli)</th><th>Cost/goli (Rs)</th><th></th></tr>
            </thead>
            <tbody>
              {lines.map((l) => (
                <tr key={l.key}>
                  <td>{l.med.brandName}</td>
                  <td><input value={l.batchNo} onChange={(e) => upd(l.key, { batchNo: e.target.value })} aria-label="Batch no" /></td>
                  <td><input type="date" value={l.expiryDate} onChange={(e) => upd(l.key, { expiryDate: e.target.value })} aria-label="Expiry" /></td>
                  <td><input type="number" min={1} value={l.qtyUnits} onChange={(e) => upd(l.key, { qtyUnits: e.target.value })} className="qty" aria-label="Qty" /></td>
                  <td><input type="number" min={0} step="0.01" value={l.cost} onChange={(e) => upd(l.key, { cost: e.target.value })} className="qty" aria-label="Cost" /></td>
                  <td><button className="link danger" onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}>✕</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <ErrorLine error={action.error} />
      {done && <p className="ok-line">✓ Purchase save ho gayi</p>}
      <button className="btn primary" onClick={save} disabled={action.busy || !lines.length}>Save purchase</button>
    </div>
  );
}

const CSV_HEADER =
  "brand_name,salt,company,form,units_per_strip,strips_per_box,rx_only,retail_price_rs,batch_no,expiry_date,qty_units,cost_price_rs";

function CsvImport() {
  const [csv, setCsv] = useState(CSV_HEADER + "\n");
  const [result, setResult] = useState<ImportResult | null>(null);
  const action = useAction();
  const onFile = async (f: File | undefined) => {
    if (f) setCsv(await f.text());
  };
  const submit = async () => {
    const r = await action.run(() => api.importCsv(csv));
    if (r) setResult(r);
  };
  return (
    <div className="card">
      <h2>CSV import</h2>
      <p className="muted small">Columns: <code>{CSV_HEADER}</code></p>
      <input type="file" accept=".csv,text/csv,text/plain" onChange={(e) => onFile(e.target.files?.[0])} aria-label="CSV file" />
      <textarea rows={10} value={csv} onChange={(e) => setCsv(e.target.value)} aria-label="CSV text" spellCheck={false} />
      <ErrorLine error={action.error} />
      <button className="btn primary" onClick={submit} disabled={action.busy || csv.trim() === CSV_HEADER}>Import</button>
      {result && (
        <div className="pad">
          <p className="ok-line">
            ✓ {result.created} nayi, {result.updated} update, {result.batches} batches
          </p>
          {result.errors?.length > 0 && (
            <ul className="error-list">
              {result.errors.map((e, i) => (
                <li key={i}>{typeof e === "string" ? e : `Line ${e.line ?? e.row ?? "?"}: ${e.error ?? e.message ?? JSON.stringify(e)}`}</li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

/** Supplier dropdown from GET /inventory/suppliers; empty when the list is unavailable. */
function SupplierSelect({ value, onChange, allLabel = "—" }: { value: string; onChange: (v: string) => void; allLabel?: string }) {
  const list = useApi(() => api.suppliers(), []);
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} aria-label="Supplier">
      <option value="">{allLabel}</option>
      {(list.data ?? []).map((s) => (
        <option key={s.id} value={s.id}>{s.name}</option>
      ))}
    </select>
  );
}

function Reorder() {
  const [supplierId, setSupplierId] = useState("");
  const state = useApi(() => api.reorder(), []);
  // No distributor chosen = nobody to send to; the API would answer 400, so don't ask.
  const wa = useApi(() => (supplierId ? api.reorderWhatsapp(Number(supplierId)) : Promise.resolve(null)), [supplierId]);
  return (
    <div className="card">
      <header className="page-head">
        <h2>Reorder list</h2>
        <div className="actions">
          <SupplierSelect value={supplierId} onChange={setSupplierId} allLabel="Sab distributors" />
          {wa.data?.link && <WaButton href={wa.data.link}>Distributor ko WhatsApp{wa.data.supplierName ? ` (${wa.data.supplierName})` : ""}</WaButton>}
        </div>
      </header>
      {!supplierId && <p className="muted small">Distributor chunein: us ke liye WhatsApp order tayyar ho jaye ga.</p>}
      {wa.error !== undefined && supplierId && <p className="muted small">Is distributor ke liye kuch mangwana nahin, ya us ka phone number nahin.</p>}
      <Load state={state} emptyTitle="Reorder list abhi available nahin">
        {(rows) =>
          rows.length === 0 ? (
            <Empty title="Sab stock theek hai">Koi dawai reorder level se neeche nahin.</Empty>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr><th>Dawai</th><th className="num">Stock</th><th className="num">Reorder level</th><th className="num">Mangwayein</th></tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.medicineId}>
                      <td><b>{r.brandName}</b> <span className="muted small">{r.salt}</span></td>
                      <td className="num red">{r.stockUnits}</td>
                      <td className="num">{r.reorderLevel}</td>
                      <td className="num">
                        {r.suggestedBoxes != null ? `${r.suggestedBoxes} dabbe` : ""}
                        {r.suggestedUnits != null && <div className="muted small">{r.suggestedUnits} goli</div>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        }
      </Load>
      {wa.data?.text && <pre className="receipt">{wa.data.text}</pre>}
      <MissedDemand />
    </div>
  );
}

/** Things customers asked for that we didn't have (demand_miss), this month. */
function MissedDemand() {
  const state = useApi(() => api.reportSummary(firstOfMonthPK(), todayPK()), []);
  return (
    <>
      <h2>Customers ne maangi, stock mein nahin thi</h2>
      <Load state={state} emptyTitle="Missed demand abhi available nahin">
        {(s) =>
          !s.outOfStockDemand?.length ? (
            <p className="muted">Is mahine koi missed demand nahin.</p>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr><th>Dawai / jo maanga</th><th className="num">Kitni baar</th></tr>
                </thead>
                <tbody>
                  {s.outOfStockDemand.map((d, i) => (
                    <tr key={i}>
                      <td>{d.brandName ?? d.rawText ?? `#${d.medicineId}`}</td>
                      <td className="num">{d.count}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        }
      </Load>
    </>
  );
}
