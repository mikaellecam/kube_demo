import { describe, expect, it } from "vitest";
import { ensureCashRegister } from "./cash.service";
import type { Database } from "@common/database/database.module";
import type { TreasuryScope } from "@modules/treasury/scope";

const BOOKS = "umbrella-org" as TreasuryScope;

/**
 * Captures the writes instead of pretending to be Postgres.
 *
 * `lookups` is the answer each successive register SELECT gives, which is what
 * lets the lost-race case be stated: nothing, then somebody else's row.
 * `inserted` is what the INSERT returns, empty when `ON CONFLICT DO NOTHING`
 * swallowed it.
 */
function harness(opts: { lookups: { id: string }[][]; inserted?: { id: string }[] }) {
  const lookups = [...opts.lookups];
  let inserts = 0;

  const chain: Record<string, unknown> = {
    select: () => chain,
    from: () => chain,
    where: () => chain,
    orderBy: () => Promise.resolve(lookups.shift() ?? []),
    insert: () => ({
      values: () => {
        inserts += 1;
        const result: Record<string, unknown> = {
          onConflictDoNothing: () => result,
          returning: () => Promise.resolve(opts.inserted ?? [{ id: "caisse-new" }]),
        };
        return result;
      },
    }),
  };
  return { db: chain as unknown as Database, inserts: () => inserts };
}

describe("ensureCashRegister", () => {
  it("uses the caisse the books already have", async () => {
    const h = harness({ lookups: [[{ id: "caisse-1" }]] });
    await expect(ensureCashRegister(h.db, BOOKS)).resolves.toBe("caisse-1");
    expect(h.inserts()).toBe(0);
  });

  it("creates one when the books have never held cash", async () => {
    // The setting this replaced could be left empty, and an empty setting meant
    // the caisse leg was skipped in silence. Every case has an answer.
    const h = harness({ lookups: [[]] });
    await expect(ensureCashRegister(h.db, BOOKS)).resolves.toBe("caisse-new");
    expect(h.inserts()).toBe(1);
  });

  it("takes the winner's caisse when it loses the race", async () => {
    // Two concurrent ESPECES lines on books with no caisse yet. The loser's
    // insert hits `cash_registers_owner_uniq`, does nothing and returns no row;
    // under READ COMMITTED its next SELECT sees the winner's committed one.
    // Throwing here instead would fail a ledger write over a caisse that does
    // exist.
    const h = harness({ lookups: [[], [{ id: "caisse-winner" }]], inserted: [] });
    await expect(ensureCashRegister(h.db, BOOKS)).resolves.toBe("caisse-winner");
  });

  it("refuses to invent an id when there is no caisse and no row to fall back on", async () => {
    const h = harness({ lookups: [[], []], inserted: [] });
    await expect(ensureCashRegister(h.db, BOOKS)).rejects.toThrow(/caisse/i);
  });
});
