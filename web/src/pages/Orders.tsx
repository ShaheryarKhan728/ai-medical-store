import { useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import { api, isRx, type Medicine, type Order, type OrderLine, type OrderStatus } from "../api";
import { formatRs, PAYMENT_METHODS, type PaymentMethod } from "../format";
import { Empty, ErrorLine, Load, MedicinePicker, PharmacistSelect, RxBadge, useAction, useApi } from "../ui";

export const STATUS_LABEL: Record<OrderStatus, string> = {
  draft: "Draft",
  needs_review: "Review chahiye",
  approved: "Approved",
  priced_sent: "Bill bheja",
  confirmed: "Confirmed",
  fulfilled: "Mukammal",
  cancelled: "Cancel",
};

const STATUS_ORDER: OrderStatus[] = ["needs_review", "draft", "confirmed", "priced_sent", "approved", "fulfilled", "cancelled"];

export function sortOrders(list: Order[]): Order[] {
  return [...list].sort(
    (a, b) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status) || (b.createdAt ?? "").localeCompare(a.createdAt ?? ""),
  );
}

const SOURCE_LABEL: Record<string, string> = {
  whatsapp_text: "WhatsApp text",
  whatsapp_rx: "Nuskha (Rx photo)",
  refill_reply: "Refill reply",
  dashboard: "Dashboard",
};

export default function Orders() {
  const { id } = useParams();
  return id ? <OrderDetail id={Number(id)} /> : <OrderQueue />;
}

function OrderQueue() {
  const [status, setStatus] = useState("");
  const state = useApi(() => api.orders(status || undefined), [status]);
  return (
    <section>
      <header className="page-head">
        <div>
          <h1>Orders</h1>
          <p className="muted">WhatsApp orders: review wale sab se upar.</p>
        </div>
        <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status filter">
          <option value="">Sab</option>
          {STATUS_ORDER.map((s) => (
            <option key={s} value={s}>{STATUS_LABEL[s]}</option>
          ))}
        </select>
      </header>
      <Load state={state} emptyTitle="WhatsApp orders abhi available nahin">
        {(list) =>
          list.length === 0 ? (
            <Empty title="Koi order nahin" />
          ) : (
            <ul className="rows">
              {sortOrders(list).map((o) => (
                <li key={o.id} className="row">
                  <Link to={`/orders/${o.id}`} className="row-link">
                    <div className="row-main">
                      <div className="row-title">
                        #{o.id} {o.customerName ?? o.customerPhone ?? o.phone ?? `Customer ${o.customerId}`}
                      </div>
                      <div className="row-sub muted">
                        {SOURCE_LABEL[o.source] ?? o.source} · {o.createdAt?.slice(0, 16).replace("T", " ")}
                      </div>
                    </div>
                    <div className="right">
                      <span className={`pill status-${o.status}`}>{STATUS_LABEL[o.status] ?? o.status}</span>
                      <div className="small">{o.total ? formatRs(o.total) : ""}</div>
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
          )
        }
      </Load>
    </section>
  );
}

function OrderDetail({ id }: { id: number }) {
  const state = useApi(() => api.order(id), [id]);
  return (
    <section>
      <header className="page-head">
        <h1>Order #{id}</h1>
        <Link to="/orders" className="btn">← Queue</Link>
      </header>
      <Load state={state} emptyTitle="Order nahin mila">
        {(o) => <OrderEditor order={o} reload={state.reload} />}
      </Load>
    </section>
  );
}

function OrderEditor({ order, reload }: { order: Order; reload: () => void }) {
  const [pharmacistId, setPharmacistId] = useState<number | "">("");
  const [payment, setPayment] = useState<PaymentMethod>(order.paymentMethod ?? "cash");
  const action = useAction();
  const lines = order.lines ?? [];
  const editable = ["draft", "needs_review", "approved"].includes(order.status);
  const canFulfil = ["approved", "priced_sent", "confirmed"].includes(order.status);
  const approvedCount = lines.filter((l) => !!l.approved).length;

  const approve = async () => {
    if (!pharmacistId) return action.setError("Pharmacist chunein: Rx lines unki manzoori ke baghair nahin bik saktin.");
    if (await action.run(() => api.approveOrder(order.id, pharmacistId)) !== undefined) reload();
  };
  const fulfil = async () => {
    if (await action.run(() => api.fulfilOrder(order.id, payment)) !== undefined) reload();
  };

  return (
    <div className="grid-2 order-grid">
      <div className="card sticky">
        <h2>Nuskha</h2>
        {order.rxImageUrl ? (
          <>
            <a href={order.rxImageUrl} target="_blank" rel="noreferrer">
              <img src={order.rxImageUrl} alt="Prescription" className="rx-img" />
            </a>
            <p className="muted small">Har line ko photo se mila kar approve karein.</p>
          </>
        ) : (
          <p className="muted">Is order ke saath koi prescription photo nahin.</p>
        )}
      </div>
      <div className="card">
        <p>
          <span className={`pill status-${order.status}`}>{STATUS_LABEL[order.status] ?? order.status}</span>{" "}
          <b>{order.customerName ?? `Customer ${order.customerId}`}</b> {order.customerPhone ?? order.phone ?? ""}
        </p>
        <p className="muted small">
          {SOURCE_LABEL[order.source] ?? order.source}
          {order.fulfilment ? ` · ${order.fulfilment === "delivery" ? "Delivery" : "Pickup"}` : ""}
        </p>
        {order.deliveryOtp && ["confirmed", "priced_sent", "approved"].includes(order.status) && (
          <p className="otp">Delivery OTP: <b>{order.deliveryOtp}</b></p>
        )}
        {lines.length === 0 ? (
          <Empty title="Is order mein koi line nahin" />
        ) : (
          <ul className="lines">
            {lines.map((l) => (
              <OrderLineEditor key={l.id} orderId={order.id} line={l} editable={editable} onSaved={reload} />
            ))}
          </ul>
        )}
        <div className="totals">
          <div className="grand"><span>Total</span><span>{formatRs(order.total)}</span></div>
        </div>
        <ErrorLine error={action.error} />
        {editable && (
          <div className="rx-box">
            <div>{approvedCount} / {lines.length} lines approved</div>
            <PharmacistSelect value={pharmacistId} onChange={setPharmacistId} />
            <button className="btn primary" onClick={approve} disabled={action.busy || approvedCount === 0}>Approve &amp; send bill</button>
          </div>
        )}
        {canFulfil && (
          <div className="rx-box">
            <select value={payment} onChange={(e) => setPayment(e.target.value as PaymentMethod)} aria-label="Payment method">
              {PAYMENT_METHODS.map((p) => (
                <option key={p.id} value={p.id}>{p.label}</option>
              ))}
            </select>
            <button className="btn primary" onClick={fulfil} disabled={action.busy}>Fulfil</button>
          </div>
        )}
      </div>
    </div>
  );
}

function OrderLineEditor({ orderId, line, editable, onSaved }: { orderId: number; line: OrderLine; editable: boolean; onSaved: () => void }) {
  const [medicineId, setMedicineId] = useState(line.medicineId ?? undefined);
  const [medName, setMedName] = useState(line.brandName ?? (line.medicineId ? `#${line.medicineId}` : ""));
  const [medRx, setMedRx] = useState(isRx(line));
  const [qty, setQty] = useState(String(line.qtyUnits ?? ""));
  const [approved, setApproved] = useState(!!line.approved);
  const [changing, setChanging] = useState(false);
  const [subs, setSubs] = useState<Medicine[] | null>(null);
  const action = useAction();
  const loadSubs = async () => {
    if (!medicineId) return;
    const r = await action.run(() => api.substitutes(medicineId));
    if (r) setSubs(r.filter((m) => m.id !== medicineId));
  };
  const pick = (m: Medicine) => {
    setMedicineId(m.id);
    setMedName(m.brandName);
    setMedRx(isRx(m));
    setChanging(false);
    setSubs(null);
    void save({ medicineId: m.id });
  };
  useEffect(() => setApproved(!!line.approved), [line.approved]);

  const save = async (patch: { medicineId?: number; qtyUnits?: number; approved?: boolean }) => {
    if (await action.run(() => api.updateOrderLine(orderId, line.id, patch)) !== undefined) onSaved();
  };

  return (
    <li className="line">
      <div className="line-head">
        <span>
          <span className="muted small">“{line.rawText ?? "–"}”</span>
          <br />
          <b>{medName || <span className="red">Match nahin hua</span>}</b> {medRx && <RxBadge />}
          {line.substituteForMedicineId ? <span className="tag">substitute</span> : null}
        </span>
        <span className="small">{line.unitPrice ? `${formatRs(line.unitPrice)}/goli` : ""}</span>
      </div>
      {line.note && <div className="muted small">{line.note}</div>}
      {editable && (
        <div className="line-controls">
          {changing ? (
            <MedicinePicker autoFocus onPick={pick} />
          ) : (
            <button className="btn small" onClick={() => setChanging(true)}>Dawai badlein</button>
          )}
          {medicineId && (
            <button className="btn small" onClick={loadSubs} disabled={action.busy}>Same salt</button>
          )}
          <input type="number" min={1} value={qty} onChange={(e) => setQty(e.target.value)} className="qty" aria-label="Qty units" />
          <button className="btn small" disabled={action.busy || !(Number(qty) > 0)} onClick={() => save({ qtyUnits: Number(qty) })}>
            Qty save
          </button>
          <label className="check">
            <input
              type="checkbox"
              checked={approved}
              disabled={action.busy || !medicineId}
              onChange={(e) => {
                setApproved(e.target.checked);
                void save({ approved: e.target.checked });
              }}
            />
            Approve
          </label>
        </div>
      )}
      {subs && (
        <div className="subs">
          {subs.length === 0 ? (
            <span className="muted small">Is salt ka koi aur brand stock mein nahin.</span>
          ) : (
            subs.slice(0, 5).map((m) => (
              <button key={m.id} className="chip" onClick={() => pick(m)} disabled={!editable}>
                {m.brandName} · {formatRs(m.retailPricePerUnit)}/goli · stock {m.stockUnits ?? "?"}
              </button>
            ))
          )}
        </div>
      )}
      <ErrorLine error={action.error} />
    </li>
  );
}
