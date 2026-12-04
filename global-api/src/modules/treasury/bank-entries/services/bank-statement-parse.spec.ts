import { describe, expect, it } from "vitest";
import {
  flagDuplicates,
  normalizeStatementLabel,
  parseBankStatement,
  parseFrAmount,
  statementFingerprint,
} from "./bank-statement-parse";
import { TransactionDirection } from "@modules/treasury/transactions/dto/transaction.dto";

/**
 * The bytes of the real LCL export
 * (`Documentation/T_cpte_08800_705189J_du_01-07-2026_au_31-07-2026.csv`),
 * reproduced exactly: UTF-8 BOM, ";" separator, no header row, no trailing
 * newline, 4 fields on the balance lines and 8 on the movements.
 *
 * Written as raw text rather than assembled with SheetJS on purpose. The
 * cotisation import was burned by a suite that built .xlsx workbooks with real
 * Date objects and therefore never exercised the CSV text path, where SheetJS
 * reads dates MONTH-FIRST. That path is the one under test here.
 */
const REAL_FILE =
  "﻿01/07/2026;34095,78;;08800 705189J\n" +
  "01/07/2026;-10,34;Prélèvement;;ABONNEMENT FORMULE ZEN PRO;;;\n" +
  "01/07/2026;-30,54;;;RESULTAT ARRETE COMPTE 30062026;;;\n" +
  "01/07/2026;-4,27;Prélèvement;;ABON LCL ACCESS 004,27EUR;;;\n" +
  "24/07/2026;300;Virement;;;CHEER PREST MATCH FACT DU 11 07;;\n" +
  "31/07/2026;34350,63;;08800 705189J";

const buf = (text: string): Buffer => Buffer.from(text, "utf8");

describe("parseFrAmount", () => {
  it("reads the French comma, a bare integer and a signed value", () => {
    expect(parseFrAmount("34095,78")).toBe(34095.78);
    expect(parseFrAmount("300")).toBe(300);
    expect(parseFrAmount("-10,34")).toBe(-10.34);
  });

  it("survives the separators a bank actually emits", () => {
    // A non-breaking space is invisible in a diff and parses as NaN untreated.
    expect(parseFrAmount("1 234,56")).toBe(1234.56);
    expect(parseFrAmount("1 234,56")).toBe(1234.56);
  });

  it("refuses anything that is not a number", () => {
    expect(parseFrAmount("")).toBeNull();
    expect(parseFrAmount("Virement")).toBeNull();
    expect(parseFrAmount("08800 705189J")).toBeNull();
  });
});

describe("normalizeStatementLabel", () => {
  it("matches a hand-typed line against the bank's shouting", () => {
    expect(normalizeStatementLabel("Abonnement  formule Zen Pro")).toBe(
      normalizeStatementLabel("ABONNEMENT FORMULE ZEN PRO"),
    );
  });

  it("ignores accents, which the bank drops and a human does not", () => {
    expect(normalizeStatementLabel("Prélèvement")).toBe(normalizeStatementLabel("PRELEVEMENT"));
  });
});

describe("parseBankStatement, on the real LCL export", () => {
  const parsed = parseBankStatement(buf(REAL_FILE));

  it("reads the period and the account number off the balance lines", () => {
    expect(parsed.accountNumber).toBe("08800 705189J");
    expect(parsed.periodStart).toBe("2026-07-01");
    expect(parsed.periodEnd).toBe("2026-07-31");
    expect(parsed.openingBalance).toBe("34095.78");
    expect(parsed.closingBalance).toBe("34350.63");
  });

  it("reads dates DAY-first, which is the whole trap", () => {
    // SheetJS reads a date-shaped CSV cell month-first unless raw:true is set,
    // so "01/07/2026" silently became 7 January on the cotisation import.
    expect(parsed.lines.every((l) => l.date.startsWith("2026-07"))).toBe(true);
    expect(parsed.periodStart).not.toBe("2026-01-07");
  });

  it("keeps the four movements and drops the two balance lines", () => {
    expect(parsed.lines).toHaveLength(4);
    expect(parsed.skipped).toHaveLength(0);
    expect(parsed.lines.map((l) => l.sourceRow)).toEqual([2, 3, 4, 5]);
  });

  it("stores amounts positive with the sign carried by direction", () => {
    expect(parsed.lines[0]).toMatchObject({
      date: "2026-07-01",
      label: "ABONNEMENT FORMULE ZEN PRO",
      direction: TransactionDirection.EXPENSE,
      amount: "10.34",
      operationType: "Prélèvement",
    });
    expect(parsed.lines[3]).toMatchObject({
      date: "2026-07-24",
      label: "CHEER PREST MATCH FACT DU 11 07",
      direction: TransactionDirection.INCOME,
      amount: "300.00",
      operationType: "Virement",
    });
  });

  it("takes the label from column E on a debit and column F on a credit", () => {
    expect(parsed.lines[0].label).toBe("ABONNEMENT FORMULE ZEN PRO");
    expect(parsed.lines[3].label).toBe("CHEER PREST MATCH FACT DU 11 07");
  });

  it("leaves operationType null when the bank names no type", () => {
    expect(parsed.lines[1]).toMatchObject({
      label: "RESULTAT ARRETE COMPTE 30062026",
      operationType: null,
      amount: "30.54",
    });
  });

  it("flags no warnings on a clean file", () => {
    expect(parsed.lines.flatMap((l) => l.warnings)).toEqual([]);
  });

  it("agrees with the bank: opening plus movements equals closing", () => {
    expect(parsed.computedClosing).toBe("34350.63");
    expect(parsed.fileConsistent).toBe(true);
  });

  it("fingerprints each line distinctly and reproducibly", () => {
    const again = parseBankStatement(buf(REAL_FILE));
    expect(parsed.lines.map((l) => l.fingerprint)).toEqual(again.lines.map((l) => l.fingerprint));
    expect(new Set(parsed.lines.map((l) => l.fingerprint)).size).toBe(4);
    expect(parsed.lines[3].fingerprint).toBe(
      statementFingerprint(
        "2026-07-24",
        TransactionDirection.INCOME,
        "300.00",
        "CHEER PREST MATCH FACT DU 11 07",
      ),
    );
  });
});

describe("parseBankStatement, edge cases", () => {
  it("keeps source line numbers true when the file starts with a blank row", () => {
    const parsed = parseBankStatement(buf("\n" + REAL_FILE.replace("﻿", "")));
    // The opening balance is now on line 2, so the first movement is line 3.
    expect(parsed.lines[0].sourceRow).toBe(3);
  });

  it("reports a file that does not add up without refusing it", () => {
    const tampered = REAL_FILE.replace("34350,63", "99999,99");
    const parsed = parseBankStatement(buf(tampered));
    expect(parsed.fileConsistent).toBe(false);
    expect(parsed.computedClosing).toBe("34350.63");
    expect(parsed.lines).toHaveLength(4);
  });

  it("imports a Retrait DAB cleanly when its label sits on the other side", () => {
    // A debit whose label sits in the credit column, which real LCL statements
    // do. No warning: the sign decides the direction and the label is read from
    // whichever column is filled, so the row lands exactly as it should.
    const odd =
      "\ufeff01/07/2026;100,00;;08800 705189J\n" +
      "02/07/2026;-25,00;Retrait DAB;;;RETRAIT DAB 02/07;;\n" +
      "03/07/2026;75,00;;08800 705189J";
    const parsed = parseBankStatement(buf(odd));
    expect(parsed.lines).toHaveLength(1);
    expect(parsed.lines[0]).toMatchObject({
      direction: TransactionDirection.EXPENSE,
      amount: "25.00",
      label: "RETRAIT DAB 02/07",
      operationType: "Retrait DAB",
    });
    expect(parsed.lines[0].warnings).toEqual([]);
    expect(parsed.fileConsistent).toBe(true);
  });

  it("skips a zero-amount line rather than writing an entry nothing can edit", () => {
    const withZero =
      "﻿01/07/2026;100,00;;08800 705189J\n" +
      "02/07/2026;0;Virement;;RIEN;;;\n" +
      "03/07/2026;100,00;;08800 705189J";
    const parsed = parseBankStatement(buf(withZero));
    expect(parsed.lines).toHaveLength(0);
    expect(parsed.skipped).toEqual([{ sourceRow: 2, reason: "Montant nul" }]);
  });

  it("refuses a file whose first line is not a balance line", () => {
    // A headered export from elsewhere, with enough rows to get past the
    // "no movements" guard, so this exercises the balance-line check itself.
    const notAStatement =
      "﻿Date;Montant;Type;Libelle\n" +
      "01/07/2026;-10,34;Prélèvement;;ABC;;;\n" +
      "02/07/2026;-5,00;Virement;;DEF;;;";
    expect(() => parseBankStatement(buf(notAStatement))).toThrow(/relevé LCL/);
  });

  it("refuses a statement with no movements at all", () => {
    const empty = "﻿01/07/2026;100,00;;08800 705189J\n31/07/2026;100,00;;08800 705189J";
    expect(() => parseBankStatement(buf(empty))).toThrow(/aucun mouvement/);
  });
});

describe("flagDuplicates", () => {
  const parsed = parseBankStatement(buf(REAL_FILE));
  const asEntry = (l: (typeof parsed.lines)[number]) => ({
    date: l.date,
    direction: l.direction as string,
    amount: l.amount,
    label: l.label,
  });

  it("flags nothing against empty books", () => {
    expect(flagDuplicates(parsed.lines, []).every((f) => !f.duplicate)).toBe(true);
  });

  it("flags every line when the same statement is already imported", () => {
    const flags = flagDuplicates(parsed.lines, parsed.lines.map(asEntry));
    expect(flags.every((f) => f.duplicate)).toBe(true);
  });

  it("catches a hand-typed entry, which carries no fingerprint at all", () => {
    // The whole reason detection is a value match: the treasurer already typed
    // this line in by hand, in the bank's own wording.
    const flags = flagDuplicates(parsed.lines, [asEntry(parsed.lines[3])]);
    expect(flags[3].duplicate).toBe(true);
    expect(flags.filter((f) => f.duplicate)).toHaveLength(1);
  });

  it("consumes each existing entry once, so a real second occurrence survives", () => {
    // The bank listed the same movement twice; the books hold it once. The
    // first is a duplicate, the second is money that still has to land.
    const twice = [parsed.lines[3], { ...parsed.lines[3], sourceRow: 99 }];
    const flags = flagDuplicates(twice, [asEntry(parsed.lines[3])]);
    expect(flags[0].duplicate).toBe(true);
    expect(flags[1].duplicate).toBe(false);
  });

  it("only warns when the amount matches but the wording does not", () => {
    // A hand-typed line the treasurer worded their own way. Flagged, never
    // excluded on its own: dropping it would hide real money behind a guess.
    const reworded = { ...asEntry(parsed.lines[3]), label: "Prestation match CHEER" };
    const flags = flagDuplicates(parsed.lines, [reworded]);
    expect(flags[3]).toEqual({ duplicate: false, possibleDuplicate: true });
  });

  it("ignores an entry of the same amount on a different day", () => {
    const elsewhere = { ...asEntry(parsed.lines[3]), date: "2026-09-24" };
    const flags = flagDuplicates(parsed.lines, [elsewhere]);
    expect(flags.every((f) => !f.duplicate && !f.possibleDuplicate)).toBe(true);
  });
});

describe("operation type is free text, and direction comes only from the sign", () => {
  /** A statement carrying all five types LCL is known to emit, plus an unknown one. */
  const types = ["Virement", "Carte", "Retrait DAB", "Versement", "Prélèvement", "Chose Nouvelle"];
  const file =
    "﻿01/08/2026;1000,00;;08800 705189J\n" +
    types
      .map((t, i) =>
        i % 2 === 0
          ? `0${i + 2}/08/2026;-${i + 1},00;${t};;SORTIE ${i};;;`
          : `0${i + 2}/08/2026;${i + 1},00;${t};;;ENTREE ${i};;`,
      )
      .join("\n") +
    "\n30/08/2026;1003,00;;08800 705189J";

  const parsed = parseBankStatement(buf(file));

  it("passes every type through untouched, including one nobody listed", () => {
    expect(parsed.lines.map((l) => l.operationType)).toEqual(types);
  });

  it("reads debit or credit from the sign, never from the type", () => {
    // "Versement" is money in and "Retrait DAB" money out, but the parser is
    // told neither: it only ever looks at the sign, which is why an unknown
    // type costs nothing.
    expect(parsed.lines.map((l) => l.direction)).toEqual([
      "EXPENSE",
      "INCOME",
      "EXPENSE",
      "INCOME",
      "EXPENSE",
      "INCOME",
    ]);
  });

  it("stores an empty type column as null rather than inventing one", () => {
    const noType =
      "﻿01/08/2026;100,00;;08800 705189J\n" +
      "02/08/2026;-30,54;;;RESULTAT ARRETE COMPTE;;;\n" +
      "30/08/2026;69,46;;08800 705189J";
    expect(parseBankStatement(buf(noType)).lines[0].operationType).toBeNull();
  });
});
