import { describe, expect, it } from "vitest";
import { TransactionCashLegService } from "./transaction-cash-leg.service";
import type { Database } from "@common/database/database.module";
import type { Transaction } from "../entities/transaction.schema";
import type { TreasuryScope } from "@modules/treasury/scope";
import { cashRegisters } from "@modules/treasury/cash/entities/cash.schema";

const BOOKS = "umbrella-org" as TreasuryScope;

type Write =
  | { op: "insert"; table: "cash_movements" | "cash_registers"; values: Record<string, unknown> }
  | { op: "update"; values: Record<string, unknown> };

/**
 * Captures what the service writes instead of pretending to be Postgres.
 *
 * `mirrored` is the movement that already exists for the line (null for none),
 * `registers` the books' caisse (empty for books that have never held cash).
 * Everything the service does is then observable as a list of writes, which is
 * the only thing that matters here: whether the caisse ends up agreeing with
 * the ledger.
 */
function harness(opts: {
  mirrored?: { id: string; cashRegisterId: string } | null;
  registers?: { id: string }[];
}) {
  const writes: Write[] = [];
  const registers = opts.registers ?? [{ id: "caisse-1" }];
  let selects = 0;

  const chain: Record<string, unknown> = {
    select: () => chain,
    from: () => chain,
    orderBy: () => Promise.resolve(registers),
    limit: () => Promise.resolve(opts.mirrored ? [opts.mirrored] : []),
    where: () => {
      // First select is the mirror lookup (ends in `.limit()`), any later one is
      // the register lookup (ends in `.orderBy()`).
      selects += 1;
      return chain;
    },
    insert: (table: unknown) => ({
      values: (values: Record<string, unknown>) => {
        // Compared by reference against the real schema object: a string match
        // on the table name silently mislabels every write.
        const table_ = table === cashRegisters ? "cash_registers" : "cash_movements";
        writes.push({ op: "insert", table: table_ as "cash_registers", values });
        const result: Record<string, unknown> = {
          // The register insert carries it; the movement insert does not. Both
          // shapes have to resolve off the same double.
          onConflictDoNothing: () => result,
          returning: () => Promise.resolve([{ id: "caisse-new" }]),
          then: (r: (v: unknown) => void) => Promise.resolve(undefined).then(r),
        };
        return result;
      },
    }),
    update: () => ({
      set: (values: Record<string, unknown>) => {
        writes.push({ op: "update", values });
        return { where: () => Promise.resolve(undefined) };
      },
    }),
  };
  return { db: chain as unknown as Database, writes, selects: () => selects };
}

const line = (over: Partial<Transaction> = {}): Transaction =>
  ({
    id: "tx-1",
    ownerOrgId: BOOKS,
    date: "2026-09-21",
    label: "Achat boissons",
    direction: "EXPENSE",
    amount: "40.00",
    paymentMethod: "ESPECES",
    sourceType: null,
    createdBy: "user-1",
    updatedBy: null,
    deletedAt: null,
    ...over,
  }) as Transaction;

const service = (db: Database) => new TransactionCashLegService(db);

describe("the caisse leg of a ledger line", () => {
  it("creates the movement for a cash expense, as a sortie", async () => {
    const h = harness({ mirrored: null });
    await service(h.db).sync(h.db, line());

    expect(h.writes).toHaveLength(1);
    const [w] = h.writes;
    expect(w).toMatchObject({
      op: "insert",
      values: {
        cashRegisterId: "caisse-1",
        date: "2026-09-21",
        description: "Achat boissons",
        amountIn: "0",
        amountOut: "40.00",
        sourceType: "TRANSACTION",
        sourceId: "tx-1",
      },
    });
  });

  it("creates it as an entrée for a cash recette", async () => {
    const h = harness({ mirrored: null });
    await service(h.db).sync(h.db, line({ direction: "INCOME", amount: "300.00" }));
    expect(h.writes[0].values).toMatchObject({ amountIn: "300.00", amountOut: "0" });
  });

  it("writes nothing at all for a line that is not cash", async () => {
    // The bank side of the books is the LCL statement, not the caisse. A
    // virement that credited a register would double-count on every control.
    const h = harness({ mirrored: null });
    await service(h.db).sync(h.db, line({ paymentMethod: "VIREMENT" }));
    expect(h.writes).toEqual([]);
  });

  it("archives the movement when a cash line is switched to virement", async () => {
    const h = harness({ mirrored: { id: "mv-1", cashRegisterId: "caisse-1" } });
    await service(h.db).sync(h.db, line({ paymentMethod: "VIREMENT" }));

    expect(h.writes).toHaveLength(1);
    expect(h.writes[0].op).toBe("update");
    expect(h.writes[0].values.deletedAt).toBeInstanceOf(Date);
  });

  it("archives the movement when the line itself is archived", async () => {
    const h = harness({ mirrored: { id: "mv-1", cashRegisterId: "caisse-1" } });
    await service(h.db).sync(h.db, line({ deletedAt: new Date() }));
    expect(h.writes[0].values.deletedAt).toBeInstanceOf(Date);
  });

  it("updates in place rather than crediting the caisse twice", async () => {
    // The one figure counted against physical banknotes. A second insert here
    // is money that does not exist.
    const h = harness({ mirrored: { id: "mv-1", cashRegisterId: "caisse-1" } });
    await service(h.db).sync(h.db, line({ amount: "55.00" }));

    expect(h.writes.filter((w) => w.op === "insert")).toEqual([]);
    expect(h.writes[0].values).toMatchObject({ amountOut: "55.00" });
  });

  it("never re-points an existing movement at another caisse", async () => {
    // The update touches the amounts and nothing else. Re-pointing was how a
    // plain amount correction could relocate money while there were two
    // caisses to relocate it between; there is one now, and the update should
    // not be naming it at all.
    const h = harness({ mirrored: { id: "mv-1", cashRegisterId: "caisse-legacy" } });
    await service(h.db).sync(h.db, line({ amount: "55.00" }));
    expect(h.writes[0].values).not.toHaveProperty("cashRegisterId");
  });
});

/**
 * The only line whose caisse leg runs OPPOSITE to its direction. Every other
 * test above pins the ordinary rule, so these two pin the exception: get the
 * sign wrong and the caisse moves the wrong way by twice the deposit, against
 * the one figure that is counted in physical banknotes.
 */
describe("the caisse leg of a cash deposit at the bank", () => {
  const depot = (over: Partial<Transaction> = {}) =>
    line({
      paymentMethod: "DEPOT_ESPECES",
      label: "Dépôt d'espèces en banque",
      direction: "INCOME",
      amount: "200.00",
      ...over,
    });

  it("takes the money OUT of the caisse for a deposit, which is a recette at the bank", async () => {
    const h = harness({ mirrored: null });
    await service(h.db).sync(h.db, depot());

    expect(h.writes[0].values).toMatchObject({
      amountIn: "0",
      amountOut: "200.00",
      // What the contrôle screen reads to tell a transfer from a takings
      // movement, and what makes the caisse page show it as a bank transfer.
      type: "BANQUE",
      sourceType: "TRANSACTION",
    });
  });

  it("puts it back IN for a retrait, which is a dépense at the bank", async () => {
    const h = harness({ mirrored: null });
    await service(h.db).sync(h.db, depot({ direction: "EXPENSE" }));
    expect(h.writes[0].values).toMatchObject({ amountIn: "200.00", amountOut: "0" });
  });

  it("archives the movement when the deposit line is archived", async () => {
    const h = harness({ mirrored: { id: "mv-1", cashRegisterId: "caisse-1" } });
    await service(h.db).sync(h.db, depot({ deletedAt: new Date() }));
    expect(h.writes[0].values.deletedAt).toBeInstanceOf(Date);
  });
});

describe("the books' caisse", () => {
  it("creates one on first use rather than skipping the movement", async () => {
    // The setting this replaced could be left empty, and an empty setting meant
    // the cash leg was skipped in silence. A set of books has one caisse, so
    // there is only one possible answer and the server gives it.
    const h = harness({ mirrored: null, registers: [] });
    await service(h.db).sync(h.db, line());

    expect(h.writes[0]).toMatchObject({ op: "insert", table: "cash_registers" });
    expect(h.writes[1].values).toMatchObject({ cashRegisterId: "caisse-new" });
  });
});
