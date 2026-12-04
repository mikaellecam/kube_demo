import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { readDateCell } from "./dates";
import { FRENCH_PHONE_RE, normalizePhone, phoneKey, samePhone } from "./phone";
import { parseWorkbook, ROW_KEY } from "./workbook";

/** A real .xlsx buffer, so the tests exercise the actual read path. */
function workbook(sheets: Record<string, unknown[][]>): Buffer {
  const wb = XLSX.utils.book_new();
  for (const [name, rows] of Object.entries(sheets)) {
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows, { cellDates: true }), name);
  }
  return XLSX.write(wb, { type: "buffer", bookType: "xlsx", cellDates: true }) as Buffer;
}

describe("readDateCell", () => {
  /**
   * The regression this whole module exists for.
   *
   * SheetJS builds a date cell at LOCAL midnight, so `05/09/2026` in Europe/Paris
   * is `2026-09-04T22:00:00.000Z`. The `cell()` helper renders dates with
   * `toISOString().slice(0, 10)`, which reports 2026-09-04. One day early, for
   * every row, with nothing on screen to say so. A cotisation's date picks its
   * treasury batch and its dated ledger line, so that is an accounting error.
   */
  it("reads a real spreadsheet date as the day the spreadsheet shows", () => {
    const buf = workbook({
      Feuille1: [
        ["Date", "Nom", "Prenom"],
        [new Date(2026, 8, 5), "PETEIL", "Nils"],
      ],
    });
    const [sheet] = parseWorkbook(buf);
    expect(readDateCell(sheet.rawRows[0]["Date"])).toBe("2026-09-05");
  });

  it("does not drift for a date that is local-midnight behind UTC", () => {
    // Constructed the way SheetJS does it, which is what made the bug invisible.
    expect(readDateCell(new Date(2026, 0, 1))).toBe("2026-01-01");
    expect(readDateCell(new Date(2026, 11, 31))).toBe("2026-12-31");
  });

  it("reads an Excel serial with no timezone at all", () => {
    expect(readDateCell(46270)).toBe("2026-09-05");
  });

  it("reads French and ISO strings, French order first", () => {
    expect(readDateCell("05/09/2026")).toBe("2026-09-05");
    expect(readDateCell("05-09-2026")).toBe("2026-09-05");
    expect(readDateCell("05/09/26")).toBe("2026-09-05");
    expect(readDateCell("2026-09-05")).toBe("2026-09-05");
  });

  it("refuses anything that is not a date", () => {
    expect(readDateCell("")).toBeNull();
    expect(readDateCell(null)).toBeNull();
    expect(readDateCell(undefined)).toBeNull();
    expect(readDateCell("PETEIL")).toBeNull();
    // 31 February is not a day, however well formed the string is.
    expect(readDateCell("31/02/2026")).toBeNull();
    expect(readDateCell("13/13/2026")).toBeNull();
    // A phone number in the date column is not a date in 1902.
    expect(readDateCell(783771577)).toBeNull();
    expect(readDateCell(5)).toBeNull();
  });
});

describe("phone", () => {
  /**
   * The sheet reads `783771577`: nine digits, because Excel typed the cell as a
   * number and ate the leading zero.
   */
  it("restores the leading zero Excel ate", () => {
    expect(normalizePhone("783771577")).toBe("0783771577");
    expect(normalizePhone(String(783771577))).toBe("0783771577");
  });

  it("treats every spelling of one line as the same line", () => {
    expect(phoneKey("06 12 34 56 78")).toBe("612345678");
    expect(phoneKey("0612345678")).toBe("612345678");
    expect(phoneKey("+33 6 12 34 56 78")).toBe("612345678");
    expect(phoneKey("06.12.34.56.78")).toBe("612345678");
    expect(samePhone("06 12 34 56 78", "612345678")).toBe(true);
  });

  it("is strict about a number typed into a form", () => {
    for (const ok of [
      "0612345678",
      "06 12 34 56 78",
      "06.12.34.56.78",
      "06-12-34-56-78",
      "+33 6 12 34 56 78",
      "+33612345678",
      "0033612345678",
      "03 27 51 13 00",
    ]) {
      expect(FRENCH_PHONE_RE.test(ok), ok).toBe(true);
    }
    for (const bad of [
      "",
      "1234",
      "06 12 34 56",
      "06 12 34 56 78 90",
      "0012345678",
      "+33 06 12 34 56 78",
      "06 12 34 56 7a",
      "téléphone",
    ]) {
      expect(FRENCH_PHONE_RE.test(bad), bad).toBe(false);
    }
  });

  it("never matches on a partial number", () => {
    expect(phoneKey("1234")).toBeNull();
    expect(normalizePhone("1234")).toBeNull();
    expect(samePhone("1234", "1234")).toBe(false);
    expect(samePhone(null, null)).toBe(false);
    expect(samePhone("", "")).toBe(false);
  });
});

describe("parseWorkbook rawRows", () => {
  it("stays aligned with rows even when the sheet does not start at A1", () => {
    // Range starting at B2: the offset that already broke the __row numbering
    // once, now applied to the column axis too.
    const ws: XLSX.WorkSheet = {
      "!ref": "B2:D4",
      B2: { t: "s", v: "Date" },
      C2: { t: "s", v: "Nom" },
      D2: { t: "s", v: "Prenom" },
      B3: { t: "n", v: 46270, w: "05/09/2026" },
      C3: { t: "s", v: "PETEIL" },
      D3: { t: "s", v: "Nils" },
      C4: { t: "s", v: "DUPONT" },
      D4: { t: "s", v: "Marie" },
    };
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Feuille1");
    const buf = XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;

    const [sheet] = parseWorkbook(buf);
    expect(sheet.rows).toHaveLength(2);
    expect(sheet.rawRows).toHaveLength(2);
    expect(sheet.rows[0]["Nom"]).toBe("PETEIL");
    expect(readDateCell(sheet.rawRows[0]["Date"])).toBe("2026-09-05");
    // The second row has no date of its own: that is a section continuation,
    // not a missing value, and resolving it is the caller's job.
    expect(readDateCell(sheet.rawRows[1]["Date"])).toBeNull();
    // __row stays the line number a human reads in Excel.
    expect(sheet.rows[0][ROW_KEY]).toBe("3");
    expect(sheet.rows[1][ROW_KEY]).toBe("4");
  });
});
