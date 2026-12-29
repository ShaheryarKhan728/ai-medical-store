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
  // /chats?view=customer: only the customer's phone, full height (for demos and showing store owners).
  if (new URLSearchParams(window.location.search).get("view") === "customer") {
    return (
      <section className="wa-customer-only">
        <Simulator onSent={() => undefined} />
      </section>
    );
  }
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

function nowPK(): string {
  return new Intl.DateTimeFormat("en-PK", { timeZone: "Asia/Karachi", hour: "numeric", minute: "2-digit" }).format(new Date());
}

type SimMsg = { who: "me" | "bot"; text: string; at: string; image?: string };

/**
 * Customer-side simulator, drawn like the customer's WhatsApp on a phone. It is a demo tool only:
 * real customers use their own WhatsApp; messages here go to the same bot as the Cloud API webhook.
 */
function Simulator({ onSent }: { onSent: (phone: string) => void }) {
  const [from, setFrom] = useState("+923001234567");
  const [text, setText] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [log, setLog] = useState<SimMsg[]>([]);
  const simEnd = useScrollToEnd<HTMLDivElement>(log.length);
  const [fileKey, setFileKey] = useState(0); // remount the file input so the sent photo's name clears
  const fileInput = useRef<HTMLInputElement>(null);
  const store = useApi(() => api.store(), []);
  const storeName = store.data?.name ?? "Medical Store";
  const action = useAction();
  const send = async () => {
    if (!text.trim() && !file) return;
    const imageBase64 = file ? await fileToBase64(file) : undefined;
    const mine: SimMsg = {
      who: "me", text: text.trim(), at: nowPK(),
      image: file && imageBase64 ? `data:${file.type};base64,${imageBase64}` : undefined,
    };
    setLog((l) => [...l, mine]);
    setText("");
    const r = await action.run(() => api.simulate({ from, text: mine.text || undefined, imageBase64, mediaType: file?.type || undefined }));
    setFile(null);
    setFileKey((k) => k + 1);
    if (r) {
      setLog((l) => [...l, ...(r.replies ?? []).map((t) => ({ who: "bot" as const, text: t, at: nowPK() }))]);
      onSent(from);
    }
  };
  return (
    <div className="card wa-sim-card">
      <div className="wa-sim-top">
        <img src="/whatsapp-logo.svg" alt="" className="wa-logo" />
        <div>
          <h2>Customer ka WhatsApp</h2>
          <p className="muted small">Demo simulator: customer ban kar message bhejein (e.g. "Panadol 2 patte", "haan", "STOP").</p>
        </div>
      </div>
      <label className="small muted">
        Customer number <input type="tel" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From phone" />
      </label>
      <div className="wa-phone">
        <div className="wa-status"><span>{nowPK()}</span><span>▂▄▆ 4G ▮</span></div>
        <div className="wa-header">
          <span className="wa-back" aria-hidden>←</span>
          <span className="wa-avatar" aria-hidden>{storeName.split(/\s+/).map((w) => w[0]).slice(0, 2).join("")}</span>
          <div className="wa-title">
            <b>{storeName}</b>
            <span>{action.busy ? "typing…" : "online"}</span>
          </div>
          <span className="wa-icons" aria-hidden>📞 ⋮</span>
        </div>
        <div className="wa-wall" ref={simEnd} role="log" aria-label="Customer chat">
          <div className="wa-day">Aaj</div>
          <div className="wa-sys">🔒 Business account · messages go to {storeName}</div>
          {log.map((m, i) => (
            <div key={i} className={`wa-bubble ${m.who === "me" ? "mine" : "theirs"}`}>
              {m.image && <img src={m.image} alt="Prescription photo sent" className="wa-photo" />}
              {m.text && <div className="pre-wrap">{m.text}</div>}
              <div className="wa-meta">
                {m.at}
                {m.who === "me" && <span className="wa-ticks" aria-label="read">✓✓</span>}
              </div>
            </div>
          ))}
        </div>
        <div className="wa-input">
          <button type="button" className="wa-clip" onClick={() => fileInput.current?.click()} aria-label="Attach photo" title="Nuskhe ki photo">
            📎
          </button>
          <input
            value={text}
            placeholder={file ? `📷 ${file.name}` : "Message"}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && send()}
            aria-label="Simulator message"
          />
          <button className="wa-send" onClick={send} disabled={action.busy} aria-label="Bhejein">➤</button>
        </div>
        <span className="wa-demo-tag">Demo simulator</span>
      </div>
      <input
        key={fileKey}
        ref={fileInput}
        className="wa-file"
        type="file"
        accept="image/*"
        onChange={(e) => setFile(e.target.files?.[0] ?? null)}
        aria-label="Prescription photo"
      />
      <ErrorLine error={action.error} />
    </div>
  );
}
