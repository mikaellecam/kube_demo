import { describe, expect, it } from "vitest";
import type { Database } from "@common/database/database.module";
import type { OrganizationsService } from "@modules/organizations/services/organizations.service";
import type { TransactionCashLegService } from "./transaction-cash-leg.service";
import { CotisationBatchesService } from "./cotisation-batches.service";
import { transactions } from "../entities/transaction.schema";
import { cotisationBatches } from "../entities/cotisation-batch.schema";

/**
 * A batch whose ledger line is gone must stop holding its (day, method) slot.
 *
 * This is the 2026-09-21 production bug. The line was archived from compta
 * détaillée, `lockReason` read the transaction with no `deleted_at` filter,
 * found a tombstone that was neither verified nor reconciled, and answered "not
 * settled". So `cotisation_batches_open_uniq` was never freed: 18 later
 * cotisations attached to the deleted row and 300 EUR left the books in
 * silence. `settledBatchIds` had always counted both of these states; this
 * function had not, and it is the one that admits new payments.
 */
function service(opts: {
  /** The row `lockReason` finds for the batch's transaction, or null for none. */
  line: { verified: boolean; deletedAt: Date | null } | null;
  /** Whether a `reconciliations` row points at it. */
  reconciled?: boolean;
}) {
  const writes: Record<string, unknown>[] = [];
  // `lockReason` issues two selects in order: the transaction, then the
  // reconciliation. They must answer differently or every line reads as
  // reconciled and the test proves nothing.
  const answers = [opts.line ? [opts.line] : [], opts.reconciled ? [{ id: "r-1" }] : []];
  let call = 0;
  const chain: Record<string, unknown> = {
    select: () => chain,
    from: () => chain,
    where: () => chain,
    limit: () => Promise.resolve(answers[call++] ?? []),
    update: () => ({
      set: (values: Record<string, unknown>) => {
        writes.push(values);
        return { where: () => Promise.resolve(undefined) };
      },
    }),
  };
  const svc = new CotisationBatchesService(
    chain as unknown as Database,
    {} as OrganizationsService,
    {} as TransactionCashLegService,
  );
  return { svc, writes };
}

const batch = (over: Record<string, unknown> = {}) =>
  ({
    id: "b-1",
    batchDate: "2026-09-21",
    paymentMethod: "LYDIA",
    transactionId: "t-1",
    lockedAt: null,
    lockedReason: null,
    ...over,
  }) as never;

/** `settleLock` is private: it is the decision, and the decision is the bug. */
const settle = (svc: CotisationBatchesService, b: never) =>
  (svc as unknown as { settleLock: (b: never) => Promise<boolean> }).settleLock(b);

describe("a cotisation batch whose ledger line is gone", () => {
  it("locks itself when the line was archived, freeing the day's slot", async () => {
    const { svc, writes } = service({ line: { verified: false, deletedAt: new Date() } });
    expect(await settle(svc, batch())).toBe(true);
    expect(writes[0]).toMatchObject({ lockedReason: "line-archived" });
    expect(writes[0].lockedAt).toBeInstanceOf(Date);
  });

  it("locks itself when the transaction row is gone outright", async () => {
    // The FK's ON DELETE SET NULL nulled the column. `claimBatch` used to
    // answer null for this, so the cotisation was recorded with no batch and no
    // line at all, and nothing logged it.
    const { svc, writes } = service({ line: null });
    expect(await settle(svc, batch({ transactionId: null }))).toBe(true);
    expect(writes[0]).toMatchObject({ lockedReason: "line-missing" });
  });

  it("locks itself when the line is addressable but no longer exists", async () => {
    const { svc, writes } = service({ line: null });
    expect(await settle(svc, batch())).toBe(true);
    expect(writes[0]).toMatchObject({ lockedReason: "line-missing" });
  });

  it("leaves a healthy open batch alone, which is the whole point of the slot", async () => {
    const { svc, writes } = service({ line: { verified: false, deletedAt: null } });
    expect(await settle(svc, batch())).toBe(false);
    expect(writes).toEqual([]);
  });

  it.each([
    ["verified", { line: { verified: true, deletedAt: null } }],
    ["reconciled", { line: { verified: false, deletedAt: null }, reconciled: true }],
  ])("still locks on the reason it always had: %s", async (reason, opts) => {
    const { svc, writes } = service(opts);
    expect(await settle(svc, batch())).toBe(true);
    expect(writes[0]).toMatchObject({ lockedReason: reason });
  });

  it("does not rewrite a batch that is already locked", async () => {
    const { svc, writes } = service({ line: { verified: false, deletedAt: null } });
    expect(await settle(svc, batch({ lockedAt: new Date() }))).toBe(true);
    expect(writes).toEqual([]);
  });
});

/**
 * GENERAL-137: archiving (or moving away) the only cotisation of an open batch
 * left a "Cotisations BDE, 0 x Lydia" line at 0,00 in compta détaillée, still
 * holding the day's slot. `recompute` is where every caller ends up.
 */
function recomputeHarness(count: number) {
  const writes: { table: unknown; values: Record<string, unknown> }[] = [];
  const synced: Record<string, unknown>[] = [];
  // `recompute` reads in order: the batch FOR UPDATE, then `lockReason`'s
  // transaction row and reconciliation. A healthy open line, so it gets past
  // the lock check to the member count.
  const reads = [[batch()], [{ verified: false, deletedAt: null }], []];
  let call = 0;
  const tx: Record<string, unknown> = {
    select: () => tx,
    from: () => tx,
    where: () => tx,
    for: () => tx,
    limit: () => Promise.resolve(reads[call++] ?? []),
    execute: () => Promise.resolve({ rows: [{ total: count ? "20.00" : "0", count }] }),
    update: (table: unknown) => ({
      set: (values: Record<string, unknown>) => {
        writes.push({ table, values });
        const done = Object.assign(Promise.resolve(undefined), {
          returning: () => Promise.resolve([{ id: "t-1", deletedAt: null, ...values }]),
        });
        return { where: () => done };
      },
    }),
  };
  const svc = new CotisationBatchesService(
    { transaction: (fn: (t: unknown) => unknown) => fn(tx) } as unknown as Database,
    {} as OrganizationsService,
    {
      sync: (_tx: unknown, line: Record<string, unknown>) => {
        synced.push(line);
        return Promise.resolve();
      },
    } as unknown as TransactionCashLegService,
  );
  return { svc, writes, synced };
}

describe("recomputing a cotisation batch", () => {
  it("retires a batch left with no members instead of showing 0 x at 0,00", async () => {
    const { svc, writes, synced } = recomputeHarness(0);
    await svc.recompute("b-1");
    expect(writes[0].table).toBe(transactions);
    expect(writes[0].values.deletedAt).toBeInstanceOf(Date);
    // Locked, so the (day, method) slot frees for the next payment.
    expect(writes[1].table).toBe(cotisationBatches);
    expect(writes[1].values).toMatchObject({ lockedReason: "line-archived" });
    // The cash leg sees an archived line, which is what drops an espèces
    // batch's caisse movement.
    expect(synced[0].deletedAt).toBeInstanceOf(Date);
  });

  it("leaves a batch with live members open, exactly as before", async () => {
    const { svc, writes, synced } = recomputeHarness(2);
    await svc.recompute("b-1");
    expect(writes).toHaveLength(1);
    expect(writes[0].values).toMatchObject({
      amount: "20.00",
      label: "Cotisations BDE, 2 x Lydia",
    });
    expect(writes[0].values).not.toHaveProperty("deletedAt");
    expect(synced[0].deletedAt).toBeNull();
  });
});
