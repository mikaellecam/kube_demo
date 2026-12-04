import {
  findHeader,
  splitFullName,
  type FullNameOrder,
  type ParsedSheet,
} from "@common/spreadsheet/workbook";
import { normalizedFullName } from "@common/text/name-normalize";

/**
 * Reading the accepted list out of somebody else's shotgun spreadsheet.
 *
 * Pure functions only: no database, no file handle, so the whole shape zoo is
 * unit testable. The layout is not known in advance, so nothing here assumes
 * one; a mapping is suggested from the headers and a human confirms it.
 *
 * Deliberately much thinner than `cotisation-import-parse.ts`. That one reads
 * money and therefore needs dates, payment methods and a resumable triage queue.
 * This one reads NAMES: an imported row is a person who may come and pay, the
 * amount is stamped from a single price the importer types, and a re-run dedupes
 * itself. So there is no staging table and no per-row decision to carry.
 *
 * Nothing here reads a date cell, which is why `common/spreadsheet/dates.ts` is
 * absent: the `raw: true` month-first trap simply cannot bite a name list.
 */

/** One column layout, chosen by the human in the mapping step. */
export interface ParticipantColumnMapping {
  sheetName: string;
  /** SPLIT reads two columns; FULL reads one and splits it. */
  nameMode: "SPLIT" | "FULL";
  firstNameColumn?: string;
  lastNameColumn?: string;
  fullNameColumn?: string;
  /** Only consulted in FULL mode, and only when the cell gives no better signal. */
  nameOrder?: FullNameOrder;
  promotionColumn?: string;
}

export interface ParsedParticipant {
  sourceRow: number;
  firstName: string;
  lastName: string;
  promotion: string | null;
  /** Non-blocking notes for the preview, e.g. a name that appears twice. */
  warnings: string[];
}

export interface SkippedRow {
  sourceRow: number;
  reason: string;
}

export interface ParticipantMappingResult {
  rows: ParsedParticipant[];
  skipped: SkippedRow[];
}

const FIRST_NAME_HINTS = ["prenom", "prenoms", "first name", "firstname"];
const LAST_NAME_HINTS = ["nom de famille", "nom", "last name", "lastname", "surname"];
const FULL_NAME_HINTS = [
  "nom complet",
  "nom prenom",
  "prenom nom",
  "full name",
  "name",
  "etudiant",
];
const PROMOTION_HINTS = ["promotion", "promo", "annee", "classe", "filiere"];

/**
 * Guess the layout from the headers so the common case is one click.
 *
 * Surname is hunted BEFORE first name and the first-name column is then excluded
 * from the surname hunt, because "prénom" contains "nom": on a sheet headed
 * "Prénom" / "Nom" an unguarded surname hunt lands on the first-name column.
 */
export function suggestParticipantMapping(sheet: ParsedSheet): ParticipantColumnMapping {
  const firstNameColumn = findHeader(sheet.headers, FIRST_NAME_HINTS);
  const lastNameColumn = findHeader(sheet.headers, LAST_NAME_HINTS, [firstNameColumn]);
  const promotionColumn = findHeader(sheet.headers, PROMOTION_HINTS);

  if (firstNameColumn && lastNameColumn) {
    return {
      sheetName: sheet.name,
      nameMode: "SPLIT",
      firstNameColumn,
      lastNameColumn,
      promotionColumn,
    };
  }

  const fullNameColumn =
    findHeader(sheet.headers, FULL_NAME_HINTS, [promotionColumn]) ??
    lastNameColumn ??
    sheet.headers[0];
  return {
    sheetName: sheet.name,
    nameMode: "FULL",
    fullNameColumn,
    nameOrder: "LAST_FIRST",
    promotionColumn,
  };
}

/**
 * Apply a mapping to a sheet.
 *
 * A row with no usable name is SKIPPED with a reason rather than imported blank:
 * a nameless participant is a line nobody at the table can match to a human, and
 * silently dropping it would leave the counts disagreeing with the spreadsheet.
 *
 * Duplicates inside the file are WARNED, not skipped. Two students really can
 * share a name, and the person running the import is the only one who can tell.
 */
export function mapParticipantRows(
  sheet: ParsedSheet,
  mapping: ParticipantColumnMapping,
): ParticipantMappingResult {
  const rows: ParsedParticipant[] = [];
  const skipped: SkippedRow[] = [];
  const seen = new Map<string, number>();

  for (const raw of sheet.rows) {
    const sourceRow = Number(raw.__row ?? 0);

    let firstName = "";
    let lastName = "";
    if (mapping.nameMode === "SPLIT") {
      firstName = (mapping.firstNameColumn ? (raw[mapping.firstNameColumn] ?? "") : "").trim();
      lastName = (mapping.lastNameColumn ? (raw[mapping.lastNameColumn] ?? "") : "").trim();
    } else {
      const cellValue = mapping.fullNameColumn ? (raw[mapping.fullNameColumn] ?? "") : "";
      const split = splitFullName(cellValue, mapping.nameOrder ?? "LAST_FIRST");
      firstName = split.firstName;
      lastName = split.lastName;
    }

    if (!firstName && !lastName) {
      skipped.push({ sourceRow, reason: "Aucun nom sur cette ligne" });
      continue;
    }
    // One-word names happen ("Madonna", a truncated export). Keep the row and
    // let the table sort it out rather than losing the person.
    if (!lastName) {
      lastName = firstName;
      firstName = "";
    }

    const promotion =
      (mapping.promotionColumn ? (raw[mapping.promotionColumn] ?? "").trim() : "") || null;

    const warnings: string[] = [];
    const key = normalizedFullName(firstName, lastName);
    const previous = seen.get(key);
    if (previous !== undefined) {
      warnings.push(`Ce nom apparait déjà ligne ${previous}`);
    } else {
      seen.set(key, sourceRow);
    }
    if (!promotion) warnings.push("Promotion absente");

    rows.push({ sourceRow, firstName, lastName, promotion, warnings });
  }

  return { rows, skipped };
}

/** The key both the in-file duplicate check and the against-the-database one use. */
export function participantKey(
  firstName: string,
  lastName: string,
  promotion: string | null,
): string {
  return `${normalizedFullName(firstName, lastName)}|${(promotion ?? "").trim().toLowerCase()}`;
}
