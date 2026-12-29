import { useEffect, useState } from "react";

/** Register the service worker (production builds only; dev uses Vite's HMR server). */
export function registerServiceWorker(): void {
  if (!import.meta.env.PROD || typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => undefined);
  });
}

/** Tracks navigator.onLine; also flips to offline when an /api fetch fails with a network error. */
export function useOnline(): boolean {
  const [online, setOnline] = useState(() => (typeof navigator === "undefined" ? true : navigator.onLine !== false));
  useEffect(() => {
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    window.addEventListener("ams:network-error", down);
    window.addEventListener("ams:network-ok", up);
    return () => {
      window.removeEventListener("online", up);
      window.removeEventListener("offline", down);
      window.removeEventListener("ams:network-error", down);
      window.removeEventListener("ams:network-ok", up);
    };
  }, []);
  return online;
}
