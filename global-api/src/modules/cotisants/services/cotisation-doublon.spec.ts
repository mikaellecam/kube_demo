import { describe, expect, it } from "vitest";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from "@nestjs/common";
import type { EventEmitter2 } from "@nestjs/event-emitter";
import { AuthGroup, GrantLevel, type AuthenticatedUser } from "@common/auth/types";
import type { Database } from "@common/database/database.module";
import type { StudentResolverService } from "@modules/students/services/student-resolver.service";
import type { CotisationBatchesService } from "@modules/treasury/transactions/services/cotisation-batches.service";
import { MandateService } from "@common/mandate/mandate.service";
import { CotisantsService } from "./cotisants.service";

/**
 * GENERAL-141. A double payment is income the bureau keeps: it is filed in its
 * own day's compta line like a top-up and changes nothing about the cotisation.
 * Moving a "NON DEFINI" payment onto its real payer must leave its compta line
 * exactly as it was, verified or not, and never fire the reversal.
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

type Payment = { id: string; batchId: string | null; amount: string };
type Row = {
  id: string;
  mandateYear: string;
  paidAt: Date;
  paymentMethod: string | null;
  cotisationType: string | null;
  amount: string | null;
  batchId: string | null;
  recordedBy: string | null;
  upgrade: Payment | null;
  doublons: Payment[];
  student: { firstName: string; lastName: string };
};

function cotisation(over: Partial<Row>): Row {
  return {
    id: "c1",
    mandateYear: "2026-2027",
    paidAt: new Date("2026-09-05T10:00:00Z"),
    paymentMethod: "ESPECES",
    cotisationType: "FULL",
    amount: "20.00",
    batchId: "b-sept",
    recordedBy: "stand-1",
    upgrade: null,
    doublons: [],
    student: { firstName: "Nils", lastName: "Peteil" },
    ...over,
  };
}

// The "NON DEFINI" fiche holding a second Lydia payment in a reconciled line.
const GHOST = cotisation({
  id: "ghost",
  paidAt: new Date("2026-09-14T12:00:00Z"),
  paymentMethod: "LYDIA",
  batchId: "b-lydia-14",
  recordedBy: "robin",
  student: { firstName: "NON DEFINI 1", lastName: "NON DEFINI 1" },
});

function setup(opts: { rows?: Row[]; settled?: Set<string>; raceArchived?: boolean } = {}) {
  const rows = new Map((opts.rows ?? [cotisation({}), GHOST]).map((r) => [r.id, r]));
  const log: string[] = [];
  const emitted: string[] = [];

  // One mock for both the pool and a transaction handle: the service only ever
  // chains insert/values(/returning) and update/set/where(/returning).
  const db = {
    insert: () => ({
      values: (v: {
        kind: string;
        cotisantId: string;
        paymentMethod: string;
        amount: string;
        batchId?: string | null;
      }) => {
        log.push(
          `insert:${v.kind}:${v.cotisantId}:${v.paymentMethod}:${v.amount}:${v.batchId ?? "-"}`,
        );
        const inserted = [{ id: "d1", batchId: null, ...v }];
        return Object.assign(Promise.resolve(inserted), {
          returning: () => Promise.resolve(inserted),
        });
      },
    }),
    update: () => ({
      set: (v: { batchId?: string; archivedAt?: Date }) => ({
        where: () => {
          if (v.batchId) log.push(`link:${v.batchId}`);
          if (v.archivedAt) log.push("archive");
          const out = opts.raceArchived ? [] : [{ id: "ghost", batchId: GHOST.batchId }];
          return Object.assign(Promise.resolve(out), { returning: () => Promise.resolve(out) });
        },
      }),
    }),
    transaction: (fn: (tx: unknown) => Promise<unknown>) => fn(db),
  };
  const batches = {
    priceFor: (type: string | null) => Promise.resolve(type === "DEMI" ? "10.00" : "20.00"),
    isBatchSettled: (id: string | null) => Promise.resolve(!!id && !!opts.settled?.has(id)),
    claimBatch: (input: { paidAt: Date; paymentMethod: string }) => {
      log.push(`claim:${input.paidAt.toISOString().slice(0, 10)}:${input.paymentMethod}`);
      return Promise.resolve({ batchId: "b-oct", transactionId: "t-oct" });
    },
    recompute: (id: string) => {
      log.push(`recompute:${id}`);
      return Promise.resolve();
    },
  } as unknown as CotisationBatchesService;
  const events = {
    emitAsync: (_e: string, payload: { cotisantId: string }) => {
      emitted.push(payload.cotisantId);
      return Promise.resolve([]);
    },
  } as unknown as EventEmitter2;
  const service = new CotisantsService(
    db as unknown as Database,
    {} as StudentResolverService,
    events,
    batches,
    new MandateService(),
  );
  const find = (id: string) => {
    const row = rows.get(id);
    return row ? Promise.resolve(row) : Promise.reject(new NotFoundException());
  };
  Object.assign(service, { findActiveById: find, findById: find });
  return { service, log, emitted };
}

describe("CotisantsService.recordDoublon", () => {
  it("files the second payment in its own day's line, at the price of the cotisation's type", async () => {
    const { service, log } = setup();
    await service.recordDoublon(
      "c1",
      { paymentMethod: "LYDIA" as never, paidOn: "2026-10-02" },
      TREASURER,
    );
    expect(log).toEqual([
      "insert:DOUBLON:c1:LYDIA:20.00:-",
      "claim:2026-10-02:LYDIA",
      "link:b-oct",
      "recompute:b-oct",
    ]);
    // The cotisation's own line keeps what it was counted at.
    expect(log).not.toContain("recompute:b-sept");
  });

  it("prices a demi paid twice at the demi price", async () => {
    const { service, log } = setup();
    await service.recordDoublon(
      "c1",
      { paymentMethod: "ESPECES" as never, cotisationType: "DEMI" as never },
      STAND,
    );
    expect(log[0]).toBe("insert:DOUBLON:c1:ESPECES:10.00:-");
  });

  it("keeps a stated day the treasurer's, as on create", async () => {
    const { service, log } = setup();
    await expect(
      service.recordDoublon("c1", { paymentMethod: "LYDIA" as never, paidOn: "2026-10-02" }, STAND),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(log).toEqual([]);
  });
});

describe("CotisantsService.transferAsDoublon", () => {
  it("moves the payment with its line, and neither shrinks it nor reverses it", async () => {
    const { service, log, emitted } = setup({ settled: new Set(["b-lydia-14"]) });
    await service.transferAsDoublon("ghost", { targetCotisantId: "c1" });
    expect(log).toEqual(["archive", "insert:DOUBLON:c1:LYDIA:20.00:b-lydia-14"]);
    // No archive event, so no shrink of the line and no dépense d'annulation.
    expect(emitted).toEqual([]);
    expect(log.some((l) => l.startsWith("claim") || l.startsWith("recompute"))).toBe(false);
  });

  it("refuses a cotisation of another mandate", async () => {
    const { service, log } = setup({
      rows: [cotisation({ mandateYear: "2025-2026" }), GHOST],
    });
    await expect(
      service.transferAsDoublon("ghost", { targetCotisantId: "c1" }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(log).toEqual([]);
  });

  it("refuses to move a cotisation onto itself", async () => {
    const { service, log } = setup();
    await expect(
      service.transferAsDoublon("ghost", { targetCotisantId: "ghost" }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(log).toEqual([]);
  });

  it("refuses a cotisation carrying further payments of its own", async () => {
    const { service, log } = setup({
      rows: [
        cotisation({}),
        { ...GHOST, doublons: [{ id: "d0", batchId: "b-x", amount: "20.00" }] },
      ],
    });
    await expect(
      service.transferAsDoublon("ghost", { targetCotisantId: "c1" }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(log).toEqual([]);
  });

  it("writes nothing when the cotisation was archived in the meantime", async () => {
    const { service, log } = setup({ raceArchived: true });
    await expect(
      service.transferAsDoublon("ghost", { targetCotisantId: "c1" }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(log).toEqual(["archive"]);
  });
});

describe("CotisantsService.archive with double payments", () => {
  const PAID_TWICE = cotisation({
    doublons: [{ id: "d1", batchId: "b-oct", amount: "20.00" }],
  });

  it("takes every payment out of its own line, each keyed by its own id", async () => {
    const { service, emitted } = setup({ rows: [PAID_TWICE] });
    await service.archive("c1", STAND);
    expect(emitted).toEqual(["c1", "d1"]);
  });

  it("is the treasurer's once a double payment's line is settled", async () => {
    const { service, emitted } = setup({ rows: [PAID_TWICE], settled: new Set(["b-oct"]) });
    await expect(service.archive("c1", STAND)).rejects.toBeInstanceOf(ForbiddenException);
    expect(emitted).toEqual([]);
    await service.archive("c1", TREASURER);
    expect(emitted).toEqual(["c1", "d1"]);
  });
});
