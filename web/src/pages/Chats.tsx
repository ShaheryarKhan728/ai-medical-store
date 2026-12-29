import { useEffect, useRef, useState } from "react";
import { api, type Conversation } from "../api";
import { timePK } from "../format";
import { Empty, ErrorLine, Load, useAction, useApi } from "../ui";

/** Keep a chat box scrolled to the newest message (like WhatsApp). */
function useScrollToEnd<T extends HTMLElement>(dep: unknown) {
  const ref = useRef<T>(null);
  useEffect(() => {
    const el = ref.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [dep]);
  return ref;
}

const phoneOf = (c: Conversation) => c.phone ?? c.customerPhone ?? "";

function fileToBase64(f: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ""));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(f);
  });
}

export default function Chats() {
  const convs = useApi(() => api.conversations(), []);
  const [phone, setPhone] = useState<string | null>(null);
  // Bumped after every simulator message so the open thread re-fetches (same phone = same Thread instance).
  const [sent, setSent] = useState(0);
  return (
    <section>
      <header className="page-head">
        <h1>Chats</h1>
        <button className="btn" onClick={convs.reload}>Refresh</button>
      </header>
      <div className="grid-3">
        <div className="card">
          <h2>Conversations</h2>
          <Load state={convs} emptyTitle="WhatsApp chats abhi available nahin">
            {(list) =>
              list.length === 0 ? (
                <Empty title="Koi chat nahin">Neeche simulator se message bhej kar dekhein.</Empty>
              ) : (
                <ul className="rows compact">
                  {list.map((c) => (
                    <li key={phoneOf(c)} className={`row clickable ${phone === phoneOf(c) ? "selected" : ""}`} onClick={() => setPhone(phoneOf(c))}>
                      <div className="row-main">
                        <div className="row-title">{c.customerName ?? c.name ?? phoneOf(c)}</div>
                        <div className="row-sub muted ellipsis">{c.lastMessage ?? c.lastBody ?? ""}</div>
                      </div>
                      <span className="muted small">{timePK(c.lastAt)}</span>
                    </li>
                  ))}
                </ul>
              )
            }
          </Load>
        </div>
        <div className="card">{phone ? <Thread key={phone} phone={phone} tick={sent} /> : <p className="muted">Chat chunein.</p>}</div>
        <Simulator
          onSent={(p) => {
            convs.reload();
            setPhone(p);
            setSent((n) => n + 1);
          }}
        />
      </div>
    </section>
  );
}

function Thread({ phone, tick = 0 }: { phone: string; tick?: number }) {
  const msgs = useApi(() => api.conversation(phone), [phone, tick]);
  const end = useScrollToEnd<HTMLDivElement>(msgs.data);
  return (
    <>
      <h2>{phone}</h2>
      <Load state={msgs} emptyTitle="Messages abhi available nahin">
        {(list) =>
          list.length === 0 ? (
            <p className="muted">Koi message nahin</p>
          ) : (
            <div className="chat" ref={end} role="log" aria-label="Conversation">
              {list.map((m) => (
                <div key={m.id} className={`bubble ${m.direction}`}>
                  {m.kind === "image" && m.mediaUrl ? <img src={m.mediaUrl} alt="Attachment" className="chat-img" /> : null}
                  {m.kind === "image" && !m.mediaUrl ? <i>[photo]</i> : null}
                  {m.body && <div className="pre-wrap">{m.body}</div>}
                  <div className="bubble-time">{timePK(m.createdAt)}</div>
                </div>
              ))}
            </div>
          )
        }
      </Load>
    </>
  );
}

function Simulator({ onSent }: { onSent: (phone: string) => void }) {
  const [from, setFrom] = useState("+923001234567");
  const [text, setText] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [log, setLog] = useState<{ who: "me" | "bot"; text: string }[]>([]);
  const simEnd = useScrollToEnd<HTMLDivElement>(log.length);
  const [fileKey, setFileKey] = useState(0); // remount the file input so the sent photo's name clears
  const action = useAction();
  const send = async () => {
    if (!text.trim() && !file) return;
    const imageBase64 = file ? await fileToBase64(file) : undefined;
    const mine = text.trim() || "[photo]";
    const r = await action.run(() => api.simulate({ from, text: text.trim() || undefined, imageBase64, mediaType: file?.type || undefined }));
    if (r) {
      setLog((l) => [...l, { who: "me", text: mine }, ...(r.replies ?? []).map((t) => ({ who: "bot" as const, text: t }))]);
      setText("");
      setFile(null);
      setFileKey((k) => k + 1);
      onSent(from);
    }
  };
  return (
    <div className="card">
      <h2>WhatsApp simulator</h2>
      <p className="muted small">Demo: customer ban kar bot ko message bhejein (e.g. "Panadol 2 patte", "haan", "STOP").</p>
      <input type="tel" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From phone" />
      <div className="chat sim" ref={simEnd} role="log" aria-label="Customer chat">
        {log.map((m, i) => (
          <div key={i} className={`bubble ${m.who === "me" ? "in" : "out"}`}>
            <div className="pre-wrap">{m.text}</div>
          </div>
        ))}
      </div>
      <div className="form-row">
        <input
          value={text}
          placeholder="Message likhein…"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && send()}
          aria-label="Simulator message"
        />
        <button className="btn wa" onClick={send} disabled={action.busy}>Bhejein</button>
      </div>
      <input key={fileKey} type="file" accept="image/*" onChange={(e) => setFile(e.target.files?.[0] ?? null)} aria-label="Prescription photo" />
      <ErrorLine error={action.error} />
    </div>
  );
}
