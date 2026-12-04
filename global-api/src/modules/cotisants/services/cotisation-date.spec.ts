import { describe, expect, it } from "vitest";
import { BadRequestException, ConflictException } from "@nestjs/common";
import type { EventEmitter2 } from "@nestjs/event-emitter";
import type { Database } from "@common/database/database.module";
import type { StudentResolverService } from "@modules/students/services/student-resolver.service";
import type { CotisationBatchesService } from "@modules/treasury/transactions/services/cotisation-batches.service";
import { MandateService } from "@common/mandate/mandate.service";
import { CotisantsService } from "./cotisants.service";

/**
 * `updatePaidDate` is a move between daily compta lines. What must hold: the
 * row is linked to the target batch BEFORE either line is recomputed (the sum
 * reads `batch_id`), the line it left is recomputed too, and a settled batch
 * is refused before anything is written.
 */
function setup(opts: {
  batchId: string | null;
  settled?: boolean;
  target?: { batchId: string; transactionId: string } | null;
}) {
  const log: string[] = [];
  const db = {
    update: () => ({
      set: (v: { batchId: string | null }) => ({
        where: () => {
          log.push(`link:${v.batchId}`);
          return Promise.resolve();
        },
      }),
    }),
  } as unknown as Database;
  const batches = {
    isBatchSettled: () => Promise.resolve(opts.settled ?? false),
    claimBatch: (input: { paidAt: Date }) => {
      log.push(`claim:${input.paidAt.toISOString()}`);
      return Promise.resolve(opts.target ?? null);
    },
    recompute: (id: string) => {
      log.push(`recompute:${id}`);
      return Promise.resolve();
    },
  } as unknown as CotisationBatchesService;
  const service = new CotisantsService(
    db,
    {} as StudentResolverService,
    {} as EventEmitter2,
    batches,
    new MandateService(),
  );
  const row = { id: "c1", batchId: opts.batchId, paymentMethod: "SUMUP", amount: "20.00" };
  Object.assign(service, {
    findActiveById: () => Promise.resolve(row),
    findById: () => Promise.resolve(row),
  });
  return { service, log };
}

describe("CotisantsService.updatePaidDate", () => {
  it("links the row to the new day's batch, then recomputes the old line and the new one", async () => {
    const { service, log } = setup({
      batchId: "b-today",
      target: { batchId: "b-sept3", transactionId: "t-sept3" },
    });
    await service.updatePaidDate("c1", "2026-09-03");
    expect(log).toEqual([
      "claim:2026-09-03T12:00:00.000Z",
      "link:b-sept3",
      "recompute:b-today",
      "recompute:b-sept3",
    ]);
  });

  it("recomputes once when the new date lands in the same batch", async () => {
    const { service, log } = setup({
      batchId: "b1",
      target: { batchId: "b1", transactionId: "t1" },
    });
    await service.updatePaidDate("c1", "2026-09-03");
    expect(log.filter((l) => l.startsWith("recompute"))).toEqual(["recompute:b1"]);
  });

  it("refuses a settled batch before touching anything", async () => {
    const { service, log } = setup({ batchId: "b1", settled: true });
    await expect(service.updatePaidDate("c1", "2026-09-03")).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(log).toEqual([]);
  });

  it("refuses a future or impossible date", async () => {
    const { service, log } = setup({ batchId: "b1" });
    await expect(service.updatePaidDate("c1", "2999-01-01")).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(service.updatePaidDate("c1", "2026-13-45")).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(log).toEqual([]);
  });
});
