import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import Integrations from "../src/pages/Integrations";

function json(body: unknown, status = 200) {
  return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
}

const PRESET = { posSystem: "generic", label: "AI Medical Store template (recommended)", verified: true, note: "Our template." };
const SOURCE = { id: 1, name: "Counter PC", posSystem: "generic", mapping: {}, preset: PRESET, createdAt: "2026-12-29T04:00:00Z", lastSyncAt: null };

const PREVIEW = {
  sourceId: 1, fileName: "dec.xlsx", format: "xlsx", preview: true,
  sheets: [{
    sheet: "Sales", kind: "sales", ok: true,
    preview: {
      sourceId: 1, kind: "sales", preset: PRESET, headers: ["Invoice No", "Item Name", "Qty"],
      mapping: { invoice_no: "Invoice No", item_name: "Item Name", qty: "Qty", date: null },
      unmappedHeaders: ["Notes"], missingRequired: [], requiredFields: [], totalRows: 2, posMode: "external",
      rows: [
        { row: 2, ok: true, record: { invoiceNo: "INV-501", itemName: "Norvasc 5", qty: 3, unit: "strip", lineTotal: 105000 }, match: { medicineId: 4, brandName: "Norvasc 5", how: "name" } },
        { row: 3, ok: false, error: "qty '-1' must be a positive whole number" },
      ],
    },
  }],
};
const IMPORTED = {
  ...PREVIEW, preview: false,
  sheets: [{ sheet: "Sales", kind: "sales", ok: true, result: { runId: 7, kind: "sales", rows: 2, created: 1, updated: 0, skipped: 0,
    errors: [{ row: 3, error: "qty '-1' must be a positive whole number" }], details: { unmatchedLines: 1, refillPlansUpdated: 1 } } }],
};
const RUN = { id: 7, sourceId: 1, kind: "sales", via: "upload", rows: 2, created: 1, updated: 0, skipped: 0,
  errors: [{ row: 3, error: "qty '-1' must be a positive whole number" }], createdAt: "2026-12-29T04:00:00Z" };
const UNMATCHED = [{ id: 5, sourceId: 1, sourceName: "Counter PC", externalCode: "IC-UNK", rawName: "Dawa-e-Khas 10", seenCount: 2,
  resolved: false, medicineId: null, brandName: null, suggestions: [{ medicineId: 1, brandName: "Panadol", salt: "Paracetamol 500mg" }] }];

describe("POS link page", () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let uploads: FormData[];
  let mode: string;
  let sources: unknown[];
  let runs: unknown[];
  beforeEach(() => {
    uploads = [];
    mode = "builtin";
    sources = [SOURCE];
    runs = [];
    fetchMock = vi.fn((url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (url === "/api/integrations/mode" && method === "GET") return json({ posMode: mode });
      if (url === "/api/integrations/mode" && method === "PATCH") {
        mode = JSON.parse(String(init!.body)).posMode;
        return json({ posMode: mode });
      }
      if (url === "/api/integrations/profiles") return json([PRESET, { posSystem: "pharnix", label: "PharNix export (example, unverified)", verified: false, note: "" }]);
      if (url === "/api/integrations/sources" && method === "GET") return json(sources);
      if (url === "/api/integrations/sources" && method === "POST") {
        const body = JSON.parse(String(init!.body));
        return json({ ...SOURCE, id: 2, name: body.name, posSystem: body.posSystem, apiKey: "ams_secretKEY123" }, 201);
      }
      if (url === "/api/integrations/sources/1/upload") {
        const fd = init!.body as FormData;
        uploads.push(fd);
        if (fd.get("preview") === "1") return json(PREVIEW);
        runs = [RUN];
        return json(IMPORTED);
      }
      if (url.startsWith("/api/integrations/sources/") && url.endsWith("/runs")) return json(runs);
      if (url === "/api/integrations/unmatched") return json(UNMATCHED);
      if (url === "/api/integrations/unmatched/5/resolve") return json({ id: 5, medicineId: 1, brandName: "Panadol", externalIdSet: true });
      return json({ error: "not found" }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  const renderPage = () => render(<MemoryRouter><Integrations /></MemoryRouter>);

  it("has the template link and toggles store mode", async () => {
    renderPage();
    expect(screen.getByRole("link", { name: "Template download karein" }).getAttribute("href")).toBe("/api/integrations/template.xlsx");
    const ext = await screen.findByRole("button", { name: "Bahar ka POS" });
    expect(screen.getByRole("button", { name: "Hamara POS" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(ext);
    await waitFor(() => expect(screen.getByRole("button", { name: "Bahar ka POS" }).getAttribute("aria-pressed")).toBe("true"));
    expect(fetchMock).toHaveBeenCalledWith("/api/integrations/mode", expect.objectContaining({ method: "PATCH", body: JSON.stringify({ posMode: "external" }) }));
  });

  it("creates a source and shows its API key once with a copy button", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    renderPage();
    await screen.findByRole("option", { name: /PharNix export/ });
    fireEvent.change(screen.getByLabelText("Source name"), { target: { value: "Back office" } });
    fireEvent.change(screen.getByLabelText("POS system"), { target: { value: "pharnix" } });
    fireEvent.click(screen.getByRole("button", { name: "Source banayein" }));
    expect((await screen.findByTestId("api-key")).textContent).toBe("ams_secretKEY123");
    expect(JSON.parse(String(fetchMock.mock.calls.find((c) => c[0] === "/api/integrations/sources" && c[1]?.method === "POST")![1].body)))
      .toEqual({ name: "Back office", posSystem: "pharnix" });
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("ams_secretKEY123"));
    expect(await screen.findByRole("button", { name: "Copy ho gayi ✓" })).toBeTruthy();
  });

  it("uploads a file: preview first (columns + rows), then import, then history", async () => {
    renderPage();
    const input = await screen.findByLabelText("Excel or CSV file");
    const importBtn = screen.getByRole("button", { name: "Import karein" });
    expect((importBtn as HTMLButtonElement).disabled).toBe(true);
    const file = new File(["PK fake"], "dec.xlsx", { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
    fireEvent.change(input, { target: { files: [file] } });
    fireEvent.click(screen.getByLabelText(/Poori stock list/));
    fireEvent.click(screen.getByRole("button", { name: "Preview dekhein" }));
    expect(await screen.findByText("invoice_no")).toBeTruthy(); // field names shown in our snake_case
    expect(screen.getByText("Invoice No")).toBeTruthy();
    expect(screen.getByText(/INV-501 · Norvasc 5 · 3 strip · Rs 1,050/)).toBeTruthy();
    expect(screen.getByText("qty '-1' must be a positive whole number")).toBeTruthy();
    expect(screen.getByText(/Ignore hon ge: Notes/)).toBeTruthy();
    expect(uploads[0]!.get("preview")).toBe("1");
    expect(uploads[0]!.get("full")).toBe("1");
    expect((uploads[0]!.get("file") as File).name).toBe("dec.xlsx");

    fireEvent.click(screen.getByRole("button", { name: "Import karein" }));
    expect(await screen.findByText(/1 naye · 0 update · 0 pehle se the \(2 rows\)/)).toBeTruthy();
    expect(uploads[1]!.get("preview")).toBeNull();
    expect(screen.getByText(/1 lines ki dawai nahin mili/)).toBeTruthy();
    // history reloads after the import
    expect(await screen.findByText("1 errors")).toBeTruthy();
  });

  it("resolves an unmatched item from a suggestion", async () => {
    renderPage();
    const item = (await screen.findByText("Dawa-e-Khas 10")).closest("li")!;
    expect(within(item).getByText(/code IC-UNK/)).toBeTruthy();
    fireEvent.click(within(item).getByRole("button", { name: /Panadol/ }));
    await waitFor(() => expect(screen.queryByText("Dawa-e-Khas 10")).toBeNull());
    expect(fetchMock).toHaveBeenCalledWith("/api/integrations/unmatched/5/resolve", expect.objectContaining({ method: "POST", body: JSON.stringify({ medicineId: 1 }) }));
    expect(screen.getByText("Sab items match ho gaye ✓")).toBeTruthy();
  });

  it("asks to create a source when there is none", async () => {
    sources = [];
    renderPage();
    expect(await screen.findByText("Pehle aik source banayein")).toBeTruthy();
  });
});
