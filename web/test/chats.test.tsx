import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import Chats from "../src/pages/Chats";

function json(body: unknown, status = 200) {
  return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
}

describe("Chats page", () => {
  let messages: { id: number; direction: string; kind: string; body: string; createdAt: string }[];
  beforeEach(() => {
    messages = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init?: RequestInit) => {
        if (url === "/api/whatsapp/conversations") return json([{ phone: "+923001234567", customerName: "Ahmed Raza", lastAt: "2026-12-29T10:00:00Z" }]);
        if (url.startsWith("/api/whatsapp/conversations/")) return json({ phone: "+923001234567", messages });
        if (url === "/api/whatsapp/simulate" && init?.method === "POST") {
          const { text } = JSON.parse(String(init.body));
          const reply = `bot: ${text}`;
          messages.push({ id: messages.length + 1, direction: "in", kind: "text", body: text, createdAt: "2026-12-29T10:00:00Z" });
          messages.push({ id: messages.length + 1, direction: "out", kind: "text", body: reply, createdAt: "2026-12-29T10:00:00Z" });
          return json({ replies: [reply] });
        }
        return json({ error: "not found" }, 404);
      }),
    );
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("the open thread shows every new simulator message, not only the first", async () => {
    render(<MemoryRouter><Chats /></MemoryRouter>);
    const input = screen.getByLabelText("Simulator message");
    for (const text of ["Assalam o alaikum", "Panadol 2 patte"]) {
      fireEvent.change(input, { target: { value: text } });
      fireEvent.click(screen.getByRole("button", { name: "Bhejein" }));
      // Twice: once in the simulator log, once in the thread fetched from the server.
      await waitFor(() => expect(screen.getAllByText(`bot: ${text}`)).toHaveLength(2));
    }
  });
});
