import * as XLSX from "xlsx";

/**
 * Reading a date out of a spreadsheet cell, without the timezone slide.
 *
 * `cell()` in `./workbook` renders every value as a string, and for a Date it
 * does `toISOString().slice(0, 10)`. SheetJS builds a date cell at LOCAL
 * midnight, so in Europe/Paris a cell reading 05/09/2026 arrives as
 * `2026-09-04T22:00:00.000Z` and that slice reports **2026-09-04**. One day
 * early, silently, for every row in the file. (Verified, not assumed: the same
 * class of bug as the `write-excel-file` export path.)
 *
 * That is cosmetic in a name list and an accounting error here, because a
 * cotisation's date chooses its treasury batch and the dated ledger line the
 * treasurer reconciles against the bank. So dates never go through `cell()`.
 *
 * Precedence below is by how much the source can be trusted, most first:
 *
 *  - a typed date cell (`t: "d"`) → the LOCAL getters, because that is the
 *    calendar day SheetJS encoded. The UTC getters give the wrong day here;
 *    they look more principled and are not.
 *  - a number → an Excel serial through `XLSX.SSF.parse_date_code`, which
 *    returns `{ y, m, d }` with no Date and therefore no zone at all.
 *  - a string → French order first. A blank sheet cell is not a date.
 *
 * The cell's display string `w` is deliberately NOT used. It follows whatever
 * locale wrote the file, so the same day can read "05/09/2026" or "9/5/26", and
 * nothing in the value says which convention is in force.
 */

/**
 * `XLSX.SSF` ships untyped (`any`), which would make every use of it an unsafe
 * call. Narrowed once here, at the boundary, so the rest of the file is checked
 * normally. Only the one function this module needs is declared.
 */
interface SsfDateParts {
  y: number;
  m: number;
  d: number;
}
const ssf = XLSX.SSF as unknown as {
  parse_date_code(value: number): SsfDateParts | null | undefined;
};

/** A SheetJS cell object, as it appears in `ParsedSheet.rawRows`. */
interface SheetCell {
  t?: string;
  v?: unknown;
}

function isSheetCell(value: unknown): value is SheetCell {
  return typeof value === "object" && value !== null && ("v" in value || "t" in value);
}

/** Zero-padded `YYYY-MM-DD`, or null when the parts are not a real calendar day. */
function toIsoDate(y: number, m: number, d: number): string | null {
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) return null;
  if (y < 1900 || y > 2200 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  // Rejects 31/02 and friends: a real day survives the round trip.
  const probe = new Date(Date.UTC(y, m - 1, d));
  if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== m - 1 || probe.getUTCDate() !== d) {
    return null;
  }
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** A JS Date as the calendar day it reads as LOCALLY. See the note above. */
function fromDate(value: Date): string | null {
  if (Number.isNaN(value.getTime())) return null;
  return toIsoDate(value.getFullYear(), value.getMonth() + 1, value.getDate());
}

/**
 * An Excel serial. Bounded to a plausible window so a phone number or an amount
 * that happens to sit in the date column is refused rather than rendered as a
 * date in the 1900s.
 */
function fromSerial(value: number): string | null {
  if (!Number.isFinite(value) || value < 20000 || value > 80000) return null;
  const parts = ssf.parse_date_code(value);
  if (!parts) return null;
  return toIsoDate(parts.y, parts.m, parts.d);
}

/**
 * A typed date. French order first, because that is the file we are reading;
 * `YYYY-MM-DD` is accepted too since it is unambiguous either way.
 */
function fromString(value: string): string | null {
  const text = value.trim();
  if (!text) return null;

  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(text);
  if (iso) return toIsoDate(Number(iso[1]), Number(iso[2]), Number(iso[3]));

  const fr = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/.exec(text);
  if (fr) {
    const rawYear = Number(fr[3]);
    // "26" is this century. The sheet is a cotisation register, not an archive.
    const year = fr[3].length === 2 ? 2000 + rawYear : rawYear;
    return toIsoDate(year, Number(fr[2]), Number(fr[1]));
  }

  return null;
}

/**
 * `YYYY-MM-DD` for anything that is a date, null for anything that is not.
 *
 * Accepts a raw SheetJS cell object (what `ParsedSheet.rawRows` holds), or a
 * bare Date / number / string, so it is callable from a unit test without a
 * workbook.
 */
export function readDateCell(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;

  if (isSheetCell(raw)) return readDateCell(raw.v);

  if (raw instanceof Date) return fromDate(raw);
  if (typeof raw === "number") return fromSerial(raw);
  if (typeof raw === "string") return fromString(raw);

  return null;
}
