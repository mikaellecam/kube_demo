import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const SRC = join(__dirname, "../..");

/**
 * Every query on an owned treasury table must say WHOSE BOOKS it means.
 *
 * `owner_org_id` (migration 0092) separates the BDE's ledger from an
 * association's own. `tsc` polices the WRITE side for free, because the column
 * is NOT NULL with no default and Drizzle's `$inferInsert` therefore demands it
 * at every insert. Reads get no such help: a forgotten predicate silently
 * publishes an association's private accounts into the BDE's Bilan, which is
 * exactly what the A&C treasury scope forbids.
 *
 * Passing a `TreasuryScope` into a method is not enough either. The compiler
 * checks that the argument arrives, never that all three queries inside the
 * method use it. That gap is what this spec closes, so it walks the source.
 *
 * WHEN THIS FAILS: a query on one of these tables has no owner predicate. Add
 * `eq(<table>.ownerOrgId, books)` (or, for `cash_movements`, the register
 * subquery). Only pin it in EXPECTED below if it is genuinely reached through a
 * foreign key from an already-scoped row, and say why.
 */

/**
 * Drizzle identifiers for the tables that carry (or inherit) an owner.
 *
 * `reconciliations` gained one in migration 0093, where it is the pivot the
 * composite foreign keys hang off. It is listed because the un-reconcile path
 * queries it directly, and that path used to take a bare id.
 */
const OWNED = [
  "transactions",
  "bankEntries",
  "bankAccountConfig",
  "cashRegisters",
  "reconciliations",
] as const;
/** No owner column of its own: it scopes through `cash_registers`. */
const VIA_REGISTER = "cashMovements";

/**
 * Statements that legitimately carry no owner predicate, as file -> count.
 *
 * Every entry is reached by a foreign key from a row that was already scoped,
 * so the owner is settled before the query runs and repeating it would be
 * noise. A count that no longer matches means a query was added or removed:
 * re-read it rather than bumping the number.
 */
const EXPECTED: Record<string, number> = {
  // Three reached through `cotisationBatches.transactionId`, including the
  // reconciliation probe that decides whether a batch is settled. A cotisation
  // batch is BDE-only by construction, the stand collects for the BDE, so the
  // owner is settled before any of these run and repeating it would add length,
  // not safety.
  //
  // Was 5. The two `cash_movements` queries keyed on a batch id are gone: the
  // caisse leg is no longer written here, it is written once for every ledger
  // line by `TransactionCashLegService` below.
  "modules/treasury/transactions/services/cotisation-batches.service.ts": 3,
  // One, reached through `permanenceBatches.transactionId`. A permanence stand
  // is BDE-only for the same reason. Was 2, for the same reason as above.
  "modules/treasury/transactions/services/permanence-import.service.ts": 1,
  // Three against `cash_movements`, all keyed on (source_type, source_id) where
  // source_id is a `transactions.id` the CALLER already scoped: the row is
  // fetched, archived or updated through the ledger line it mirrors, never
  // looked up on its own. The one query that starts from nothing is the caisse
  // lookup, and it moved to `ensureCashRegister` in `cash/services/cash.service.ts`
  // with migration 0108. It names `cashRegisters.ownerOrgId`, so it is scoped
  // and needs no entry here.
  "modules/treasury/transactions/services/transaction-cash-leg.service.ts": 3,
  // FK-existence counts before a HARD delete. Deliberately unscoped: scoping
  // them would let a BDE admin permanently delete a spending entity that an
  // association's transactions still reference, silently NULLing them through
  // `ON DELETE SET NULL`.
  "modules/organizations/services/spending-entities.service.ts": 2,
};

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    if (!entry.name.endsWith(".ts") || entry.name.endsWith(".spec.ts")) return [];
    return [full];
  });
}

/**
 * Split into statements. Drizzle chains are written as one `;`-terminated
 * expression throughout this repo, and the raw `sql` templates carry no `;` of
 * their own, so this lines up with one query per chunk.
 */
function statements(src: string): string[] {
  return src.split(";");
}

/**
 * Does this chunk start a READ or an UPDATE against a table we own?
 *
 * `.insert()` is deliberately not listed. The owner column is NOT NULL with no
 * default, so `$inferInsert` already makes it a required field and `tsc` fails
 * at any insert that omits it. Re-checking that here by regex would be weaker
 * than the check the compiler is already doing.
 */
function touchedTables(chunk: string): string[] {
  const hit: string[] = [];
  for (const table of [...OWNED, VIA_REGISTER]) {
    const re = new RegExp(`\\.(?:from|update|delete)\\(\\s*${table}\\s*[,)]`);
    // Raw `db.execute` interpolates the table instead of calling `.from()`.
    const raw = new RegExp(`FROM \\$\\{${table}\\}`);
    if (re.test(chunk) || raw.test(chunk)) hit.push(table);
  }
  return hit;
}

/**
 * Is the owner accounted for? Either stated inline, or delegated to a `where` /
 * `conditions` built elsewhere in the same method, which the seed check below
 * covers separately.
 */
function isScoped(chunk: string, tables: string[]): boolean {
  const inline = tables.some(
    (t) =>
      chunk.includes(`${t}.ownerOrgId`) ||
      (t === VIA_REGISTER && chunk.includes("cashRegisters.ownerOrgId")),
  );
  const delegated =
    /\.where\(\s*where\s*\)/.test(chunk) ||
    /WHERE \$\{where\}/.test(chunk) ||
    // Extra predicates after the spread only narrow it further.
    /\.where\(\s*and\(\.\.\.conditions\b/.test(chunk);
  return inline || delegated;
}

describe("treasury owner scoping", () => {
  const files = sourceFiles(join(SRC, "modules"));

  it("finds the treasury services it is meant to be guarding", () => {
    // A rename or a moved folder would otherwise make this whole spec vacuous.
    const guarded = files.filter((f) => statements(readFileSync(f, "utf8")).some(touchedTables));
    expect(guarded.length).toBeGreaterThanOrEqual(8);
  });

  it("scopes every query on an owned table to a set of books", () => {
    const unguarded: Record<string, number> = {};
    const samples: string[] = [];

    for (const file of files) {
      const rel = file.slice(SRC.length + 1);
      const src = readFileSync(file, "utf8");
      for (const chunk of statements(src)) {
        const tables = touchedTables(chunk);
        if (tables.length === 0) continue;
        if (isScoped(chunk, tables)) continue;
        unguarded[rel] = (unguarded[rel] ?? 0) + 1;
        if (!EXPECTED[rel]) samples.push(`${rel}: ${chunk.trim().slice(0, 120)}`);
      }
    }

    expect(unguarded, samples.join("\n\n")).toEqual(EXPECTED);
  });

  it("seeds every filter array with the owner, so the shared `where` is scoped", () => {
    // `list()` builds `conditions`, derives `where`, then reuses it for the rows,
    // the window function and the count. Scoping the seed scopes all three;
    // missing it unscopes all three at once.
    const offenders: string[] = [];
    for (const file of files) {
      const rel = file.slice(SRC.length + 1);
      const src = readFileSync(file, "utf8");
      if (!statements(src).some((c) => touchedTables(c).length > 0)) continue;
      for (const m of src.matchAll(/const conditions: SQL\[\] = \[([\s\S]*?)\];/g)) {
        const seed = m[1];
        // Only seeds that filter an owned table. These services also build
        // filter arrays for `expense_reports` and `spending_entities`, which
        // carry no owner of their own.
        if (![...OWNED, VIA_REGISTER].some((t) => seed.includes(`${t}.`))) continue;
        const scoped = /\.ownerOrgId,\s*books/.test(seed) || /cashRegisters\.ownerOrgId/.test(seed);
        if (!scoped) offenders.push(`${rel}: ${seed.trim().slice(0, 100)}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
