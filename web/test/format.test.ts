import { describe, expect, it } from "vitest";
import {
  datePK, dateTimePK, daysLeftLabel, formatDate, formatPercent, formatRs, isUrgent, rupeesToPaisa, stockLabel, timePK, todayPK, toUnits, waMeLink,
} from "../src/format";

describe("formatRs", () => {
  it("formats paisa as rupees with thousands separators", () => {
    expect(formatRs(123400)).toBe("Rs 1,234");
    expect(formatRs(0)).toBe("Rs 0");
    expect(formatRs(250)).toBe("Rs 2.50");
    expect(formatRs(123456789)).toBe("Rs 1,234,567.89");
    expect(formatRs(-5000)).toBe("-Rs 50");
    expect(formatRs(undefined)).toBe("Rs 0");
  });
  it("parses typed rupees into paisa", () => {
    expect(rupeesToPaisa("12.5")).toBe(1250);
    expect(rupeesToPaisa("1,250")).toBe(125000);
    expect(Number.isNaN(rupeesToPaisa("abc"))).toBe(true);
  });
});

describe("days left", () => {
  it("uses Roman Urdu labels and shows overdue as 'guzar gaye'", () => {
    expect(daysLeftLabel(3)).toBe("3 din");
    expect(daysLeftLabel(1)).toBe("1 din");
    expect(daysLeftLabel(0)).toBe("Aaj");
    expect(daysLeftLabel(-2)).toBe("2 din guzar gaye");
  });
  it("is urgent at one day or less", () => {
    expect(isUrgent(1)).toBe(true);
    expect(isUrgent(-2)).toBe(true);
    expect(isUrgent(3)).toBe(false);
  });
});

describe("units and misc", () => {
  const norvasc = { unitsPerStrip: 10, stripsPerBox: 2 };
  it("converts goli/patta/dabba to units", () => {
    expect(toUnits(3, "unit", norvasc)).toBe(3);
    expect(toUnits(2, "strip", norvasc)).toBe(20);
    expect(toUnits(1, "box", norvasc)).toBe(20);
  });
  it("labels stock in strips and loose tablets", () => {
    expect(stockLabel(34, 10)).toBe("3 patte + 4 goli");
    expect(stockLabel(30, 10)).toBe("3 patte");
    expect(stockLabel(5, 10)).toBe("5 goli");
    expect(stockLabel(15, 1)).toBe("15");
  });
  it("formats dates, percents, wa.me links and Karachi today", () => {
    expect(formatDate("2027-01-20")).toBe("20 Jan 27");
    expect(formatDate(null)).toBe("–");
    expect(formatPercent(0.375)).toBe("37.5%");
    expect(formatPercent(42)).toBe("42%");
    expect(waMeLink("+923001234567", "Salam ji")).toBe("https://wa.me/923001234567?text=Salam%20ji");
    // 20:30 UTC on 29 Dec is already 30 Dec in Pakistan (UTC+5).
    expect(todayPK(new Date("2026-12-29T20:30:00Z"))).toBe("2026-12-30");
  });
});

describe("server timestamps in Asia/Karachi", () => {
  it("shows UTC timestamps as Karachi date and time (UTC+5)", () => {
    expect(dateTimePK("2026-12-29T19:36:00.000Z")).toBe("2026-12-30 00:36");
    expect(datePK("2026-12-29T19:36:00.000Z")).toBe("2026-12-30");
    expect(timePK("2026-12-29T04:05:00Z")).toBe("09:05");
    // SQLite datetime('now') has no zone but is UTC too.
    expect(dateTimePK("2026-12-29 19:36:00")).toBe("2026-12-30 00:36");
    expect(datePK("2027-01-20")).toBe("2027-01-20");
    expect(datePK(undefined)).toBeUndefined();
    expect(timePK(null)).toBe("");
  });
});
