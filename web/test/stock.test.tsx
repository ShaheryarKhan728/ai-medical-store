import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import Stock from "../src/pages/Stock";

function json(body: unknown, status = 200) {
  return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
}

const REORDER = [{ medicineId: 17, brandName: "ORS Sachet", salt: "Oral rehydration salts", stockUnits: 20, reorderLevel: 20, suggestedBoxes: 1, suggestedUnits: 20 }];

describe("Stock → Reorder", () => {
  let urls: string[];
  beforeEach(() => {
    urls = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) => {
        urls.push(url);
        if (url === "/api/inventory/reorder") return json(REORDER);
        if (url === "/api/inventory/suppliers") return json([{ id: 1, name: "Muller & Phipps", phone: "+924235700000" }]);
        if (url.startsWith("/api/inventory/reorder/whatsapp")) {
          if (!/supplierId=\d+/.test(url)) return json({ error: "supplierId required" }, 400);
          return json({ supplierId: 1, supplierName: "Muller & Phipps", to: "+924235700000", text: "Assalam o Alaikum", link: "https://wa.me/924235700000?text=x", items: REORDER });
        }
        if (url.startsWith("/api/reports/summary")) return json({ outOfStockDemand: [] });
        return json({ error: "not found" }, 404);
      }),
    );
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("asks for the WhatsApp message only once a distributor is chosen", async () => {
    render(<MemoryRouter initialEntries={["/stock?tab=reorder"]}><Stock /></MemoryRouter>);
    expect(await screen.findByText("ORS Sachet")).toBeTruthy();
    expect(screen.getByText(/Distributor chunein/)).toBeTruthy();
    expect(urls.some((u) => u.startsWith("/api/inventory/reorder/whatsapp"))).toBe(false);

    await screen.findByRole("option", { name: "Muller & Phipps" });
    fireEvent.change(screen.getByLabelText("Supplier"), { target: { value: "1" } });
    const link = await screen.findByRole("link", { name: /Distributor ko WhatsApp \(Muller & Phipps\)/ });
    expect(link.getAttribute("href")).toBe("https://wa.me/924235700000?text=x");
    expect(urls).toContain("/api/inventory/reorder/whatsapp?supplierId=1");
  });
});
