import { useState } from "react";
import { api, type ExpiryBand, type ExpiryRow } from "../api";
import { daysLeftLabel, formatDate, formatRs } from "../format";
import { Empty, ErrorLine, Load, Stat, useAction, useApi } from "../ui";

const BANDS: { id: ExpiryBand; label: string; tone: "bad" | "warn" | undefined }[] = [
  { id: "expired", label: "Expire ho chuki", tone: "bad" },
  { id: "30", label: "30 din", tone: "bad" },
  { id: "60", label: "60 din", tone: "warn" },
  { id: "90", label: "90 din", tone: undefined },
  { id: "later", label: "90+ din", tone: undefined },
];

export function bandTotals(rows: ExpiryRow[]): Record<ExpiryBand, number> {
  const t: Record<ExpiryBand, number> = { expired: 0, "30": 0, "60": 0, "90": 0, later: 0 };
  for (const r of rows) t[r.band] = (t[r.band] ?? 0) + (r.valuePaisa || 0);
  return t;
}

export default function Expiry() {
  const [within, setWithin] = useState(90);
  const state = useApi(() => api.expiry(within), [within]);
  const action = useAction();

  const act = async (r: ExpiryRow, a: "return" | "write_off") => {
    const what = a === "return" ? "distributor ko wapas" : "write-off";
    if (!window.confirm(`${r.brandName} batch ${r.batchNo}: ${what}?`)) return;
    const ok = await action.run(() => api.batchAction(r.batchId, a));
    if (ok !== undefined) state.setData((d) => d?.filter((x) => x.batchId !== r.batchId));
  };

  return (
    <section>
      <header className="page-head">
        <div>
          <h1>Expiry radar</h1>
          <p className="muted">Jaldi expire hone wala stock upar.</p>
        </div>
        <select value={within} onChange={(e) => setWithin(Number(e.target.value))} aria-label="Within days">
          {[30, 60, 90, 180].map((d) => (
            <option key={d} value={d}>{d} din tak</option>
          ))}
        </select>
      </header>
      <ErrorLine error={action.error} />
      <Load state={state} emptyTitle="Expiry data abhi available nahin">
        {(rows) => {
          const sorted = [...rows].sort((a, b) => a.daysLeft - b.daysLeft);
          const totals = bandTotals(rows);
          const all = rows.reduce((s, r) => s + (r.valuePaisa || 0), 0);
          return (
            <>
              <div className="stats">
                {BANDS.filter((b) => b.id !== "later" || within > 90).map((b) => (
                  <Stat key={b.id} label={b.label} value={formatRs(totals[b.id])} tone={b.tone} />
                ))}
                <Stat label="Kul" value={formatRs(all)} />
              </div>
              {sorted.length === 0 ? (
                <Empty title="Sab theek hai">Is muddat mein koi batch expire nahin ho raha.</Empty>
              ) : (
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Dawai</th><th>Batch</th><th>Expiry</th><th>Baqi</th><th className="num">Qty</th><th className="num">Value</th><th></th>
                      </tr>
                    </thead>
                    <tbody>
                      {sorted.map((r) => (
                        <tr key={r.batchId} className={`band-${r.band}`}>
                          <td><b>{r.brandName}</b>{r.salt && <div className="muted small">{r.salt}</div>}</td>
                          <td>{r.batchNo}</td>
                          <td>{formatDate(r.expiryDate)}</td>
                          <td>{r.daysLeft < 0 ? daysLeftLabel(r.daysLeft) : `${r.daysLeft} din`}</td>
                          <td className="num">{r.qtyUnits}</td>
                          <td className="num">{formatRs(r.valuePaisa)}</td>
                          <td className="nowrap">
                            <button className="btn small" disabled={action.busy} onClick={() => act(r, "return")}>Return</button>{" "}
                            <button className="btn small danger" disabled={action.busy} onClick={() => act(r, "write_off")}>Write-off</button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          );
        }}
      </Load>
    </section>
  );
}
