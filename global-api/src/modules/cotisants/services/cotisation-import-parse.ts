import {
  findHeader,
  MAX_IMPORT_ROWS,
  ROW_KEY,
  splitFullName,
  type FullNameOrder,
  type ParsedSheet,
} from "@common/spreadsheet/workbook";
import { readDateCell } from "@common/spreadsheet/dates";
import { normalizePhone } from "@common/spreadsheet/phone";
import { normalizeName } from "@common/text/name-normalize";
import { CotisantPaymentMethod, CotisationType } from "../dto/cotisant.dto";

/**
 * Reading the rentrée cotisation sheet.
 *
 * The file was filled in by hand at a permanence desk, and its one structural
 * oddity is the date: column A carries a date ONCE, and every row beneath it
 * belongs to that date until the next date appears. Excel users write lists that
 * way and no parser guesses it, so `resolveDateSections` is the heart of this
 * file. The date is not decoration, it picks the treasury batch and the dated
 * ledger line the treasurer reconciles against the bank.
 *
 * Everything generic (reading the workbook, splitting names, repairing the
 * phone, reading a date cell without the timezone slide) lives in
 * `@common/spreadsheet`. Pure functions only.
 */

export type NameMode = "SPLIT" | "FULL";

/** The promotions `students.promotion` accepts. The sheet's column C matches it exactly. */
export const PROMOTIONS = ["1A", "2A", "3A", "4A", "5A", "6A+"] as const;

export interface CotisationColumnMapping {
  /** Restrict the import to one tab. */
  sheetName?: string;
  /** The column carrying the section dates. */
  dateColumn: string;
  nameMode: NameMode;
  firstNameColumn?: string;
  lastNameColumn?: string;
  fullNameColumn?: string;
  fullNameOrder?: FullNameOrder;
  promotionColumn?: string;
  phoneColumn?: string;
  paymentMethodColumn?: string;
  cotisationTypeColumn?: string;
}

/**
 * One date block: the rows between one date cell and the next.
 *
 * `date` is null only for the leading block, i.e. rows appearing BEFORE the
 * first date in the file. Those are never defaulted to anything; the reviewer
 * gives them a date or the import refuses to commit. Guessing there would post
 * real money to a day nobody chose.
 */
export interface DateSection {
  date: string | null;
  /** Source line numbers, as a human reads them in Excel. */
  fromRow: number;
  toRow: number;
  /** Student rows in this block. A pure date separator counts for nothing. */
  rowCount: number;
}

export interface CotisationSkippedRow {
  sourceRow: number;
  sheet: string;
  reason: string;
}

export interface CotisationMappedRow {
  sheet: string;
  sourceRow: number;
  firstName: string;
  lastName: string;
  promotion: string | null;
  phone: string | null;
  paymentMethod: CotisantPaymentMethod | null;
  cotisationType: CotisationType | null;
  /** Resolved from the section this row falls in, never from the clock. */
  paidOn: string | null;
  raw: Record<string, string>;
  /**
   * Cells that were present but not understood. Surfaced rather than coerced:
   * a payment method silently forced to OTHER lands the money in the wrong
   * ledger bucket, and a blank one is never batched at all.
   */
  warnings: string[];
}

export interface CotisationMappingResult {
  rows: CotisationMappedRow[];
  skipped: CotisationSkippedRow[];
  sections: DateSection[];
  /** "prénom nom" appearing more than once in the file, which a human must look at. */
  duplicates: string[];
}

const DATE_HINTS = ["date", "jour", "journee", "permanence"];
const FIRST_NAME_HINTS = ["prenom", "prenoms", "first name", "firstname"];
const LAST_NAME_HINTS = ["nom de famille", "nom", "last name", "lastname", "surname"];
const FULL_NAME_HINTS = ["nom complet", "nom prenom", "prenom nom", "etudiant", "eleve"];
const PROMOTION_HINTS = ["promotion", "promo", "annee", "année", "classe", "niveau"];
const PHONE_HINTS = ["telephone", "tel", "portable", "numero", "phone", "gsm"];
const METHOD_HINTS = ["moyen", "paiement", "reglement", "mode", "methode"];
const TYPE_HINTS = ["type", "tarif", "cotisation", "montant"];

/** "Espèces" / "CB" / "Virement" as the desk actually wrote them. */
const METHOD_ALIASES: Record<string, CotisantPaymentMethod> = {
  especes: CotisantPaymentMethod.ESPECES,
  espece: CotisantPaymentMethod.ESPECES,
  cash: CotisantPaymentMethod.ESPECES,
  liquide: CotisantPaymentMethod.ESPECES,
  cb: CotisantPaymentMethod.CARTE,
  carte: CotisantPaymentMethod.CARTE,
  "carte bancaire": CotisantPaymentMethod.CARTE,
  "carte bleue": CotisantPaymentMethod.CARTE,
  virement: CotisantPaymentMethod.VIREMENT,
  vir: CotisantPaymentMethod.VIREMENT,
  lydia: CotisantPaymentMethod.LYDIA,
  sumup: CotisantPaymentMethod.SUMUP,
  "sum up": CotisantPaymentMethod.SUMUP,
  autre: CotisantPaymentMethod.OTHER,
};

const TYPE_ALIASES: Record<string, CotisationType> = {
  demi: CotisationType.DEMI,
  "demi tarif": CotisationType.DEMI,
  "demi-tarif": CotisationType.DEMI,
  reduit: CotisationType.DEMI,
  "1/2": CotisationType.DEMI,
  full: CotisationType.FULL,
  plein: CotisationType.FULL,
  "plein tarif": CotisationType.FULL,
  complet: CotisationType.FULL,
  entier: CotisationType.FULL,
  normal: CotisationType.FULL,
};

/**
 * Distinctive words to look for when the cell is not exactly one of the aliases,
 * MOST SPECIFIC FIRST. Order is the whole point.
 *
 * The real rentrée sheet wrote "Sumup (carte)", which contains both "sumup" and
 * "carte". SumUp has to win: its payouts reach the bank as their own line,
 * separate from a direct card payment, and batches are grouped by (date,
 * method), so filing it under CARTE builds a compta line the treasurer cannot
 * reconcile against the statement.
 *
 * Short tokens like "cb" and "vir" are deliberately NOT here. They are matched
 * exactly, above, because two letters inside a longer French word is a
 * coincidence, not a payment method.
 */
const METHOD_CONTAINS: [string, CotisantPaymentMethod][] = [
  ["sumup", CotisantPaymentMethod.SUMUP],
  ["sum up", CotisantPaymentMethod.SUMUP],
  ["lydia", CotisantPaymentMethod.LYDIA],
  ["virement", CotisantPaymentMethod.VIREMENT],
  ["espece", CotisantPaymentMethod.ESPECES],
  ["liquide", CotisantPaymentMethod.ESPECES],
  ["cash", CotisantPaymentMethod.ESPECES],
  ["carte", CotisantPaymentMethod.CARTE],
];

const TYPE_CONTAINS: [string, CotisationType][] = [
  ["demi", CotisationType.DEMI],
  ["reduit", CotisationType.DEMI],
  ["plein", CotisationType.FULL],
  ["full", CotisationType.FULL],
  ["complet", CotisationType.FULL],
  ["entier", CotisationType.FULL],
];

/**
 * Exact match first, then the distinctive-word pass.
 *
 * Same shape as `findHeader`: an exact hit must never lose to a longer string
 * that merely contains it.
 */
export function parsePaymentMethod(raw: string): CotisantPaymentMethod | null {
  const value = normalizeName(raw);
  if (!value) return null;
  const exact = METHOD_ALIASES[value];
  if (exact) return exact;
  for (const [needle, method] of METHOD_CONTAINS) {
    if (value.includes(needle)) return method;
  }
  return null;
}

export function parseCotisationType(raw: string): CotisationType | null {
  const value = normalizeName(raw);
  if (!value) return null;
  const exact = TYPE_ALIASES[value];
  if (exact) return exact;
  for (const [needle, type] of TYPE_CONTAINS) {
    if (value.includes(needle)) return type;
  }
  return null;
}

/** "5a" / "5 A" / "5A" → "5A". Anything outside the accepted set is null. */
export function parsePromotion(raw: string): string | null {
  const compact = raw.replace(/\s+/g, "").toUpperCase();
  return (PROMOTIONS as readonly string[]).includes(compact) ? compact : null;
}

/**
 * A first guess at the mapping, shown pre-filled so the common case is one
 * click. Never applied without confirmation.
 *
 * The date column falls back to the FIRST column when the headers say nothing,
 * because on this file the dates sit in column A under a header that is often
 * blank or a title.
 */
export function suggestCotisationMapping(sheets: ParsedSheet[]): CotisationColumnMapping {
  const headers = sheets[0]?.headers ?? [];
  const firstNameColumn = findHeader(headers, FIRST_NAME_HINTS);
  // "prénom" CONTAINS "nom", so the surname hunt must exclude it or a file
  // headed "Prénom" / "Nom" collapses to FULL mode.
  const lastNameColumn = findHeader(headers, LAST_NAME_HINTS, [firstNameColumn]);
  const dateColumn = findHeader(headers, DATE_HINTS) ?? headers[0] ?? "";
  const split = Boolean(firstNameColumn && lastNameColumn && firstNameColumn !== lastNameColumn);

  return {
    sheetName: sheets.length > 1 ? sheets[0]?.name : undefined,
    dateColumn,
    nameMode: split ? "SPLIT" : "FULL",
    firstNameColumn: split ? firstNameColumn : undefined,
    lastNameColumn: split ? lastNameColumn : undefined,
    fullNameColumn: split
      ? undefined
      : (findHeader(headers, FULL_NAME_HINTS) ?? lastNameColumn ?? headers[1] ?? headers[0]),
    fullNameOrder: "LAST_FIRST",
    promotionColumn: findHeader(headers, PROMOTION_HINTS, [dateColumn]),
    phoneColumn: findHeader(headers, PHONE_HINTS),
    paymentMethodColumn: findHeader(headers, METHOD_HINTS),
    cotisationTypeColumn: findHeader(headers, TYPE_HINTS, [
      findHeader(headers, METHOD_HINTS),
      findHeader(headers, PROMOTION_HINTS, [dateColumn]),
    ]),
  };
}

/**
 * Which date each row belongs to, and where the blocks start and end.
 *
 * Walks the sheet in order carrying the last date seen forward. A row whose date
 * cell parses OPENS a new block; every row after it inherits that date until the
 * next one. Rows appearing before any date get null and are reported, never
 * defaulted.
 *
 * A date row may be a pure separator (a date and nothing else) or may carry the
 * day's first student as well. Both happen in hand-made files, so both are
 * handled, and `rowCount` counts only rows that actually name somebody, so a
 * student swallowed by a separator shows up as a discrepancy instead of
 * vanishing.
 */
export function resolveDateSections(
  sheet: ParsedSheet,
  dateColumn: string,
  hasName: (rowIndex: number) => boolean,
): { sections: DateSection[]; dateFor: (rowIndex: number) => string | null } {
  const sections: DateSection[] = [];
  const perRow: (string | null)[] = [];
  let current: DateSection | null = null;

  sheet.rows.forEach((row, i) => {
    const sourceRow = Number(row[ROW_KEY] ?? 0);
    const parsed = readDateCell(sheet.rawRows[i]?.[dateColumn]);

    if (parsed) {
      current = { date: parsed, fromRow: sourceRow, toRow: sourceRow, rowCount: 0 };
      sections.push(current);
    } else if (!current) {
      // Rows before the first date. One synthetic block so the reviewer can give
      // the whole run a date in one action, rather than row by row.
      if (sections.length === 0) {
        current = { date: null, fromRow: sourceRow, toRow: sourceRow, rowCount: 0 };
        sections.push(current);
      }
    }

    if (current) {
      current.toRow = sourceRow;
      if (hasName(i)) current.rowCount++;
    }
    perRow[i] = current?.date ?? null;
  });

  return { sections, dateFor: (i) => perRow[i] ?? null };
}

/**
 * Apply a confirmed mapping.
 *
 * `dateOverrides` keys a section by its `fromRow`, which is how the reviewer
 * corrects a misread date or gives the leading block one.
 *
 * Rows missing a name are reported rather than dropped: a run that quietly loses
 * twelve payments is worse than one that says so, because the discrepancy only
 * surfaces when the twelfth student asks why they are not a cotisant.
 */
export function applyCotisationMapping(
  sheets: ParsedSheet[],
  mapping: CotisationColumnMapping,
  dateOverrides: Record<number, string> = {},
): CotisationMappingResult {
  const selected = sheets.filter((s) => !mapping.sheetName || s.name === mapping.sheetName);

  const rows: CotisationMappedRow[] = [];
  const skipped: CotisationSkippedRow[] = [];
  const sections: DateSection[] = [];

  for (const sheet of selected) {
    const namesAt = sheet.rows.map((row) => readName(row, mapping));
    const resolved = resolveDateSections(sheet, mapping.dateColumn, (i) =>
      Boolean(namesAt[i].firstName || namesAt[i].lastName),
    );
    for (const section of resolved.sections) {
      const override = dateOverrides[section.fromRow];
      sections.push(override ? { ...section, date: override } : section);
    }

    sheet.rows.forEach((row, i) => {
      const sourceRow = Number(row[ROW_KEY] ?? 0);
      const { [ROW_KEY]: _row, ...clean } = row;
      void _row;

      const { firstName, lastName } = namesAt[i];
      if (!firstName || !lastName) {
        // A pure date separator is not a broken row, and saying "nom manquant"
        // about it would send staff hunting for a student who was never there.
        const isSeparator = readDateCell(sheet.rawRows[i]?.[mapping.dateColumn]) !== null;
        skipped.push({
          sourceRow,
          sheet: sheet.name,
          reason: isSeparator ? "En-tête de date" : "Nom ou prénom manquant",
        });
        return;
      }
      if (rows.length >= MAX_IMPORT_ROWS) {
        skipped.push({ sourceRow, sheet: sheet.name, reason: "Au-delà de la limite de lignes" });
        return;
      }

      const warnings: string[] = [];
      const sectionStart = sectionFor(resolved.sections, sourceRow);
      const paidOn =
        (sectionStart !== null ? dateOverrides[sectionStart] : undefined) ?? resolved.dateFor(i);

      const rawPromotion = cellOf(clean, mapping.promotionColumn);
      const promotion = rawPromotion ? parsePromotion(rawPromotion) : null;
      if (rawPromotion && !promotion) warnings.push(`Promotion non reconnue : ${rawPromotion}`);

      const rawMethod = cellOf(clean, mapping.paymentMethodColumn);
      const paymentMethod = rawMethod ? parsePaymentMethod(rawMethod) : null;
      if (rawMethod && !paymentMethod)
        warnings.push(`Moyen de paiement non reconnu : ${rawMethod}`);
      if (!rawMethod) warnings.push("Moyen de paiement absent");

      const rawType = cellOf(clean, mapping.cotisationTypeColumn);
      const cotisationType = rawType ? parseCotisationType(rawType) : null;
      if (rawType && !cotisationType) warnings.push(`Type de cotisation non reconnu : ${rawType}`);

      const rawPhone = cellOf(clean, mapping.phoneColumn);
      const phone = rawPhone ? normalizePhone(rawPhone) : null;
      if (rawPhone && !phone) warnings.push(`Téléphone illisible : ${rawPhone}`);

      rows.push({
        sheet: sheet.name,
        sourceRow,
        firstName,
        lastName,
        promotion,
        phone,
        paymentMethod,
        cotisationType,
        paidOn,
        raw: clean,
        warnings,
      });
    });
  }

  const seen = new Map<string, number>();
  for (const row of rows) {
    const key = `${normalizeName(row.firstName)} ${normalizeName(row.lastName)}`;
    seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  const duplicates = [...seen.entries()].filter(([, n]) => n > 1).map(([k]) => k);

  return { rows, skipped, sections, duplicates };
}

function cellOf(row: Record<string, string>, column: string | undefined): string {
  return column ? (row[column] ?? "").trim() : "";
}

function readName(
  row: Record<string, string>,
  mapping: CotisationColumnMapping,
): { firstName: string; lastName: string } {
  if (mapping.nameMode === "SPLIT") {
    return {
      firstName: cellOf(row, mapping.firstNameColumn),
      lastName: cellOf(row, mapping.lastNameColumn),
    };
  }
  return splitFullName(cellOf(row, mapping.fullNameColumn), mapping.fullNameOrder ?? "LAST_FIRST");
}

/** The `fromRow` of the section a source line falls in, for override lookup. */
function sectionFor(sections: DateSection[], sourceRow: number): number | null {
  let found: number | null = null;
  for (const section of sections) {
    if (section.fromRow <= sourceRow) found = section.fromRow;
    else break;
  }
  return found;
}
