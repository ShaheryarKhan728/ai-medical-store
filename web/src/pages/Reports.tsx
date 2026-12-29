import { useState } from "react";
import { api, type ChannelSales, type ReportSummary } from "../api";
import { firstOfMonthPK, formatPercent, formatRs, todayPK } from "../format";
import { Load, Stat, useApi } from "../ui";

const CHANNEL_LABEL: Record<string, string> = { counter: "Counter", whatsapp: "WhatsApp", refill: "Refill" };

/** salesByChannel may arrive as an array or as a {channel: total|{total,count}} map. */
export function channelSales(s: Pick<ReportSummary, "salesByChannel"> | undefined): ChannelSales[] {
  const v = s?.salesByChannel;
  if (!v) return [];
  if (Array.isArray(v)) return v;
  return Object.entries(v).map(([channel, x]) =>
    typeof x === "number" ? { channel, total: x } : { channel, total: x.total ?? 0, count: x.count },
  );
}

export default function Reports() {
  const [from, setFrom] = useState(firstOfMonthPK());
  const [to, setTo] = useState(todayPK());
  const state = useApi(() => api.reportSummary(from, to), [from, to]);
  return (
    <section>
      <header className="page-head">
        <div>
          <h1>Reports</h1>
          <p className="muted">"Pichhle mahine ke kitne grahak wapas aaye?"</p>
        </div>
        <div className="form-row">
          <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From" />
          <input type="date" value={to} onChange={(e) => setTo(e.target.value)} aria-label="To" />
        </div>
      </header>
      <Load state={state} emptyTitle="Reports abhi tayyar nahin">
        {(s) => {
          const channels = channelSales(s);
          const salesTotal = channels.reduce((a, c) => a + c.total, 0);
          const replyRate = s.remindersSent ? s.replies / s.remindersSent : 0;
          return (
            <>
              <div className="stats">
                <Stat label="Refill revenue" value={formatRs(s.refillRevenue)} tone="good" />
                <Stat label="Wapas aaye (return rate)" value={formatPercent(s.returnRate)} />
                <Stat label="Reminders bheje / jawab" value={`${s.remindersSent ?? 0} / ${s.replies ?? 0}`} hint={`${formatPercent(replyRate)} reply`} />
                <Stat label="Expiring stock value" value={formatRs(s.expiringStockValue)} tone="warn" />
                <Stat label="Khata outstanding" value={formatRs(s.khataOutstanding)} tone="bad" />
                <Stat label="Kul sales" value={formatRs(salesTotal)} />
              </div>
              <div className="grid-2">
                <div className="card">
                  <h2>Sales by channel</h2>
                  {channels.length === 0 ? (
                    <p className="muted">Koi sale nahin</p>
                  ) : (
                    <ul className="bars">
                      {channels.map((c) => (
                        <li key={c.channel}>
                          <span className="bar-label">{CHANNEL_LABEL[c.channel] ?? c.channel}</span>
                          <span className="bar-track">
                            <span className="bar-fill" style={{ width: `${salesTotal ? (c.total / salesTotal) * 100 : 0}%` }} />
                          </span>
                          <span className="bar-value">
                            {formatRs(c.total)}
                            {c.count != null && <span className="muted small"> · {c.count}</span>}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                <div className="card">
                  <h2>Out-of-stock demand</h2>
                  {!s.outOfStockDemand?.length ? (
                    <p className="muted">Koi missed demand nahin</p>
                  ) : (
                    <table>
                      <thead>
                        <tr><th>Dawai</th><th className="num">Kitni baar</th></tr>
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
                  )}
                </div>
              </div>
            </>
          );
        }}
      </Load>
    </section>
  );
}
