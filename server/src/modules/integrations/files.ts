import ExcelJS from "exceljs";
import { badRequest } from "../../lib/errors.js";
import { parseCsv } from "../inventory/service.js";
import { EXAMPLE_PREFIX, IMPORT_KINDS, TEMPLATE, TEMPLATE_INSTRUCTIONS, type ImportKind } from "./profiles.js";

/** A sheet or CSV file: header row + data rows with their row number in the file (header = 1). */
export interface Table { headers: string[]; rows: { row: number; cells: string[] }[] }

export type FileFormat = "xlsx" | "csv";

const isBlank = (cells: string[]) => cells.every((c) => c.trim() === "");

/** Rows whose first non-empty cell starts with EXAMPLE- are the template's sample rows. */
const isExample = (cells: string[]) => (cells.find((c) => c.trim() !== "") ?? "").trim().toUpperCase().startsWith(EXAMPLE_PREFIX);

function toTable(grid: { row: number; cells: string[] }[]): Table {
  const data = grid.filter((r) => !isBlank(r.cells));
  if (!data.length) return { headers: [], rows: [] };
  const [head, ...rest] = data;
  return { headers: head!.cells.map((h) => h.trim()), rows: rest.filter((r) => !isExample(r.cells)) };
}

export function csvTable(text: string): Table {
  // parseCsv drops blank lines, so row numbers count non-blank lines (header = 1).
  return toTable(parseCsv(text).map((cells, i) => ({ row: i + 1, cells })));
}

export function detectFormat(buf: Buffer, fileName = ""): FileFormat {
  if (buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04) return "xlsx";
  if (buf.length >= 4 && buf[0] === 0xd0 && buf[1] === 0xcf && buf[2] === 0x11 && buf[3] === 0xe0) {
    throw badRequest("old Excel .xls files are not supported: in Excel use Save As → Excel Workbook (.xlsx) or CSV");
  }
  if (/\.xlsx$/i.test(fileName)) throw badRequest("this .xlsx file is damaged or not really an Excel file; save it again as .xlsx or CSV");
  return "csv";
}

const pad = (n: number) => String(n).padStart(2, "0");

/** One Excel cell as text: dates → YYYY-MM-DD, numbers without float noise, formulas → their result. */
export function cellText(v: ExcelJS.CellValue): string {
  if (v === null || v === undefined) return "";
  if (v instanceof Date) {
    // Excel dates have no time zone; exceljs reads them as UTC.
    return Number.isNaN(v.getTime()) ? "" : `${v.getUTCFullYear()}-${pad(v.getUTCMonth() + 1)}-${pad(v.getUTCDate())}`;
  }
  if (typeof v === "number") return Number.isInteger(v) ? String(v) : String(Number(v.toPrecision(12)));
  if (typeof v === "string") return v;
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  if (typeof v === "object") {
    if ("richText" in v && Array.isArray(v.richText)) return v.richText.map((t) => t.text).join("");
    if ("result" in v) return cellText((v as { result?: ExcelJS.CellValue }).result ?? null);
    if ("text" in v) return String((v as { text: unknown }).text ?? "");
    if ("error" in v) return "";
  }
  return String(v);
}

export interface SheetTable { name: string; table: Table }

export async function readWorkbook(buf: Buffer): Promise<SheetTable[]> {
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(buf as unknown as ArrayBuffer);
  } catch {
    throw badRequest("could not read this Excel file; save it again as .xlsx (or CSV) and retry");
  }
  return wb.worksheets.map((ws) => {
    const grid: { row: number; cells: string[] }[] = [];
    const width = ws.columnCount;
    ws.eachRow({ includeEmpty: false }, (row, n) => {
      const cells: string[] = [];
      for (let c = 1; c <= width; c++) cells.push(cellText(row.getCell(c).value).trim());
      grid.push({ row: n, cells });
    });
    return { name: ws.name, table: toTable(grid) };
  });
}

/** Sheet name → kind ("Sales", "sales ", "Stock", "Customers", "customer", ...). */
export function kindForSheet(name: string): ImportKind | null {
  const n = name.toLowerCase().replace(/[^a-z]/g, "");
  if (n === "sales" || n === "sale") return "sales";
  if (n === "customers" || n === "customer") return "customers";
  if (n === "stock" || n === "inventory") return "stock";
  return null;
}

// ---------------------------------------------------------------------------------------------
// Template downloads
// ---------------------------------------------------------------------------------------------

const csvCell = (s: string) => (/[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

export function templateCsv(kind: ImportKind): string {
  const t = TEMPLATE[kind];
  return [t.columns.map((c) => c.header), t.example].map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

export async function templateWorkbook(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "AI Medical Store";
  const info = wb.addWorksheet("Instructions");
  info.getColumn(1).width = 120;
  TEMPLATE_INSTRUCTIONS.forEach((line, i) => {
    const cell = info.getCell(i + 1, 1);
    cell.value = line;
    if (i === 0 || line === "English" || line === "Roman Urdu") cell.font = { bold: true, size: i === 0 ? 14 : 12 };
  });
  for (const kind of IMPORT_KINDS) {
    const t = TEMPLATE[kind];
    const ws = wb.addWorksheet(t.sheet, { views: [{ state: "frozen", ySplit: 1 }] });
    t.columns.forEach((c, i) => {
      const col = ws.getColumn(i + 1);
      col.width = Math.max(12, c.header.length + 4);
      // Text columns keep leading zeros (phones, codes) and stop Excel turning dates into its own format.
      if (c.text) col.numFmt = "@";
      const h = ws.getCell(1, i + 1);
      h.value = c.header;
      h.font = { bold: true };
      h.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE0F2F1" } };
      if (c.note) h.note = c.note;
    });
    const ex = ws.getRow(2);
    t.example.forEach((v, i) => {
      const cell = ex.getCell(i + 1);
      cell.value = v;
      cell.font = { italic: true, color: { argb: "FF888888" } };
    });
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}
