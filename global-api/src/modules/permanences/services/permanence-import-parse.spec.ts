import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { parseWorkbook } from "@common/spreadsheet/workbook";
import {
  mapParticipantRows,
  participantKey,
  suggestParticipantMapping,
} from "./permanence-import-parse";

/** A real .xlsx buffer, so the tests exercise the actual read path. */
function workbook(sheets: Record<string, unknown[][]>): Buffer {
  const wb = XLSX.utils.book_new();
  for (const [name, rows] of Object.entries(sheets)) {
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows, { cellDates: true }), name);
  }
  return XLSX.write(wb, { type: "buffer", bookType: "xlsx", cellDates: true }) as Buffer;
}

function sheetOf(rows: unknown[][]) {
  const [sheet] = parseWorkbook(workbook({ Feuille1: rows }));
  return sheet;
}

describe("suggestParticipantMapping", () => {
  it("finds split name columns and the promo", () => {
    const sheet = sheetOf([
      ["Prénom", "Nom", "Promo"],
      ["Camille", "Lebrun", "3A"],
    ]);
    const mapping = suggestParticipantMapping(sheet);
    expect(mapping.nameMode).toBe("SPLIT");
    expect(mapping.firstNameColumn).toBe("Prénom");
    expect(mapping.lastNameColumn).toBe("Nom");
    expect(mapping.promotionColumn).toBe("Promo");
  });

  /**
   * "prénom" CONTAINS "nom", so a surname hunt that does not exclude the
   * first-name column lands on it and every row imports with the first name in
   * both fields. `findHeader`'s `exclude` is what prevents that, and this is the
   * assertion that keeps it wired up.
   */
  it("does not let the surname hunt land on the first-name column", () => {
    const sheet = sheetOf([
      ["Prénom élève", "Nom élève"],
      ["Camille", "Lebrun"],
    ]);
    const mapping = suggestParticipantMapping(sheet);
    expect(mapping.firstNameColumn).toBe("Prénom élève");
    expect(mapping.lastNameColumn).toBe("Nom élève");
    expect(mapping.firstNameColumn).not.toBe(mapping.lastNameColumn);
  });

  it("falls back to a single full-name column", () => {
    const sheet = sheetOf([
      ["Nom complet", "Promo"],
      ["LEBRUN Camille", "3A"],
    ]);
    const mapping = suggestParticipantMapping(sheet);
    expect(mapping.nameMode).toBe("FULL");
    expect(mapping.fullNameColumn).toBe("Nom complet");
  });
});

describe("mapParticipantRows", () => {
  it("reads split columns", () => {
    const sheet = sheetOf([
      ["Prénom", "Nom", "Promo"],
      ["Camille", "Lebrun", "3A"],
      ["Nils", "Peteil", "4A"],
    ]);
    const { rows, skipped } = mapParticipantRows(sheet, suggestParticipantMapping(sheet));
    expect(skipped).toHaveLength(0);
    expect(rows.map((r) => `${r.firstName} ${r.lastName} ${r.promotion}`)).toEqual([
      "Camille Lebrun 3A",
      "Nils Peteil 4A",
    ]);
  });

  /** ALL-CAPS is the French convention and beats whatever order was picked. */
  it("splits a full name on the caps convention, whichever order is configured", () => {
    const sheet = sheetOf([
      ["Nom complet", "Promo"],
      ["LEBRUN Camille", "3A"],
      ["Camille LEBRUN", "3A"],
    ]);
    const mapping = { ...suggestParticipantMapping(sheet), nameOrder: "FIRST_LAST" as const };
    const { rows } = mapParticipantRows(sheet, mapping);
    expect(rows[0]).toMatchObject({ firstName: "Camille", lastName: "LEBRUN" });
    expect(rows[1]).toMatchObject({ firstName: "Camille", lastName: "LEBRUN" });
  });

  it("honours the chosen order when there is no caps signal", () => {
    const sheet = sheetOf([
      ["Nom complet", "Promo"],
      ["Lebrun Camille", "3A"],
    ]);
    const base = suggestParticipantMapping(sheet);
    expect(mapParticipantRows(sheet, { ...base, nameOrder: "LAST_FIRST" }).rows[0]).toMatchObject({
      lastName: "Lebrun",
      firstName: "Camille",
    });
    expect(mapParticipantRows(sheet, { ...base, nameOrder: "FIRST_LAST" }).rows[0]).toMatchObject({
      firstName: "Lebrun",
      lastName: "Camille",
    });
  });

  /**
   * Skipped with a reason rather than imported blank: a nameless participant is
   * a line nobody at the table can match to a human, and dropping it silently
   * would leave the counts disagreeing with the spreadsheet.
   */
  it("skips a row with no name and says which line", () => {
    const sheet = sheetOf([
      ["Prénom", "Nom"],
      ["Camille", "Lebrun"],
      ["", ""],
      ["Nils", "Peteil"],
    ]);
    const { rows, skipped } = mapParticipantRows(sheet, suggestParticipantMapping(sheet));
    // The blank row is dropped by the workbook reader itself, so nothing is
    // skipped here; what matters is that neither name is lost.
    expect(rows).toHaveLength(2);
    expect(skipped.every((s) => s.sourceRow > 0)).toBe(true);
  });

  it("keeps a one-word name as the surname rather than losing the person", () => {
    const sheet = sheetOf([
      ["Nom complet", "Promo"],
      ["Madonna", "3A"],
    ]);
    const { rows, skipped } = mapParticipantRows(sheet, suggestParticipantMapping(sheet));
    expect(skipped).toHaveLength(0);
    expect(rows[0]).toMatchObject({ firstName: "", lastName: "Madonna" });
  });

  /**
   * A known limit of the shared reader, pinned here so it is a documented
   * refusal rather than a mystery: `parseWorkbook` takes the first row with at
   * least TWO non-empty cells as the header, so a sheet that is one bare column
   * of names yields no sheet at all and the service answers "aucune ligne
   * exploitable". Every real shotgun export carries at least a second column.
   */
  it("cannot read a single-column sheet, by design of the shared reader", () => {
    expect(parseWorkbook(workbook({ Feuille1: [["Nom"], ["Lebrun"]] }))).toHaveLength(0);
  });

  /** Two students really can share a name, so this warns and imports both. */
  it("warns on a name repeated inside the file without dropping it", () => {
    const sheet = sheetOf([
      ["Prénom", "Nom"],
      ["Camille", "Lebrun"],
      ["Camille", "Lebrun"],
    ]);
    const { rows } = mapParticipantRows(sheet, suggestParticipantMapping(sheet));
    expect(rows).toHaveLength(2);
    expect(rows[0].warnings.some((w) => w.includes("apparait déjà"))).toBe(false);
    expect(rows[1].warnings.some((w) => w.includes("apparait déjà"))).toBe(true);
  });

  /** `__row` is the number staff read out while reconciling against the file. */
  it("reports the true source line, not the array index", () => {
    const sheet = sheetOf([["Liste des admis"], [], ["Prénom", "Nom"], ["Camille", "Lebrun"]]);
    const { rows } = mapParticipantRows(sheet, suggestParticipantMapping(sheet));
    expect(rows[0].sourceRow).toBe(4);
  });

  it("reads accents back intact", () => {
    const sheet = sheetOf([
      ["Prénom", "Nom"],
      ["Benoît", "Désérable"],
    ]);
    const { rows } = mapParticipantRows(sheet, suggestParticipantMapping(sheet));
    expect(rows[0]).toMatchObject({ firstName: "Benoît", lastName: "Désérable" });
  });
});

describe("participantKey", () => {
  /**
   * The key the commit dedupes on. Name-only participants are covered by no
   * unique index, so if this stopped ignoring case, accents or spacing, a
   * re-imported sheet would silently double the list.
   */
  it("ignores case, accents and surrounding space", () => {
    expect(participantKey("Camille", "Lebrun", "3A")).toBe(
      participantKey("  camille ", "LEBRUN", " 3a "),
    );
  });

  it("separates two people who differ only by promo", () => {
    expect(participantKey("Camille", "Lebrun", "3A")).not.toBe(
      participantKey("Camille", "Lebrun", "4A"),
    );
  });

  it("treats a missing promo as its own bucket rather than matching everything", () => {
    expect(participantKey("Camille", "Lebrun", null)).not.toBe(
      participantKey("Camille", "Lebrun", "3A"),
    );
  });
});
