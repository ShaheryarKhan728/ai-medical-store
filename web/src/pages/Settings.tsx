import { useEffect, useState } from "react";
import { api } from "../api";
import { ErrorLine, Load, useAction, useApi } from "../ui";

export default function Settings() {
  return (
    <section>
      <header className="page-head">
        <h1>Settings</h1>
      </header>
      <div className="grid-2">
        <RefillSettingsCard />
        <WalletSettingsCard />
      </div>
    </section>
  );
}

function RefillSettingsCard() {
  const state = useApi(() => api.refillSettings(), []);
  const action = useAction();
  const toggle = async (v: boolean) => {
    state.setData((d) => d && { ...d, reminderNamesMedicine: v });
    const r = await action.run(() => api.updateRefillSettings({ reminderNamesMedicine: v }));
    if (r === undefined) state.reload();
  };
  return (
    <div className="card">
      <h2>Refill reminders</h2>
      <Load state={state} emptyTitle="Refill settings abhi available nahin">
        {(s) => (
          <>
            <label className="check">
              <input type="checkbox" checked={s.reminderNamesMedicine} disabled={action.busy} onChange={(e) => toggle(e.target.checked)} />
              Name the medicine in refill reminders
            </label>
            <p className="muted small">
              {s.reminderNamesMedicine
                ? 'On: message mein dawai ka naam aata hai, e.g. "Aap ki Norvasc 5 3 din mein khatam ho jaye gi".'
                : 'Off (privacy): message sirf "aap ki dawai" kehta hai, naam nahin batata.'}
            </p>
          </>
        )}
      </Load>
      <ErrorLine error={action.error} />
    </div>
  );
}

function WalletSettingsCard() {
  const state = useApi(() => api.posSettings(), []);
  const [jazz, setJazz] = useState("");
  const [easy, setEasy] = useState("");
  const [saved, setSaved] = useState(false);
  const action = useAction();
  useEffect(() => {
    if (state.data) {
      setJazz(state.data.jazzcashNumber ?? "");
      setEasy(state.data.easypaisaNumber ?? "");
    }
  }, [state.data]);
  const save = async () => {
    setSaved(false);
    const r = await action.run(() =>
      api.updatePosSettings({ jazzcashNumber: jazz.trim() || null, easypaisaNumber: easy.trim() || null }),
    );
    if (r) {
      state.setData(() => r);
      setSaved(true);
    }
  };
  return (
    <div className="card">
      <h2>JazzCash / Easypaisa</h2>
      <p className="muted small">Yeh numbers khata reminders aur bills mein payment note ke taur par jaate hain.</p>
      <Load state={state} emptyTitle="Payment settings abhi available nahin">
        {() => (
          <>
            <label className="small">
              JazzCash number
              <input type="tel" value={jazz} placeholder="03xx-xxxxxxx" onChange={(e) => setJazz(e.target.value)} />
            </label>
            <label className="small">
              Easypaisa number
              <input type="tel" value={easy} placeholder="03xx-xxxxxxx" onChange={(e) => setEasy(e.target.value)} />
            </label>
            <div className="pad-s">
              <button className="btn primary" onClick={save} disabled={action.busy}>Save</button>
            </div>
            {saved && <p className="ok-line">✓ Save ho gaya</p>}
          </>
        )}
      </Load>
      <ErrorLine error={action.error} />
    </div>
  );
}
