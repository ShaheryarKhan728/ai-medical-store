/**
 * Messaging adapter contract. Implementations:
 *  - clickToChat (default): returns a wa.me link; staff taps send. Zero API cost.
 *  - simulator: records messages in memory (tests, demo).
 *  - cloudApi: Meta WhatsApp Cloud API (M4, enabled by WA_* env vars).
 */
export interface OutboundMessage {
  to: string; // E.164
  text: string;
}
export interface SendResult {
  delivered: boolean; // true if actually sent by the system; false if staff must tap the link
  link?: string; // wa.me click-to-chat link
  providerId?: string;
}
export interface MessagingAdapter {
  name: "click_to_chat" | "simulator" | "cloud_api";
  send(msg: OutboundMessage): Promise<SendResult>;
}

export function clickToChatLink(to: string, text: string): string {
  return `https://wa.me/${to.replace(/\D/g, "")}?text=${encodeURIComponent(text)}`;
}

export const clickToChat: MessagingAdapter = {
  name: "click_to_chat",
  async send({ to, text }) {
    return { delivered: false, link: clickToChatLink(to, text) };
  },
};

export class SimulatorAdapter implements MessagingAdapter {
  name = "simulator" as const;
  outbox: OutboundMessage[] = [];
  async send(msg: OutboundMessage): Promise<SendResult> {
    this.outbox.push(msg);
    return { delivered: true, providerId: `sim-${this.outbox.length}`, link: clickToChatLink(msg.to, msg.text) };
  }
}
