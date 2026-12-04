import { describe, expect, it } from "vitest";
import { BadRequestException, ConflictException, ForbiddenException } from "@nestjs/common";
import type { EventEmitter2 } from "@nestjs/event-emitter";
import { AuthGroup, GrantLevel, type AuthenticatedUser } from "@common/auth/types";
import type { Database } from "@common/database/database.module";
import type { StudentResolverService } from "@modules/students/services/student-resolver.service";
import type { CotisationBatchesService } from "@modules/treasury/transactions/services/cotisation-batches.service";
import { MandateService } from "@common/mandate/mandate.service";
import { CotisantsService } from "./cotisants.service";

/**
 * GENERAL-96. A demi topped up to full is a second payment: it must land in its
 * own day's compta line (linked BEFORE the recompute, which sums by batch),
 * never restate the line the demi was counted in, and leave with its cotisation.
 */
function user(over: Partial<AuthenticatedUser> = {}): AuthenticatedUser {
  return {
    sub: "u1",
    email: "u1@bde-insa-hdf.com",
    name: "Test",
    groups: [],
    group: AuthGroup.BDE_STAFF,
    orgId: null,
    isRoleAccount: false,
    fullAccess: false,
    grants: [],
    ...over,
  } as AuthenticatedUser;
}
const STAND = user();
const TREASURER = user({ grants: [{ module: "treasury", level: GrantLevel.WRITE }] });

const UPGRADE = {
  id: "up1",
  paidAt: new Date("2027-01-12T10:00:00Z"),
  paymentMethod: "LYDIA",
  amount: "10.00",
  batchId: "b-jan",
  batchLocked: false,
};

function setup(
  opts: {
    type?: "FULL" | "DEMI";
    upgrade?: typeof UPGRADE | null;
    settled?: Set<string>;
  } = {},
) {
  const log: string[] = [];
  const emitted: { cotisantId: string; batchId: string | null }[] = [];
  const row = {
    id: "c1",
    paidAt: new Date("2026-09-05T10:00:00Z"),
    paymentMethod: "ESPECES",
    cotisationType: opts.type ?? "DEMI",
    amount: "10.00",
    batchId: "b-sept",
    upgrade: opts.upgrade ?? null,
    doublons: [],
    student: { firstName: "Nils", lastName: "Peteil" },
  };
  const tx = {
    insert: () => ({
      values: (v: { paymentMethod: string; amount: string; paidAt: Date }) => ({
        returning: () => {
          log.push(`insert:${v.paymentMethod}:${v.amount}`);
          return Promise.resolve([{ ...UPGRADE, ...v, batchId: null }]);
        },
      }),
    }),
    update: () => ({
      set: (v: { cotisationType?: string }) => ({
        where: () => {
          log.push(`type:${v.cotisationType}`);
          return Promise.resolve();
        },
      }),
    }),
  };
  const db = {
    transaction: (fn: (t: typeof tx) => Promise<unknown>) => fn(tx),
    update: () => ({
      set: (v: { batchId?: string; archivedAt?: Date }) => ({
        where: () => {
          if (v.batchId) log.push(`link:${v.batchId}`);
          return Object.assign(Promise.resolve(), {
            returning: () => Promise.resolve([row]),
          });
        },
      }),
    }),
  } as unknown as Database;
  const batches = {
    priceFor: (type: string) => Promise.resolve(type === "DEMI" ? "15.00" : "25.00"),
    isBatchSettled: (id: string | null) => Promise.resolve(!!id && !!opts.settled?.has(id)),
    claimBatch: (input: { paidAt: Date }) => {
      log.push(`claim:${input.paidAt.toISOString().slice(0, 10)}`);
      return Promise.resolve({ batchId: "b-jan", transactionId: "t-jan" });
    },
    recompute: (id: string) => {
      log.push(`recompute:${id}`);
      return Promise.resolve();
    },
  } as unknown as CotisationBatchesService;
  const events = {
    emitAsync: (_e: string, payload: { cotisantId: string; batchId: string | null }) => {
      emitted.push({ cotisantId: payload.cotisantId, batchId: payload.batchId });
      return Promise.resolve([]);
    },
  } as unknown as EventEmitter2;
  const service = new CotisantsService(
    db,
    {} as StudentResolverService,
    events,
    batches,
    new MandateService(),
  );
  Object.assign(service, {
    findActiveById: () => Promise.resolve(row),
    findById: () => Promise.resolve(row),
  });
  return { service, log, emitted };
}

describe("CotisantsService.upgrade", () => {
  it("records the top-up, makes the cotisation full, then batches it on its own day", async () => {
    const { service, log } = setup();
    await service.upgrade(
      "c1",
      { paymentMethod: "LYDIA" as never, paidOn: "2026-09-20" },
      TREASURER,
    );
    expect(log).toEqual([
      // Another demi at the demi price, not full minus demi (which would be 10).
      "insert:LYDIA:15.00",
      "type:FULL",
      "claim:2026-09-20",
      "link:b-jan",
      "recompute:b-jan",
    ]);
    // The demi's own line is never recomputed: it keeps what it was counted at.
    expect(log).not.toContain("recompute:b-sept");
  });

  it("refuses a cotisation that is already full", async () => {
    const { service, log } = setup({ type: "FULL" });
    await expect(
      service.upgrade("c1", { paymentMethod: "LYDIA" as never }, STAND),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(log).toEqual([]);
  });

  it("keeps a stated day the treasurer's, as on create", async () => {
    const { service, log } = setup();
    await expect(
      service.upgrade("c1", { paymentMethod: "LYDIA" as never, paidOn: "2026-09-20" }, STAND),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(log).toEqual([]);
  });

  it("refuses a top-up dated before the demi it completes", async () => {
    const { service, log } = setup();
    await expect(
      service.upgrade("c1", { paymentMethod: "LYDIA" as never, paidOn: "2026-09-01" }, TREASURER),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(log).toEqual([]);
  });
});

describe("CotisantsService.archive with a top-up", () => {
  it("takes both payments out of their own lines, keyed apart", async () => {
    const { service, emitted } = setup({ type: "FULL", upgrade: UPGRADE });
    await service.archive("c1", STAND);
    expect(emitted).toEqual([
      { cotisantId: "c1", batchId: "b-sept" },
      { cotisantId: "up1", batchId: "b-jan" },
    ]);
  });

  it("is the treasurer's once the top-up's line is settled, even if the demi's is not", async () => {
    const { service, emitted } = setup({
      type: "FULL",
      upgrade: UPGRADE,
      settled: new Set(["b-jan"]),
    });
    await expect(service.archive("c1", STAND)).rejects.toBeInstanceOf(ForbiddenException);
    expect(emitted).toEqual([]);
    await service.archive("c1", TREASURER);
    expect(emitted).toHaveLength(2);
  });
});
