import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import Today from "../src/pages/Today";

const TODAY = {
  date: "2026-12-29",
  counters: { dueToday: 3, sentToday: 0, returnedThisMonth: 21 },
  rows: [
    { reminderId: 11, customerId: 1, customerName: "Ahmed Raza", phone: "+923001234567", conditionTag: "BP", daysLeft: 3, status: "pending", messageText: "Ahmed ji…", waLink: "https://wa.me/923001234567?text=x", optedOut: false },
    { reminderId: 12, customerId: 2, customerName: "Fatima Bibi", phone: "+923211112233", condition_tag: "Sugar", daysLeft: -2, status: "pending", messageText: "…", waLink: "https://wa.me/923211112233", optedOut: false },
    { reminderId: 13, customerId: 3, customerName: "Imran Khan", phone: "+923334445566", conditionTag: "Thyroid", daysLeft: 1, status: "pending", messageText: "…", waLink: "https://wa.me/923334445566", optedOut: true },
  ],
};

function json(body: unknown, status = 200) {
  return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
}

describe("Aaj (Today) page", () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if (url.startsWith("/api/refills/today")) return json(TODAY);
      if (url === "/api/refills/reminders/11/sent" && init?.method === "POST") return json({ ok: true });
      return json({ error: "not found" }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("open", vi.fn());
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("renders counters and rows, and turns WhatsApp into Bheja after sending", async () => {
    render(<MemoryRouter><Today /></MemoryRouter>);
    expect(await screen.findByText("Ahmed Raza")).toBeTruthy();
    expect(screen.getByText("0 / 3")).toBeTruthy();
    expect(screen.getByText("21")).toBeTruthy();
    expect(screen.getByText("2 din guzar gaye").className).toContain("red");
    expect(screen.getByText("3 din").className).not.toContain("red");
    expect(screen.getByText("Sugar")).toBeTruthy(); // snake_case field was camelized

    // Opted-out customer: no WhatsApp button, shown as STOP.
    expect(screen.getAllByRole("button", { name: "WhatsApp" })).toHaveLength(2);
    expect(screen.getByText("STOP")).toBeTruthy();

    fireEvent.click(screen.getAllByRole("button", { name: "WhatsApp" })[0]);
    expect(window.open).toHaveBeenCalledWith(TODAY.rows[0].waLink, "_blank", "noopener");
    expect(await screen.findByText("Bheja")).toBeTruthy();
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith("/api/refills/reminders/11/sent", expect.objectContaining({ method: "POST" })),
    );
    expect(screen.getByText("1 / 3")).toBeTruthy();
  });

  it("shows a friendly empty state when the endpoint is missing", async () => {
    fetchMock.mockImplementation(() => json({ error: "Route GET:/api/refills/today not found" }, 404));
    render(<MemoryRouter><Today /></MemoryRouter>);
    expect(await screen.findByText("Aaj ki list abhi tayyar nahin")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Dobara try karein" })).toBeTruthy();
  });
});
