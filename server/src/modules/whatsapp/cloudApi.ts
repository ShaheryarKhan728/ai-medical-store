/**
 * Meta WhatsApp Cloud API: outbound adapter, webhook verification and inbound payload parsing.
 * Enabled when WA_TOKEN and WA_PHONE_NUMBER_ID are set. Tests inject a fake `fetch`.
 */
import type { MessagingAdapter, OutboundMessage, SendResult } from "../../lib/messaging.js";
import { clickToChatLink } from "../../lib/messaging.js";
import type { RxImage, RxMediaType } from "./rx.js";

export const GRAPH_VERSION = "v21.0";
type FetchFn = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{
  ok: boolean; status: number; json(): Promise<unknown>; text(): Promise<string>;
}>;

export interface ReplyButton { id: string; title: string }

/** Adapters that can send WhatsApp interactive reply buttons (max 3, titles ≤ 20 chars). */
export interface InteractiveMessaging {
  sendButtons(to: string, body: string, buttons: ReplyButton[]): Promise<SendResult>;
}
export function supportsButtons(m: MessagingAdapter): m is MessagingAdapter & InteractiveMessaging {
  return typeof (m as Partial<InteractiveMessaging>).sendButtons === "function";
}

export interface CloudApiConfig { phoneNumberId: string; token: string; fetch?: FetchFn; graphVersion?: string }

export class CloudApiAdapter implements MessagingAdapter, InteractiveMessaging {
  name = "cloud_api" as const;
  private fetchFn: FetchFn;
  constructor(private cfg: CloudApiConfig) {
    this.fetchFn = cfg.fetch ?? (globalThis.fetch as unknown as FetchFn);
  }

  get url(): string {
    return `https://graph.facebook.com/${this.cfg.graphVersion ?? GRAPH_VERSION}/${this.cfg.phoneNumberId}/messages`;
  }

  private async post(payload: Record<string, unknown>, to: string, fallbackText: string): Promise<SendResult> {
    const res = await this.fetchFn(this.url, {
      method: "POST",
      headers: { Authorization: `Bearer ${this.cfg.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", recipient_type: "individual", to: to.replace(/\D/g, ""), ...payload }),
    });
    if (!res.ok) {
      // Not delivered (e.g. outside the 24h window): hand staff a click-to-chat link instead.
      return { delivered: false, link: clickToChatLink(to, fallbackText) };
    }
    const json = (await res.json()) as { messages?: { id: string }[] };
    return { delivered: true, providerId: json.messages?.[0]?.id };
  }

  send({ to, text }: OutboundMessage): Promise<SendResult> {
    return this.post({ type: "text", text: { preview_url: false, body: text } }, to, text);
  }

  sendButtons(to: string, body: string, buttons: ReplyButton[]): Promise<SendResult> {
    return this.post({
      type: "interactive",
      interactive: {
        type: "button",
        body: { text: body },
        action: { buttons: buttons.slice(0, 3).map((b) => ({ type: "reply", reply: { id: b.id, title: b.title.slice(0, 20) } })) },
      },
    }, to, body);
  }
}

/** GET webhook verification. Returns the challenge to echo, or null (respond 403). */
export function verifyWebhook(query: Record<string, string | undefined>, verifyToken: string | undefined): string | null {
  if (!verifyToken) return null;
  if (query["hub.mode"] === "subscribe" && query["hub.verify_token"] === verifyToken && query["hub.challenge"]) {
    return query["hub.challenge"];
  }
  return null;
}

export interface InboundMessage {
  /** E.164 */
  from: string;
  providerId?: string;
  kind: "text" | "image";
  text?: string;
  /** Cloud API media id, or a data: URI from the simulator. */
  mediaId?: string;
  mediaType?: string;
  /** Simulator only: the image itself. */
  image?: RxImage;
  profileName?: string;
}

interface WebhookBody {
  entry?: { changes?: { value?: {
    contacts?: { wa_id: string; profile?: { name?: string } }[];
    messages?: {
      from: string; id: string; type: string;
      text?: { body: string };
      image?: { id: string; mime_type?: string; caption?: string };
      interactive?: { type: string; button_reply?: { id: string; title: string }; list_reply?: { id: string; title: string } };
      button?: { text: string; payload?: string };
    }[];
  } }[] }[];
}

/** Turn a Cloud API webhook body into inbound messages. Status updates and unsupported types are skipped. */
export function parseWebhook(body: unknown): InboundMessage[] {
  const out: InboundMessage[] = [];
  for (const entry of (body as WebhookBody)?.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const v = change.value;
      const names = new Map((v?.contacts ?? []).map((c) => [c.wa_id, c.profile?.name]));
      for (const m of v?.messages ?? []) {
        const base = { from: "+" + m.from.replace(/\D/g, ""), providerId: m.id, profileName: names.get(m.from) };
        if (m.type === "text" && m.text) out.push({ ...base, kind: "text", text: m.text.body });
        else if (m.type === "image" && m.image) {
          out.push({ ...base, kind: "image", mediaId: m.image.id, mediaType: m.image.mime_type, text: m.image.caption });
        } else if (m.type === "interactive" && m.interactive) {
          const r = m.interactive.button_reply ?? m.interactive.list_reply;
          if (r) out.push({ ...base, kind: "text", text: r.id });
        } else if (m.type === "button" && m.button) {
          out.push({ ...base, kind: "text", text: m.button.payload ?? m.button.text });
        }
      }
    }
  }
  return out;
}

/** Downloads inbound media (prescription photos). */
export interface MediaFetcher {
  fetch(mediaId: string): Promise<RxImage>;
}

/**
 * TODO: implement Cloud API media download: GET https://graph.facebook.com/v21.0/{media-id} with the
 * Bearer token → { url, mime_type }, then GET that url with the same token → bytes → base64.
 * Until then image orders from the Cloud API go to the pharmacist without AI reading.
 */
export class CloudMediaFetcherStub implements MediaFetcher {
  async fetch(mediaId: string): Promise<RxImage> {
    throw new Error(`media download not implemented (media ${mediaId})`);
  }
}

export function cloudAdapterFromEnv(env: NodeJS.ProcessEnv = process.env): CloudApiAdapter | undefined {
  if (!env.WA_TOKEN || !env.WA_PHONE_NUMBER_ID) return undefined;
  return new CloudApiAdapter({ token: env.WA_TOKEN, phoneNumberId: env.WA_PHONE_NUMBER_ID });
}

export type { RxMediaType };
