import { BadRequestException } from "@nestjs/common";
import * as XLSX from "xlsx";
import { cell, readWorkbook, MAX_IMPORT_ROWS } from "@common/spreadsheet/workbook";
import { readDateCell } from "@common/spreadsheet/dates";
import { TransactionDirection } from "@modules/treasury/transactions/dto/transaction.dto";

/**
 * The LCL account export, read by POSITION.
 *
 * There is no header row and no mapping step, which is the whole point: the
 * three imports that came before this one all open on a screen of dropdowns
 * asking a treasurer to explain their own spreadsheet, and that is the part
 * they told us was unusable. This layout is fixed, so the file is either the
 * statement we were promised or it is refused.
 *
 *   A  date, dd/mm/yyyy
 *   B  signed amount, French decimal comma ("300" and "-10,34" both occur)
 *   C  the bank's own operation type: "Virement", "Prélèvement", or empty
 *   D  the account number, but ONLY on the two balance lines
 *   E  label when money LEAVES  (debit)
 *   F  label when money ENTERS  (credit)
 *   G,H  unused
 *
 * First and last lines are the opening and closing balance of the period. They
 * are never imported as entries; they exist so the preview can say whether the
 * app agrees with the bank.
 *
 * Direction is carried twice, by the sign of B and by which of E/F is filled.
 * The sign wins, and a disagreement is a warning on the line rather than a
 * refusal: a statement the bank produced is a fact, and a parser that throws
 * out a real movement because its own cross-check is unhappy is worse than one
 * that flags it for a human.
 */

/** Column positions. Named because `row[5]` three screens down means nothing. */
const COL = { DATE: 0, AMOUNT: 1, TYPE: 2, ACCOUNT: 3, DEBIT_LABEL: 4, CREDIT_LABEL: 5 } as const;

/** `bank_entries.label` is `text`, but the DTO and the edit form both cap at 255. */
const LABEL_MAX = 255;

export interface ParsedStatementLine {
  /** 1-based line number in the source file, as a human reading it would count. */
  sourceRow: number;
  date: string;
  label: string;
  direction: TransactionDirection;
  /** Positive, two decimals, as a string. The sign lives in `direction`. */
  amount: string;
  operationType: string | null;
  /** Derived from the RAW line, so a correction in the preview does not move it. */
  fingerprint: string;
  warnings: string[];
}

export interface ParsedStatement {
  accountNumber: string;
  periodStart: string;
  periodEnd: string;
  /** Signed decimal strings: a bank balance may legitimately be negative. */
  openingBalance: string;
  closingBalance: string;
  /** Opening plus every movement, which should equal `closingBalance`. */
  computedClosing: string;
  /** False when the file does not add up, which means it is truncated or edited. */
  fileConsistent: boolean;
  lines: ParsedStatementLine[];
  skipped: { sourceRow: number; reason: string }[];
}

/**
 * "1 234,56" / "-10,34" / "300" to a JS number. Null when it is not a number.
 *
 * Strips every kind of space, including the non-breaking one banks like to use
 * as a thousands separator, which is invisible in a diff and parses as NaN.
 */
export function parseFrAmount(raw: string): number | null {
  // `\s` already covers the non-breaking and narrow non-breaking spaces a
  // bank uses as a thousands separator: it matches the whole Unicode Zs
  // category, not just ASCII. Spelling them out as \u00a0 / \u202f is worse
  // than redundant here, because eslint --fix rewrites those escapes into
  // the literal invisible characters and then flags its own output.
  const text = raw.replace(/\s/g, "").replace(",", ".");
  if (!text || !/^[+-]?\d+(\.\d+)?$/.test(text)) return null;
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
}

/**
 * The form a label is COMPARED in, never the form it is stored in.
 *
 * Accent- and case-insensitive with runs of whitespace collapsed, so that the
 * same movement typed by hand as "Abonnement formule Zen Pro" matches the
 * bank's "ABONNEMENT FORMULE ZEN PRO". Used for both the fingerprint and the
 * duplicate check, which must agree or the check is decorative.
 */
export function normalizeStatementLabel(label: string): string {
  return label.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/\s+/g, " ").trim().toUpperCase();
}

export function statementFingerprint(
  date: string,
  direction: TransactionDirection,
  amount: string,
  label: string,
): string {
  return `${date}|${direction}|${amount}|${normalizeStatementLabel(label)}`;
}

/** A balance line is the one carrying an account number in column D. */
function isBalanceRow(values: string[]): boolean {
  return values[COL.ACCOUNT]?.trim() !== "";
}

function readBalanceRow(
  values: string[],
  rawDate: unknown,
  sourceRow: number,
  which: string,
): { date: string; balance: string; accountNumber: string } {
  const date = readDateCell(rawDate);
  const balance = parseFrAmount(values[COL.AMOUNT] ?? "");
  const accountNumber = (values[COL.ACCOUNT] ?? "").trim();
  if (!date || balance === null || !accountNumber) {
    throw new BadRequestException(
      `Ce fichier ne ressemble pas à un relevé LCL. La ligne ${sourceRow} devrait porter le solde ${which} et le numéro de compte.`,
    );
  }
  return { date, balance: balance.toFixed(2), accountNumber };
}

export function parseBankStatement(buffer: Buffer): ParsedStatement {
  const wb = readWorkbook(buffer);
  const name = wb.SheetNames[0];
  const ws = name ? wb.Sheets[name] : undefined;
  if (!ws) throw new BadRequestException("Fichier vide ou illisible.");

  const grid = XLSX.utils.sheet_to_json<unknown[]>(ws, {
    header: 1,
    blankrows: true,
    defval: "",
  });

  // Blank rows are KEPT so the source line number stays true (see parseWorkbook's
  // note: a file starting at row 2 silently shifted every line by one), and the
  // offset comes from the sheet's own range rather than the array position.
  const range = ws["!ref"] ? XLSX.utils.decode_range(ws["!ref"]) : null;
  const firstRow = range ? range.s.r : 0;
  const firstCol = range ? range.s.c : 0;

  if (grid.length > MAX_IMPORT_ROWS) {
    throw new BadRequestException(
      `Ce fichier contient plus de ${MAX_IMPORT_ROWS} lignes. Importez un relevé par période plutôt qu'un export complet.`,
    );
  }

  const values = (i: number): string[] => (grid[i] ?? []).map((v) => cell(v));
  // Addressed through the worksheet, not the flattened grid: the cell OBJECT
  // carries the type that `readDateCell` needs to tell a real date cell from a
  // string. `sheet_to_json` has already thrown that away.
  const rawCell = (i: number, c: number): unknown =>
    ws[XLSX.utils.encode_cell({ r: firstRow + i, c: firstCol + c })];
  const sourceRowOf = (i: number): number => firstRow + i + 1;

  const filled = grid.map((_, i) => i).filter((i) => values(i).some((v) => v !== ""));
  if (filled.length < 3) {
    throw new BadRequestException(
      "Ce relevé ne contient aucun mouvement entre le solde d'ouverture et le solde de clôture.",
    );
  }

  const openIdx = filled[0];
  const closeIdx = filled[filled.length - 1];
  const open = readBalanceRow(
    values(openIdx),
    rawCell(openIdx, COL.DATE),
    sourceRowOf(openIdx),
    "d'ouverture",
  );
  const close = readBalanceRow(
    values(closeIdx),
    rawCell(closeIdx, COL.DATE),
    sourceRowOf(closeIdx),
    "de clôture",
  );

  const lines: ParsedStatementLine[] = [];
  const skipped: { sourceRow: number; reason: string }[] = [];

  for (const i of filled.slice(1, -1)) {
    const row = values(i);
    const sourceRow = sourceRowOf(i);

    if (isBalanceRow(row)) {
      skipped.push({ sourceRow, reason: "Ligne de solde intermédiaire" });
      continue;
    }

    const date = readDateCell(rawCell(i, COL.DATE));
    if (!date) {
      skipped.push({ sourceRow, reason: "Date illisible" });
      continue;
    }

    const signed = parseFrAmount(row[COL.AMOUNT] ?? "");
    if (signed === null) {
      skipped.push({ sourceRow, reason: "Montant illisible" });
      continue;
    }
    if (signed === 0) {
      skipped.push({ sourceRow, reason: "Montant nul" });
      continue;
    }

    const warnings: string[] = [];
    const direction = signed < 0 ? TransactionDirection.EXPENSE : TransactionDirection.INCOME;
    const debitLabel = (row[COL.DEBIT_LABEL] ?? "").trim();
    const creditLabel = (row[COL.CREDIT_LABEL] ?? "").trim();
    const operationType = (row[COL.TYPE] ?? "").trim() || null;

    if (debitLabel && creditLabel) {
      warnings.push("Un libellé est présent au débit ET au crédit.");
    }
    // Whichever column carries text is the label, whatever side it is on.
    //
    // There used to be a warning here when the sign and the filled column
    // disagreed, and it was wrong to ship: "Retrait DAB" lines trip it routinely
    // on real statements. It also could not mean anything, because the row
    // imports identically either way, the sign decides the direction and the
    // label is read from whichever side is filled. A warning a treasurer can
    // neither act on nor clear is how the warnings that DO matter get ignored.
    // File integrity is caught properly by `fileConsistent` instead.
    const sideLabel = direction === TransactionDirection.EXPENSE ? debitLabel : creditLabel;
    const otherLabel = direction === TransactionDirection.EXPENSE ? creditLabel : debitLabel;

    let label = sideLabel || otherLabel || operationType || "";
    if (!label) {
      label = "Opération sans libellé";
      warnings.push("Aucun libellé sur cette ligne.");
    }
    if (label.length > LABEL_MAX) {
      label = label.slice(0, LABEL_MAX);
      warnings.push("Libellé tronqué à 255 caractères.");
    }

    const amount = Math.abs(signed).toFixed(2);
    lines.push({
      sourceRow,
      date,
      label,
      direction,
      amount,
      operationType,
      fingerprint: statementFingerprint(date, direction, amount, label),
      warnings,
    });
  }

  const movementTotal = lines.reduce(
    (sum, l) =>
      sum + (l.direction === TransactionDirection.INCOME ? Number(l.amount) : -Number(l.amount)),
    0,
  );
  const computedClosing = (Number(open.balance) + movementTotal).toFixed(2);

  return {
    accountNumber: open.accountNumber,
    periodStart: open.date,
    periodEnd: close.date,
    openingBalance: open.balance,
    closingBalance: close.balance,
    computedClosing,
    // Money, so compared at the cent rather than with ===, which on floats is a
    // coin toss once a few hundred lines have been summed.
    fileConsistent: Math.abs(Number(computedClosing) - Number(close.balance)) < 0.005,
    lines,
    skipped,
  };
}

/** An entry already on the books, as the duplicate check needs to see it. */
export interface ExistingEntry {
  date: string;
  direction: string;
  amount: string;
  label: string;
}

export interface DuplicateFlags {
  /** Same day, sense, amount and wording as a live entry. */
  duplicate: boolean;
  /** Same day, sense and amount, but worded differently. */
  possibleDuplicate: boolean;
}

/**
 * Which statement lines are already on the books.
 *
 * A VALUE match, not a fingerprint match, and that is the whole point: the rows
 * this import replaces were typed by hand and carry no fingerprint at all, so a
 * fingerprint-only check would cheerfully import July a second time for exactly
 * the treasurer who needs this most.
 *
 * Each existing entry is CONSUMED by at most one line, so a statement listing a
 * movement twice against one recorded entry flags the first and offers the
 * second. Two tiers because a hand-typed line rarely reproduces the bank's
 * wording: an exact match is excluded by default, a same-day-same-amount match
 * is only flagged, because refusing it would hide real money behind a guess.
 */
export function flagDuplicates(
  lines: ParsedStatementLine[],
  existing: ExistingEntry[],
): DuplicateFlags[] {
  const exact = new Map<string, number>();
  const loose = new Map<string, number>();
  for (const e of existing) {
    const amount = Number(e.amount).toFixed(2);
    const key = statementFingerprint(e.date, e.direction as TransactionDirection, amount, e.label);
    exact.set(key, (exact.get(key) ?? 0) + 1);
    const looseKey = `${e.date}|${e.direction}|${amount}`;
    loose.set(looseKey, (loose.get(looseKey) ?? 0) + 1);
  }

  return lines.map((line) => {
    const looseKey = `${line.date}|${line.direction}|${line.amount}`;
    const exactLeft = exact.get(line.fingerprint) ?? 0;
    const duplicate = exactLeft > 0;
    if (duplicate) {
      exact.set(line.fingerprint, exactLeft - 1);
      loose.set(looseKey, Math.max(0, (loose.get(looseKey) ?? 0) - 1));
    }
    const looseLeft = loose.get(looseKey) ?? 0;
    const possibleDuplicate = !duplicate && looseLeft > 0;
    if (possibleDuplicate) loose.set(looseKey, looseLeft - 1);
    return { duplicate, possibleDuplicate };
  });
}
