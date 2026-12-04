import * as XLSX from "xlsx";
import { normalizeName } from "@common/text/name-normalize";

/**
 * Reading a spreadsheet somebody else made.
 *
 * The format is not known in advance and will not be the same twice, so nothing
 * here assumes a layout. A file is turned into sheets of header-keyed rows, a
 * mapping is *suggested* from the headers by the caller, and a human confirms it
 * before anything is stored. Pure functions only, so the whole shape zoo is unit
 * testable without a file or a database.
 *
 * SheetJS reads .xlsx, .xls, .csv and .tsv through the same entry point, which
 * is also how a dashboard "paste from Excel" box works: it wraps the pasted text
 * in a .tsv File and posts it to the same route.
 *
 * Lives in `common/` because more than one module reads spreadsheets (`cotisants`
 * reads the rentrée cotisation sheet). Everything specific to a file (which
 * columns mean what) stays in the module that reads it.
 */

/** Hard ceiling on an import. A promo is a few hundred people. */
export const MAX_IMPORT_ROWS = 2000;

/** Private key carrying the source line number through the mapping step. */
export const ROW_KEY = "__row";

export type FullNameOrder = "LAST_FIRST" | "FIRST_LAST";

export interface ParsedSheet {
  name: string;
  headers: string[];
  /** Header-keyed rows, every value stringified through `cell`. */
  rows: Record<string, string>[];
  /**
   * The same grid, holding the untouched SheetJS *cell objects* (`{ t, v, w }`),
   * positionally aligned with `rows`.
   *
   * It exists for the one thing `rows` cannot represent: a date. `cell` renders a
   * Date through `toISOString()`, which in UTC+2 reports local midnight as the
   * PREVIOUS day, silently, for every row. A cotisation's date picks its treasury
   * batch and its ledger line, so a one-day slide there is a real accounting
   * error rather than a cosmetic one. `readDateCell` reads from here instead —
   * see `./dates`.
   */
  rawRows: Record<string, unknown>[];
}

export const cell = (v: unknown): string => {
  if (typeof v === "string") return v.trim();
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  // Anything that is not a primitive is not a name. Rendering it as
  // "[object Object]" would put that string in front of a student.
  if (typeof v === "number" || typeof v === "boolean" || typeof v === "bigint") return String(v);
  return "";
};

/**
 * Hand the buffer to SheetJS in whichever form preserves the accents.
 *
 * A .csv or .tsv read as bytes is decoded with SheetJS's default codepage
 * (Windows-1252), which turns every "é" in a French name list into mojibake,
 * silently and for every row. Decoding as UTF-8 first and passing a string
 * fixes that, and the strict decoder means a genuinely Windows-1252 export
 * still falls through to the byte reader rather than being mangled the other
 * way. Spreadsheets are containers, not text, so they skip this entirely: .xlsx
 * is a zip ("PK"), .xls a compound file, and neither decodes as UTF-8 anyway.
 */
export function readWorkbook(buffer: Buffer): XLSX.WorkBook {
  const opts = {
    // Formulas and HTML are not data. Disabling them keeps the parser away from
    // the parts of the format that have no business in a name list.
    cellFormula: false,
    cellHTML: false,
    // `raw: true` + `cellDates: false` together mean SheetJS NEVER interprets a
    // date for us. Both halves are load-bearing, and the lack of them cost a
    // real 289-line import that read as February and August.
    //
    // In a CSV, SheetJS detects date-shaped text and converts it ITSELF, month
    // first. The French `02/09/2026` (2 September) became 9 February before a
    // line of our own code ran, and `cellDates: false` alone does not stop it —
    // it just converts to a serial instead of a Date. Only `raw: true` hands
    // back the original string, which `readDateCell` then reads day-first, the
    // way the file was written.
    //
    // In a spreadsheet, a date cell is a NUMBER, and with `cellDates: false` it
    // stays one. A serial carries no timezone and no locale, so it cannot
    // drift; a Date can, and does (see the note at the top of ./dates).
    cellDates: false,
    raw: true,
  } as const;

  const isContainer = buffer.length > 1 && buffer[0] === 0x50 && buffer[1] === 0x4b;
  if (!isContainer) {
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(buffer).replace(/^\uFEFF/, "");
      return XLSX.read(text, { type: "string", ...opts });
    } catch {
      // Not UTF-8. Fall through and let SheetJS apply its own codepage.
    }
  }
  return XLSX.read(buffer, { type: "buffer", ...opts });
}

/**
 * Workbook to header-keyed rows.
 *
 * The header row is the first one carrying at least two non-empty cells, so a
 * leading title or a blank spacer row does not become the headers. Blank and
 * duplicate header names are repaired rather than rejected, because a file that
 * is 95% fine should not be bounced back over one merged cell.
 *
 * Blank rows are kept in the grid and skipped here rather than dropped by
 * SheetJS, and the line number is taken from the sheet's own range instead of
 * the array position. Both are about `__row` being TRUE. It is the number staff
 * read out to each other while reconciling against the spreadsheet, and a file
 * that starts at row 2 with an empty row 1 silently shifted every single line by
 * one.
 */
export function parseWorkbook(buffer: Buffer): ParsedSheet[] {
  const wb = readWorkbook(buffer);

  const sheets: ParsedSheet[] = [];
  for (const name of wb.SheetNames) {
    const ws = wb.Sheets[name];
    if (!ws) continue;
    const grid = XLSX.utils.sheet_to_json<unknown[]>(ws, {
      header: 1,
      blankrows: true,
      defval: "",
    });

    // Where the used range starts, 0-based. A sheet whose first row is empty
    // has a range starting at row 2, and `grid[0]` is that row, not row 1.
    const range = ws["!ref"] ? XLSX.utils.decode_range(ws["!ref"]) : null;
    const firstRow = range ? range.s.r : 0;
    const firstCol = range ? range.s.c : 0;
    const at = (i: number): unknown[] => grid[i] ?? [];

    const headerIdx = grid.findIndex(
      (row) => (row ?? []).filter((c) => cell(c) !== "").length >= 2,
    );
    if (headerIdx === -1) continue;

    const headers = dedupeHeaders(at(headerIdx).map(cell));
    const rows: Record<string, string>[] = [];
    const rawRows: Record<string, unknown>[] = [];
    for (let i = headerIdx + 1; i < grid.length && rows.length < MAX_IMPORT_ROWS; i++) {
      const values = at(i);
      if (values.every((v) => cell(v) === "")) continue;
      const row: Record<string, string> = {};
      const rawRow: Record<string, unknown> = {};
      headers.forEach((h, j) => {
        row[h] = cell(values[j]);
        // Addressed through the worksheet rather than `values[j]`, because the
        // cell OBJECT carries the display string and the cell type that
        // `readDateCell` needs; `sheet_to_json` has already thrown both away.
        rawRow[h] = ws[XLSX.utils.encode_cell({ r: firstRow + i, c: firstCol + j })];
      });
      // 1-based, and counted in the source file so it matches what staff see
      // when they open the spreadsheet.
      row[ROW_KEY] = String(firstRow + i + 1);
      rows.push(row);
      rawRows.push(rawRow);
    }
    sheets.push({ name, headers, rows, rawRows });
  }
  return sheets;
}

/**
 * "" → "Colonne 3"; a repeated header → "Nom (2)". Positions must stay stable.
 *
 * Pre-seeded with the private `__row` key so a file that really does carry a
 * column called `__row` is renamed rather than silently overwriting the line
 * number every row is reconciled by.
 */
export function dedupeHeaders(raw: string[]): string[] {
  const seen = new Map<string, number>([[ROW_KEY, 1]]);
  return raw.map((h, i) => {
    const base = h === "" ? `Colonne ${i + 1}` : h;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return n === 1 ? base : `${base} (${n})`;
  });
}

/**
 * Find the column a hint list describes, exact matches first.
 *
 * `exclude` matters where two hints overlap: "prénom" CONTAINS "nom", so on a
 * file headed "Prénom élève" / "Nom élève" a surname hunt that did not exclude
 * the first-name column would land on it.
 */
export function findHeader(
  headers: string[],
  hints: string[],
  exclude: (string | undefined)[] = [],
): string | undefined {
  const normalised = headers
    .filter((h) => !exclude.includes(h))
    .map((h) => ({ h, n: normalizeName(h) }));
  // Exact first: "nom" must not lose to "nom de famille" just because the
  // latter appears earlier in the sheet.
  for (const hint of hints) {
    const hit = normalised.find((x) => x.n === hint);
    if (hit) return hit.h;
  }
  for (const hint of hints) {
    const hit = normalised.find((x) => x.n.includes(hint));
    if (hit) return hit.h;
  }
  return undefined;
}

/**
 * Split one "NOM Prénom" cell.
 *
 * Order of preference:
 *   1. a comma, which is unambiguous ("Dupont, Jean");
 *   2. ALL-CAPS tokens, the near-universal French convention for the surname,
 *      and the only signal that survives a name being in an unexpected order;
 *   3. the order the user picked in the mapping step.
 *
 * Runs on the ORIGINAL string, before normalisation, because step 2 needs the
 * case that normalisation throws away.
 */
export function splitFullName(
  value: string,
  order: FullNameOrder,
): { firstName: string; lastName: string } {
  const text = value.replace(/\s+/g, " ").trim();
  if (!text) return { firstName: "", lastName: "" };

  const comma = text.indexOf(",");
  if (comma > 0) {
    return {
      lastName: text.slice(0, comma).trim(),
      firstName: text.slice(comma + 1).trim(),
    };
  }

  const parts = text.split(" ");
  if (parts.length === 1) return { firstName: "", lastName: parts[0] };

  const isCaps = (t: string) => t === t.toUpperCase() && t !== t.toLowerCase();
  const caps = parts.filter(isCaps);
  if (caps.length > 0 && caps.length < parts.length) {
    return {
      lastName: caps.join(" "),
      firstName: parts.filter((t) => !isCaps(t)).join(" "),
    };
  }

  if (order === "LAST_FIRST") {
    return { lastName: parts[0], firstName: parts.slice(1).join(" ") };
  }
  return { firstName: parts.slice(0, -1).join(" "), lastName: parts[parts.length - 1] };
}
