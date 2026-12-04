import { describe, expect, it } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import { RECONCILIATION_STATUS, SETTLED } from "./transactions.service";

const render = (fragment: Parameters<PgDialect["sqlToQuery"]>[0]) =>
  new PgDialect().sqlToQuery(fragment).sql;

/*
  One question, asked from two places on the same row.

  `?reconciled=false` decides whether the rapprochement drawer offers a ledger
  line, and the "Rapproché" column decides what tick the treasurer sees on it.
  A copy of the predicate that drifted would put a green tick on a line the
  drawer still offers, which reads as the data being wrong rather than as two
  pieces of SQL disagreeing.
*/
describe("reconciliation status", () => {
  it("is derived from the very predicate the reconciled filter uses", () => {
    expect(render(RECONCILIATION_STATUS)).toContain(render(SETTLED));
  });

  it("ignores links to an archived bank entry", () => {
    // Both sides count only live statement lines: a reconciliation row outlives
    // the soft delete of its bank entry, and a deleted movement explains nothing.
    expect(render(SETTLED)).toContain('be."deleted_at" IS NULL');
    expect(render(RECONCILIATION_STATUS)).toContain('be."deleted_at" IS NULL');
  });
});
