import { useState } from "react";
import { api, isRx, type Batch, type Customer, type Medicine, type SaleResult } from "../api";
import { formatDate, formatRs, PAYMENT_METHODS, todayPK, rupeesToPaisa, toUnits, UNIT_LABEL, type PaymentMethod, type SaleUnit } from "../format";
import { ErrorLine, MedicinePicker, PharmacistSelect, RxBadge, useAction, WaButton } from "../ui";

interface Line {
  key: number;
  med: Medicine;
  qty: number;
  unit: SaleUnit;
  chronic: boolean;
  dosePerDay: string;
  conditionTag: string;
  /** Earliest-expiry (FEFO) batch the sale will draw from, if known. */
  batch?: Pick<Batch, "batchNo" | "expiryDate"> | null;
}

/** FEFO: earliest-expiry active, unexpired batch with stock. */
export function fefoBatch(batches: Batch[] | undefined, today = todayPK()): Batch | undefined {
  return (batches ?? [])
    .filter((b) => (b.status ?? "active") === "active" && b.qtyUnits > 0 && b.expiryDate >= today)
    .sort((a, b) => a.expiryDate.localeCompare(b.expiryDate))[0];
}

const CONDITIONS = ["BP", "Sugar", "Thyroid", "Vitamin D", "Heart", "Cholesterol", "Asthma"];

export default function Counter() {
  const [lines, setLines] = useState<Line[]>([]);
  const [phone, setPhone] = useState("");
  const [name, setName] = useState("");
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [matches, setMatches] = useState<Customer[]>([]);
  const [discount, setDiscount] = useState("");
  const [pharmacistId, setPharmacistId] = useState<number | "">("");
  const [refillConsent, setRefillConsent] = useState(true);
  const [result, setResult] = useState<SaleResult | null>(null);
  const action = useAction();
  const lookup = useAction();

  const add = (med: Medicine) => {
    const key = Date.now() + Math.random();
    setLines((ls) => [...ls, { key, med, qty: 1, unit: "strip", chronic: false, dosePerDay: "1", conditionTag: "" }]);
    api.medicine(med.id).then(
      (d) => {
        const b = fefoBatch(d.batches);
        setLines((ls) => ls.map((l) => (l.key === key ? { ...l, batch: b ?? null } : l)));
      },
      () => undefined,
    );
  };
  const update = (key: number, p: Partial<Line>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...p } : l)));
  const remove = (key: number) => setLines((ls) => ls.filter((l) => l.key !== key));

  const lineTotal = (l: Line) => toUnits(l.qty, l.unit, l.med) * l.med.retailPricePerUnit;
  const subtotal = lines.reduce((s, l) => s + lineTotal(l), 0);
  const discountPaisa = discount ? rupeesToPaisa(discount) || 0 : 0;
  const total = Math.max(0, subtotal - discountPaisa);
  const needsPharmacist = lines.some((l) => isRx(l.med));

  const findCustomer = async () => {
    const q = phone.trim() || name.trim();
    if (!q) return;
    const list = await lookup.run(() => api.customers(q));
    if (!list) return;
    setMatches(list);
    if (list.length === 1) choose(list[0]);
    else if (list.length === 0) lookup.setError("Naya customer: naam likh dein, sale ke saath ban jaye ga.");
  };
  const choose = (c: Customer) => {
    setCustomer(c);
    setPhone(c.phone);
    setName(c.name);
    setMatches([]);
  };

  const pay = async (method: PaymentMethod) => {
    if (!lines.length) return action.setError("Pehle dawai add karein.");
    if (needsPharmacist && !pharmacistId) return action.setError("Rx dawai ke liye pharmacist chunein.");
    if (method === "khata" && !customer && !phone.trim()) return action.setError("Khata ke liye customer ka phone zaroori hai.");
    const chronicMissingConsentInfo = lines.some((l) => l.chronic) && !customer && !phone.trim();
    if (chronicMissingConsentInfo) return action.setError("Refill reminder ke liye customer ka phone zaroori hai.");
    const r = await action.run(() =>
      api.createSale({
        customerId: customer?.id,
        customerPhone: customer ? undefined : phone.trim() || undefined,
        customerName: customer ? undefined : name.trim() || undefined,
        paymentMethod: method,
        channel: "counter",
        refillConsent: lines.some((l) => l.chronic) ? refillConsent : undefined,
        discount: discountPaisa || undefined,
        pharmacistId: needsPharmacist && pharmacistId ? pharmacistId : undefined,
        lines: lines.map((l) => ({
          medicineId: l.med.id,
          qty: l.qty,
          unit: l.unit,
          dosePerDay: l.chronic && Number(l.dosePerDay) > 0 ? Number(l.dosePerDay) : undefined,
          conditionTag: l.chronic && l.conditionTag ? l.conditionTag : undefined,
        })),
      }),
    );
    if (r) {
      setResult(r);
      setLines([]);
      setDiscount("");
    }
  };

  const newSale = () => {
    setResult(null);
    setCustomer(null);
    setPhone("");
    setName("");
    setPharmacistId("");
  };

  if (result) {
    return (
      <section>
        <header className="page-head">
          <h1>Bill ho gaya</h1>
        </header>
        <div className="card">
          <div className="stat-value">{formatRs(result.total)}</div>
          <p className="muted">Sale #{result.saleId}</p>
          {result.refillPlans && result.refillPlans.length > 0 && (
            <p className="ok-line">
              ✓ Refill reminder lag gaya:{" "}
              {result.refillPlans
                .map((p) => `${result.lines.find((l) => l.medicineId === p.medicineId)?.brandName ?? "#" + p.medicineId} (khatam ${formatDate(p.runOutDate)})`)
                .join(", ")}
            </p>
          )}
          {result.refillSkipped && result.refillSkipped.length > 0 && (
            <p className="muted small">Customer ki ijazat nahin (ya STOP kiya hai), is liye {result.refillSkipped.length} line(s) par reminder nahin lagega.</p>
          )}
          <pre className="receipt print-area">{result.receiptText}</pre>
          <div className="actions no-print">
            <button className="btn" onClick={() => window.print()}>Print receipt</button>
            {result.receiptLink && <WaButton href={result.receiptLink}>Receipt WhatsApp karein</WaButton>}
            <button className="btn primary" onClick={newSale}>Nayi sale</button>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section>
      <header className="page-head">
        <h1>Counter</h1>
      </header>
      <div className="grid-2">
        <div className="card">
          <h2>Dawai</h2>
          <MedicinePicker onPick={add} autoFocus />
          {lines.length === 0 && <p className="muted">Brand ya salt se search karein aur add karein.</p>}
          <ul className="lines">
            {lines.map((l) => (
              <li key={l.key} className="line">
                <div className="line-head">
                  <span>
                    <b>{l.med.brandName}</b> {isRx(l.med) && <RxBadge />}
                    <span className="muted small"> {l.med.salt}</span>
                    <br />
                    <span className="muted small">
                      {l.batch
                        ? `Batch ${l.batch.batchNo} · exp ${formatDate(l.batch.expiryDate)}`
                        : l.batch === null
                          ? <span className="red">Stock mein koi valid batch nahin</span>
                          : l.med.nearestExpiry
                            ? `exp ${formatDate(l.med.nearestExpiry)}`
                            : ""}
                    </span>
                  </span>
                  <button className="link danger" onClick={() => remove(l.key)} aria-label={`Remove ${l.med.brandName}`}>✕</button>
                </div>
                <div className="line-controls">
                  <input
                    type="number"
                    min={1}
                    value={l.qty}
                    onChange={(e) => update(l.key, { qty: Math.max(1, Number(e.target.value) || 1) })}
                    aria-label="Quantity"
                    className="qty"
                  />
                  <div className="seg">
                    {(Object.keys(UNIT_LABEL) as SaleUnit[]).map((u) => (
                      <button key={u} className={l.unit === u ? "on" : ""} onClick={() => update(l.key, { unit: u })}>
                        {UNIT_LABEL[u]}
                      </button>
                    ))}
                  </div>
                  <span className="muted small">{toUnits(l.qty, l.unit, l.med)} goli</span>
                  <b className="right">{formatRs(lineTotal(l))}</b>
                </div>
                <label className="check">
                  <input type="checkbox" checked={l.chronic} onChange={(e) => update(l.key, { chronic: e.target.checked })} />
                  Roz ki dawai (refill reminder)
                </label>
                {l.chronic && (
                  <div className="line-controls">
                    <label className="small">
                      Roz kitni goli
                      <input type="number" min={0.25} step={0.25} value={l.dosePerDay} onChange={(e) => update(l.key, { dosePerDay: e.target.value })} className="qty" />
                    </label>
                    <label className="small">
                      Bimari
                      <input list="conditions" value={l.conditionTag} onChange={(e) => update(l.key, { conditionTag: e.target.value })} placeholder="BP, Sugar…" />
                    </label>
                  </div>
                )}
              </li>
            ))}
          </ul>
          <datalist id="conditions">
            {CONDITIONS.map((c) => (
              <option key={c} value={c} />
            ))}
          </datalist>
        </div>

        <div className="card">
          <h2>Customer</h2>
          <div className="form-row">
            <input type="tel" placeholder="Phone 03xx-xxxxxxx" value={phone} onChange={(e) => { setPhone(e.target.value); setCustomer(null); }} />
            <input placeholder="Naam" value={name} onChange={(e) => { setName(e.target.value); setCustomer(null); }} />
            <button className="btn" onClick={findCustomer} disabled={lookup.busy}>Dhoondein</button>
          </div>
          {customer && <p className="ok-line">✓ {customer.name} · {customer.phone}</p>}
          <ErrorLine error={lookup.error} />
          {matches.length > 1 && (
            <ul className="mini-list">
              {matches.map((c) => (
                <li key={c.id}>
                  <button className="link" onClick={() => choose(c)}>{c.name} · {c.phone}</button>
                </li>
              ))}
            </ul>
          )}

          {lines.some((l) => l.chronic) && (
            <label className="check">
              <input type="checkbox" checked={refillConsent} onChange={(e) => setRefillConsent(e.target.checked)} />
              Customer WhatsApp refill reminders ke liye raazi hai
            </label>
          )}

          {needsPharmacist && (
            <div className="rx-box">
              <RxBadge /> Rx dawai hai: pharmacist ki manzoori zaroori.
              <PharmacistSelect value={pharmacistId} onChange={setPharmacistId} />
            </div>
          )}

          <div className="totals">
            <div><span>Subtotal</span><span>{formatRs(subtotal)}</span></div>
            <div>
              <span>Discount (Rs)</span>
              <input type="number" min={0} value={discount} onChange={(e) => setDiscount(e.target.value)} className="qty" />
            </div>
            <div className="grand"><span>Total</span><span>{formatRs(total)}</span></div>
          </div>
          <ErrorLine error={action.error} />
          <div className="pay-grid">
            {PAYMENT_METHODS.map((p) => (
              <button key={p.id} className={`btn pay ${p.id}`} onClick={() => pay(p.id)} disabled={action.busy || !lines.length}>
                {p.label}
              </button>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
