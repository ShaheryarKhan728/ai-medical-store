import { useState } from "react";
import { api, type RefillPlan, type RefillsToday, type TodayRow } from "../api";
import { datePK, daysLeftLabel, formatDate, isUrgent, todayPK } from "../format";
import { Empty, ErrorLine, Load, Stat, useAction, useApi } from "../ui";

const STATUS_LABEL: Record<string, string> = { sent: "Bheja", replied: "Jawab aaya", converted: "Wapas aaya", skipped: "Chhor diya" };

export default function Today() {
  const [tab, setTab] = useState<"today" | "plans">("today");
  const state = useApi(() => api.refillsToday(), []);
  const action = useAction();
  const [notice, setNotice] = useState<string | null>(null);

  const markRow = (id: number, status: TodayRow["status"]) =>
    state.setData((d) =>
      d && {
        ...d,
        counters: { ...d.counters, sentToday: Math.max(0, d.counters.sentToday + (status === "sent" ? 1 : -1)) },
        rows: d.rows.map((r) => (r.reminderId === id ? { ...r, status } : r)),
      },
    );

  const sendOne = (row: TodayRow) => {
    // Open the chat synchronously inside the click so pop-up blockers allow it.
    window.open(row.waLink, "_blank", "noopener");
    markRow(row.reminderId, "sent");
    void action.run(() => api.markSent(row.reminderId)).then((r) => {
      if (r === undefined) markRow(row.reminderId, "pending");
    });
  };

  const sendAll = async () => {
    setNotice(null);
    const r = await action.run(() => api.sendAll());
    if (r === undefined) return;
    const manual = (r.results ?? []).filter((x) => !x.delivered).length;
    setNotice(
      `${r.delivered ?? 0} bhej diye` +
        (manual ? ` · ${manual} click-to-chat: har row ka WhatsApp button dabayein` : "") +
        (r.skippedOptedOut ? ` · ${r.skippedOptedOut} ne STOP kiya` : ""),
    );
    state.reload();
  };

  const runList = async () => {
    const r = await action.run(() => api.refillsRun());
    if (r !== undefined) state.reload();
  };

  return (
    <section>
      <header className="page-head">
        <div>
          <h1>Aaj</h1>
          <p className="muted">Aaj ke refill reminders: jin ki dawai khatam hone wali hai.</p>
        </div>
        <div className="actions">
          <button className="btn" onClick={runList} disabled={action.busy}>Run today's list</button>
          <button
            className="btn primary"
            onClick={sendAll}
            disabled={action.busy || !state.data?.rows.some((r) => r.status === "pending" && !r.optedOut)}
          >
            Sab bhej dein
          </button>
        </div>
      </header>
      <ErrorLine error={action.error} />
      {notice && <p className="ok-line">{notice}</p>}
      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={tab === "today"} className={tab === "today" ? "on" : ""} onClick={() => setTab("today")}>Aaj ki list</button>
        <button role="tab" aria-selected={tab === "plans"} className={tab === "plans" ? "on" : ""} onClick={() => setTab("plans")}>Sab mahana customers</button>
      </div>
      {tab === "plans" ? <Plans /> : (
      <Load state={state} emptyTitle="Aaj ki list abhi tayyar nahin">
        {(d: RefillsToday) => (
          <>
            <div className="stats">
              <Stat label="Aaj ke message" value={`${d.counters.sentToday} / ${d.counters.dueToday}`} hint="bheje / due" />
              <Stat label="Wapas aaye" value={d.counters.returnedThisMonth} hint="is mahine" tone="good" />
            </div>
            <p className="muted small">{formatDate(d.date)}</p>
            {d.rows.length === 0 ? (
              <Empty title="Aaj koi reminder nahin">"Run today's list" dabayein ya kal dobara dekhein.</Empty>
            ) : (
              <ul className="rows">
                {d.rows.map((r) => (
                  <li key={r.reminderId} className={`row ${r.optedOut ? "opted-out" : ""}`}>
                    <div className="row-main">
                      <div className="row-title">{r.customerName}</div>
                      <div className="row-sub">
                        {r.conditionTag && <span className="tag">{r.conditionTag}</span>}
                        <span className={isUrgent(r.daysLeft) ? "days red" : "days"}>{daysLeftLabel(r.daysLeft)}</span>
                      </div>
                    </div>
                    {r.optedOut ? (
                      <span className="pill grey" title="Customer ne STOP likha: reminder na bhejein">STOP</span>
                    ) : r.status === "pending" ? (
                      <button className="btn wa" onClick={() => sendOne(r)} title={r.messageText}>
                        WhatsApp
                      </button>
                    ) : (
                      <span className="pill grey">{STATUS_LABEL[r.status] ?? r.status}</span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </Load>
      )}
    </section>
  );
}

/** Days from today (Asia/Karachi) to an ISO date. */
export function daysUntil(iso: string, today = todayPK()): number {
  return Math.round((Date.parse(iso + "T00:00:00Z") - Date.parse(today + "T00:00:00Z")) / 86_400_000);
}

/** Every customer on a monthly medicine, soonest run-out first. */
function Plans() {
  const state = useApi(() => api.plans(), []);
  // Plans carry ids only; look names up from the customer list and catalogue (best effort).
  const customers = useApi(() => api.customers(), []);
  const meds = useApi(() => api.medicines(undefined, 1000), []);
  const custName = (id: number) => customers.data?.find((c) => c.id === id);
  const medName = (id: number) => meds.data?.find((m) => m.id === id)?.brandName;
  return (
    <Load state={state} emptyTitle="Refill plans abhi available nahin">
      {(plans: RefillPlan[]) => {
        const active = plans.filter((p) => p.active !== false && p.active !== 0).sort((a, b) => a.runOutDate.localeCompare(b.runOutDate));
        return active.length === 0 ? (
          <Empty title="Abhi koi mahana customer nahin">Counter par "Roz ki dawai" tick karein to yahan aa jaye ga.</Empty>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr><th>Customer</th><th>Dawai</th><th>Bimari</th><th>Roz</th><th>Khatam</th><th>Baqi</th><th>Reminder</th></tr>
              </thead>
              <tbody>
                {active.map((p) => {
                  const d = p.daysLeft ?? daysUntil(p.runOutDate);
                  return (
                    <tr key={p.id}>
                      <td><b>{p.customerName ?? custName(p.customerId)?.name ?? `#${p.customerId}`}</b> <span className="muted small">{p.phone ?? custName(p.customerId)?.phone ?? ""}</span></td>
                      <td>{p.brandName ?? medName(p.medicineId) ?? `#${p.medicineId}`}</td>
                      <td>{p.conditionTag && <span className="tag">{p.conditionTag}</span>}</td>
                      <td>{p.dosePerDay}</td>
                      <td>{formatDate(p.runOutDate)}</td>
                      <td className={isUrgent(d) ? "red" : ""}>{daysLeftLabel(d)}</td>
                      <td>
                        {p.lastReminderStatus ? (
                          <span className="pill grey">{STATUS_LABEL[p.lastReminderStatus] ?? p.lastReminderStatus}</span>
                        ) : (
                          <span className="muted small">abhi nahin</span>
                        )}{" "}
                        <span className="muted small">{formatDate(p.lastReminderDate ?? datePK(p.lastRemindedAt))}</span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        );
      }}
    </Load>
  );
}
