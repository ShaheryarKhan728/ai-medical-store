import type { ReactNode } from "react";
import { Link } from "react-router";
import { api } from "../api";
import { formatRs, todayPK } from "../format";
import { Stat, useApi, type Loadable } from "../ui";
import { channelSales } from "./Reports";

/** Owner landing page: today's money + what needs attention today. Each block loads on its own. */
export default function Home() {
  const today = todayPK();
  const todaySummary = useApi(() => api.reportSummary(today, today), [today]);
  const refills = useApi(() => api.refillsToday(), []);
  const review = useApi(() => api.orders("needs_review"), []);
  const expiry = useApi(() => api.expiry(30), []);
  const reorder = useApi(() => api.reorder(), []);

  const value = <T,>(s: Loadable<T>, f: (d: T) => ReactNode): ReactNode =>
    s.loading && s.data === undefined ? "…" : s.data === undefined ? "–" : f(s.data);

  const pendingRefills = refills.data?.rows.filter((r) => r.status === "pending").length;
  const missed = todaySummary.data?.outOfStockDemand?.reduce((a, d) => a + (d.count || 0), 0);

  return (
    <section>
      <header className="page-head">
        <div>
          <h1>Dashboard</h1>
          <p className="muted">Aaj ka hisaab · {today}</p>
        </div>
        <Link to="/refills" className="btn primary">Aaj ke reminders →</Link>
      </header>
      <div className="stats">
        <Stat label="Aaj ki sales" value={value(todaySummary, (s) => formatRs(channelSales(s).reduce((a, c) => a + c.total, 0)))} />
        <Stat label="Refill revenue (aaj)" value={value(todaySummary, (s) => formatRs(s.refillRevenue))} tone="good" />
        <Stat label="Khata outstanding" value={value(todaySummary, (s) => formatRs(s.khataOutstanding))} tone="warn" />
        <Stat label="Wapas aaye (is mahine)" value={value(refills, (d) => d.counters.returnedThisMonth)} tone="good" />
      </div>
      <div className="card">
        <h2>Aaj tawajjo chahiye</h2>
        <ul className="attention">
          <Attention to="/orders" label="Orders pharmacist review ke intezar mein" count={review.data?.length} state={review} />
          <Attention to="/refills" label="Aaj ke refill reminders jo abhi nahin bheje" count={pendingRefills} state={refills} />
          <Attention to="/expiry" label="Batches jo 30 din mein expire hon gi" count={expiry.data?.length} state={expiry} />
          <Attention to="/stock?tab=reorder" label="Low-stock dawaiyan" count={reorder.data?.length} state={reorder} />
          <Attention to="/stock?tab=reorder" label="Aaj ki missed sales (stock mein nahin thi)" count={missed} state={todaySummary} />
        </ul>
      </div>
    </section>
  );
}

function Attention({ to, label, count, state }: { to: string; label: string; count: number | undefined; state: Pick<Loadable<unknown>, "loading" | "error" | "data"> }) {
  const shown = state.loading && state.data === undefined ? "…" : count === undefined ? "–" : count;
  return (
    <li className={count ? "hot" : ""}>
      <Link to={to}>
        <span className="att-count">{shown}</span>
        <span>{label}</span>
        {state.error !== undefined && state.data === undefined ? <span className="muted small"> (abhi available nahin)</span> : null}
      </Link>
    </li>
  );
}
