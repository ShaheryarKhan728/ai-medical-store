import { useState } from "react";
import { api, type KhataBalance } from "../api";
import { formatDate, formatRs, rupeesToPaisa } from "../format";
import { Empty, ErrorLine, Load, Stat, useAction, useApi, WaButton } from "../ui";

export default function Khata() {
  const state = useApi(() => api.khata(), []);
  const [selected, setSelected] = useState<KhataBalance | null>(null);
  return (
    <section>
      <header className="page-head">
        <div>
          <h1>Khata</h1>
          <p className="muted">Udhaar: kis ne kitna dena hai.</p>
        </div>
      </header>
      <div className="grid-2">
        <div className="card">
          <Load state={state} emptyTitle="Khata abhi available nahin">
            {({ total, customers }) => (
              <>
                <div className="stats">
                  <Stat label="Kul baqaya" value={formatRs(total)} tone={total > 0 ? "warn" : undefined} />
                  <Stat label="Customers" value={customers.length} />
                </div>
                {customers.length === 0 ? (
                  <Empty title="Koi udhaar baqi nahin" />
                ) : (
                  <ul className="rows compact">
                    {[...customers].sort((a, b) => b.balance - a.balance).map((k) => (
                      <li
                        key={k.customerId}
                        className={`row clickable ${selected?.customerId === k.customerId ? "selected" : ""}`}
                        onClick={() => setSelected(k)}
                      >
                        <div className="row-main">
                          <div className="row-title">{k.name}</div>
                          <div className="row-sub muted">
                            {k.phone}
                            {k.lastEntryAt ? ` · ${formatDate(k.lastEntryAt.slice(0, 10))}` : ""}
                          </div>
                        </div>
                        <b className="red">{formatRs(k.balance)}</b>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
          </Load>
        </div>
        <div className="card">
          {selected ? (
            <Ledger key={selected.customerId} customer={selected} onChanged={state.reload} />
          ) : (
            <p className="muted">Customer chunein: ledger, payment aur reminder yahan.</p>
          )}
        </div>
      </div>
    </section>
  );
}

function Ledger({ customer, onChanged }: { customer: KhataBalance; onChanged: () => void }) {
  const id = customer.customerId;
  const ledger = useApi(() => api.ledger(id), [id]);
  const reminder = useApi(() => api.khataReminder(id), [id]);
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState("cash");
  const action = useAction();

  const pay = async () => {
    const paisa = rupeesToPaisa(amount);
    if (!(paisa > 0)) return action.setError("Raqam likhein");
    if ((await action.run(() => api.khataPayment(id, paisa, method))) !== undefined) {
      setAmount("");
      ledger.reload();
      reminder.reload();
      onChanged();
    }
  };

  const r = reminder.data;
  return (
    <>
      <header className="page-head">
        <h2>{customer.name}</h2>
        {r?.link && r.consent && <WaButton href={r.link}>Reminder WhatsApp</WaButton>}
      </header>
      {r && !r.consent && (
        <p className="muted small">Is customer ne khata reminders ki ijazat nahin di: WhatsApp par na bhejein.</p>
      )}
      <div className="form-row">
        <input type="number" min={1} placeholder="Raqam (Rs)" value={amount} onChange={(e) => setAmount(e.target.value)} aria-label="Amount" />
        <select value={method} onChange={(e) => setMethod(e.target.value)} aria-label="Method">
          <option value="cash">Cash</option>
          <option value="card">Card</option>
          <option value="jazzcash">JazzCash</option>
          <option value="easypaisa">Easypaisa</option>
        </select>
        <button className="btn primary" onClick={pay} disabled={action.busy}>Payment record karein</button>
      </div>
      <ErrorLine error={action.error} />
      <Load state={ledger} emptyTitle="Ledger abhi available nahin">
        {(l) => (
          <>
            <p>Baqaya: <b>{formatRs(l.balance ?? customer.balance)}</b></p>
            {l.entries.length === 0 ? (
              <p className="muted">Koi entry nahin</p>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr><th>Tareekh</th><th>Tafseel</th><th className="num">Udhaar</th><th className="num">Wusool</th><th className="num">Baqaya</th></tr>
                  </thead>
                  <tbody>
                    {l.entries.map((e) => (
                      <tr key={e.id}>
                        <td>{formatDate(e.createdAt?.slice(0, 10))}</td>
                        <td>{e.note ?? (e.saleId ? `Bill #${e.saleId}` : e.method ?? "")}</td>
                        <td className="num">{e.kind === "debit" ? formatRs(e.amount) : ""}</td>
                        <td className="num green">{e.kind === "credit" ? formatRs(e.amount) : ""}</td>
                        <td className="num">{e.balance != null ? formatRs(e.balance) : ""}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </Load>
      {r?.text && <pre className="receipt">{r.text}</pre>}
    </>
  );
}
