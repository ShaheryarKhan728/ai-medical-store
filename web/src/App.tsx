import { useEffect, useRef } from "react";
import { NavLink, Navigate, Route, Routes, useLocation } from "react-router";
import { api } from "./api";
import { useOnline } from "./pwa";
import { useApi } from "./ui";
import Home from "./pages/Home";
import Today from "./pages/Today";
import Counter from "./pages/Counter";
import Expiry from "./pages/Expiry";
import Stock from "./pages/Stock";
import Orders from "./pages/Orders";
import Khata from "./pages/Khata";
import Chats from "./pages/Chats";
import Reports from "./pages/Reports";
import Settings from "./pages/Settings";
import Integrations from "./pages/Integrations";

const NAV: { to: string; label: string; primary?: boolean }[] = [
  { to: "/refills", label: "Aaj", primary: true },
  { to: "/counter", label: "Counter" },
  { to: "/orders", label: "Orders" },
  { to: "/expiry", label: "Expiry" },
  { to: "/stock", label: "Stock" },
  { to: "/khata", label: "Khata" },
  { to: "/chats", label: "Chats" },
  { to: "/reports", label: "Reports" },
  { to: "/integrations", label: "POS link" },
  { to: "/settings", label: "Settings" },
];

export default function App() {
  const store = useApi(() => api.store(), []);
  const online = useOnline();
  const navRef = useRef<HTMLElement>(null);
  const { pathname } = useLocation();
  // On a phone the nav scrolls sideways; keep the current page's link in view (it was often cut off at the edge).
  useEffect(() => {
    navRef.current?.querySelector<HTMLElement>("a.active")?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [pathname]);
  return (
    <div className="app">
      <header className="topbar no-print">
        <NavLink to="/" className="brand">
          <span className="logo" aria-hidden>✚</span>
          <span>{store.data?.name ?? "AI Medical Store"}</span>
        </NavLink>
        <nav className="nav" aria-label="Main" ref={navRef}>
          <NavLink to="/" end>Home</NavLink>
          {NAV.map((n) => (
            <NavLink key={n.to} to={n.to} className={n.primary ? "nav-primary" : undefined}>
              {n.label}
            </NavLink>
          ))}
        </nav>
      </header>
      {!online && (
        <div className="offline-banner no-print" role="status">
          Internet / server se rabta nahin. Data purana ho sakta hai; connection wapas aane par dobara try karein.
        </div>
      )}
      <main className="main">
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/refills" element={<Today />} />
          <Route path="/aaj" element={<Navigate to="/refills" replace />} />
          <Route path="/counter" element={<Counter />} />
          <Route path="/orders" element={<Orders />} />
          <Route path="/orders/:id" element={<Orders />} />
          <Route path="/expiry" element={<Expiry />} />
          <Route path="/stock" element={<Stock />} />
          <Route path="/khata" element={<Khata />} />
          <Route path="/chats" element={<Chats />} />
          <Route path="/reports" element={<Reports />} />
          <Route path="/integrations" element={<Integrations />} />
          <Route path="/settings" element={<Settings />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>
    </div>
  );
}
