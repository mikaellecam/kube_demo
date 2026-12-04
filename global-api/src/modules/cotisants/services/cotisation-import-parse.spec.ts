import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { parseWorkbook } from "@common/spreadsheet/workbook";
import { CotisantPaymentMethod, CotisationType } from "../dto/cotisant.dto";
import {
  applyCotisationMapping,
  parseCotisationType,
  parsePaymentMethod,
  parsePromotion,
  suggestCotisationMapping,
  type CotisationColumnMapping,
} from "./cotisation-import-parse";

function workbook(rows: unknown[][]): Buffer {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows, { cellDates: true }), "Feuille1");
  return XLSX.write(wb, { type: "buffer", bookType: "xlsx", cellDates: true }) as Buffer;
}

const HEADER = ["Date", "Nom", "Prénom", "Promo", "Téléphone", "Moyen", "Type"];

const MAPPING: CotisationColumnMapping = {
  dateColumn: "Date",
  nameMode: "SPLIT",
  firstNameColumn: "Prénom",
  lastNameColumn: "Nom",
  promotionColumn: "Promo",
  phoneColumn: "Téléphone",
  paymentMethodColumn: "Moyen",
  cotisationTypeColumn: "Type",
};

/** The real file's shape: a date on its own line, then the day's payments. */
const SHEET = [
  HEADER,
  [new Date(2026, 8, 5), "", "", "", "", "", ""],
  ["", "PETEIL", "Nils", "5A", 783771577, "Espèces", "DEMI"],
  ["", "DUPONT", "Marie", "4A", "06 12 34 56 78", "CB", "FULL"],
  [new Date(2026, 8, 6), "MARTIN", "Luc", "3A", "0611111111", "Virement", "FULL"],
  ["", "BERNARD", "Anne", "2A", "0622222222", "Lydia", "DEMI"],
];

describe("date sections", () => {
  it("carries a date forward to every row beneath it", () => {
    const result = applyCotisationMapping(parseWorkbook(workbook(SHEET)), MAPPING);
    expect(result.rows.map((r) => [r.lastName, r.paidOn])).toEqual([
      ["PETEIL", "2026-09-05"],
      ["DUPONT", "2026-09-05"],
      ["MARTIN", "2026-09-06"],
      ["BERNARD", "2026-09-06"],
    ]);
  });

  it("reads the day the spreadsheet shows, not one day earlier", () => {
    // The whole reason dates bypass `cell()`. A local-midnight Date rendered
    // through toISOString() would report 2026-09-04 here.
    const result = applyCotisationMapping(parseWorkbook(workbook(SHEET)), MAPPING);
    expect(result.rows[0].paidOn).toBe("2026-09-05");
  });

  it("counts a date row that also carries a student", () => {
    const result = applyCotisationMapping(parseWorkbook(workbook(SHEET)), MAPPING);
    // MARTIN sits on the 06/09 line itself and must not be swallowed by it.
    const martin = result.rows.find((r) => r.lastName === "MARTIN");
    expect(martin?.paidOn).toBe("2026-09-06");
    expect(result.sections).toEqual([
      { date: "2026-09-05", fromRow: 2, toRow: 4, rowCount: 2 },
      { date: "2026-09-06", fromRow: 5, toRow: 6, rowCount: 2 },
    ]);
  });

  it("calls a pure date row a separator, not a broken row", () => {
    const result = applyCotisationMapping(parseWorkbook(workbook(SHEET)), MAPPING);
    expect(result.skipped).toEqual([
      { sourceRow: 2, sheet: "Feuille1", reason: "En-tête de date" },
    ]);
  });

  it("never invents a date for rows above the first one", () => {
    const orphaned = [
      HEADER,
      ["", "AVANT", "Paul", "5A", "0600000000", "Espèces", "FULL"],
      [new Date(2026, 8, 5), "", "", "", "", "", ""],
      ["", "APRES", "Luc", "5A", "0600000001", "Espèces", "FULL"],
    ];
    const result = applyCotisationMapping(parseWorkbook(workbook(orphaned)), MAPPING);
    expect(result.rows[0].paidOn).toBeNull();
    expect(result.rows[1].paidOn).toBe("2026-09-05");
    expect(result.sections[0]).toEqual({ date: null, fromRow: 2, toRow: 2, rowCount: 1 });
  });

  it("lets the reviewer set a section's date by its first line", () => {
    const orphaned = [
      HEADER,
      ["", "AVANT", "Paul", "5A", "0600000000", "Espèces", "FULL"],
      [new Date(2026, 8, 5), "", "", "", "", "", ""],
      ["", "APRES", "Luc", "5A", "0600000001", "Espèces", "FULL"],
    ];
    const sheets = parseWorkbook(workbook(orphaned));
    const result = applyCotisationMapping(sheets, MAPPING, { 2: "2026-09-01", 3: "2026-09-08" });
    expect(result.rows.map((r) => r.paidOn)).toEqual(["2026-09-01", "2026-09-08"]);
    expect(result.sections.map((s) => s.date)).toEqual(["2026-09-01", "2026-09-08"]);
  });
});

/**
 * The regression from the real file, which was a .csv.
 *
 * SheetJS detects date-shaped text in a CSV and converts it itself, month
 * first. `02/09/2026` (2 September) arrived as 9 February, and the whole
 * 289-line import was dated to February and August before anything we wrote
 * ran. Nothing but `raw: true` prevents it: the read has to hand back the
 * original string so it can be parsed day-first.
 */
it("reads a French CSV date day-first, not month-first", () => {
  const csv = [
    "date,nom,prénom,promo,n° téléphone,mode de paiement,full ou demi",
    "02/09/2026,MURAWKA,Sam,5A,782439398,Espèces,DEMI",
    ",DELEVALLEE,Philémon,5A,651802736,Espèces,DEMI",
    "08/09/2026,AUTRE,Luc,4A,766403755,Lydia,FULL",
  ].join("\n");

  const mapping: CotisationColumnMapping = {
    dateColumn: "date",
    nameMode: "SPLIT",
    firstNameColumn: "prénom",
    lastNameColumn: "nom",
    promotionColumn: "promo",
    phoneColumn: "n° téléphone",
    paymentMethodColumn: "mode de paiement",
    cotisationTypeColumn: "full ou demi",
  };

  const result = applyCotisationMapping(parseWorkbook(Buffer.from(csv, "utf8")), mapping);
  expect(result.rows.map((r) => [r.lastName, r.paidOn])).toEqual([
    ["MURAWKA", "2026-09-02"],
    ["DELEVALLEE", "2026-09-02"],
    ["AUTRE", "2026-09-08"],
  ]);
  // And the rest of the row survives the raw read: the phone keeps the zero
  // Excel ate, and the accented header still resolves.
  expect(result.rows[0].phone).toBe("0782439398");
  expect(result.rows[0].firstName).toBe("Sam");
});

describe("column values", () => {
  it("repairs the leading zero Excel ate from the phone", () => {
    const result = applyCotisationMapping(parseWorkbook(workbook(SHEET)), MAPPING);
    expect(result.rows[0].phone).toBe("0783771577");
    expect(result.rows[1].phone).toBe("0612345678");
  });

  it("reads the payment methods and tariffs the desk actually wrote", () => {
    const result = applyCotisationMapping(parseWorkbook(workbook(SHEET)), MAPPING);
    expect(result.rows.map((r) => r.paymentMethod)).toEqual([
      CotisantPaymentMethod.ESPECES,
      CotisantPaymentMethod.CARTE,
      CotisantPaymentMethod.VIREMENT,
      CotisantPaymentMethod.LYDIA,
    ]);
    expect(result.rows.map((r) => r.cotisationType)).toEqual([
      CotisationType.DEMI,
      CotisationType.FULL,
      CotisationType.FULL,
      CotisationType.DEMI,
    ]);
    expect(result.rows.map((r) => r.promotion)).toEqual(["5A", "4A", "3A", "2A"]);
  });

  it("flags what it does not understand instead of coercing it", () => {
    const messy = [
      HEADER,
      [new Date(2026, 8, 5), "FLOU", "Jean", "7B", "12", "Bitcoin", "Gratuit"],
      [new Date(2026, 8, 5), "VIDE", "Ana", "5A", "0600000000", "", "FULL"],
    ];
    const result = applyCotisationMapping(parseWorkbook(workbook(messy)), MAPPING);
    expect(result.rows[0].paymentMethod).toBeNull();
    expect(result.rows[0].promotion).toBeNull();
    expect(result.rows[0].cotisationType).toBeNull();
    expect(result.rows[0].phone).toBeNull();
    expect(result.rows[0].warnings).toEqual([
      "Promotion non reconnue : 7B",
      "Moyen de paiement non reconnu : Bitcoin",
      "Type de cotisation non reconnu : Gratuit",
      "Téléphone illisible : 12",
    ]);
    // A blank method is its own warning: an unbatched payment never reaches the
    // ledger at all, so it must never pass silently.
    expect(result.rows[1].warnings).toContain("Moyen de paiement absent");
  });

  /**
   * From the real file: 28 of 289 lines read "Sumup (carte)" and were refused,
   * because the alias table was an exact-key lookup. The string contains both
   * "sumup" and "carte" and SumUp has to win, or the money is filed against a
   * bank line it will never reconcile with.
   */
  it("reads a qualified payment method, most specific word winning", () => {
    expect(parsePaymentMethod("Sumup (carte)")).toBe(CotisantPaymentMethod.SUMUP);
    expect(parsePaymentMethod("SumUp")).toBe(CotisantPaymentMethod.SUMUP);
    expect(parsePaymentMethod("Carte bancaire (CB)")).toBe(CotisantPaymentMethod.CARTE);
    expect(parsePaymentMethod("Espèces (liquide)")).toBe(CotisantPaymentMethod.ESPECES);
    expect(parsePaymentMethod("Virement bancaire")).toBe(CotisantPaymentMethod.VIREMENT);
    expect(parseCotisationType("Demi (10 EUR)")).toBe(CotisationType.DEMI);
    expect(parseCotisationType("Plein tarif")).toBe(CotisationType.FULL);
  });

  it("still refuses a cell that names no payment method at all", () => {
    // Two letters inside a longer word are a coincidence, which is why "cb" and
    // "vir" are matched exactly rather than by substring.
    expect(parsePaymentMethod("Bitcoin")).toBeNull();
    expect(parsePaymentMethod("")).toBeNull();
    expect(parsePaymentMethod("à voir")).toBeNull();
  });

  it("normalises the promotion the way the sheet spells it", () => {
    expect(parsePromotion("5a")).toBe("5A");
    expect(parsePromotion("5 A")).toBe("5A");
    expect(parsePromotion("6A+")).toBe("6A+");
    expect(parsePromotion("7A")).toBeNull();
    expect(parsePaymentMethod("ESPÈCES")).toBe(CotisantPaymentMethod.ESPECES);
    expect(parseCotisationType("demi-tarif")).toBe(CotisationType.DEMI);
  });

  it("reports names appearing twice in the file", () => {
    const twice = [
      HEADER,
      [new Date(2026, 8, 5), "PETEIL", "Nils", "5A", "0600000000", "Espèces", "DEMI"],
      ["", "PETEIL", "Nils", "5A", "0600000000", "Espèces", "DEMI"],
    ];
    const result = applyCotisationMapping(parseWorkbook(workbook(twice)), MAPPING);
    expect(result.duplicates).toEqual(["nils peteil"]);
  });
});

describe("suggestCotisationMapping", () => {
  it("guesses this file in one click", () => {
    const suggested = suggestCotisationMapping(parseWorkbook(workbook(SHEET)));
    expect(suggested).toMatchObject({
      dateColumn: "Date",
      nameMode: "SPLIT",
      firstNameColumn: "Prénom",
      lastNameColumn: "Nom",
      promotionColumn: "Promo",
      phoneColumn: "Téléphone",
      paymentMethodColumn: "Moyen",
      cotisationTypeColumn: "Type",
    });
  });

  it("falls back to the first column for the date when the header says nothing", () => {
    const untitled = [
      ["", "Nom", "Prénom", "Promo", "Téléphone", "Moyen", "Type"],
      [new Date(2026, 8, 5), "PETEIL", "Nils", "5A", "0600000000", "Espèces", "DEMI"],
    ];
    const suggested = suggestCotisationMapping(parseWorkbook(workbook(untitled)));
    expect(suggested.dateColumn).toBe("Colonne 1");
  });
});
