import { describe, expect, it, vi } from "vitest";
import { ForbiddenException } from "@nestjs/common";
import { RegistrationsService } from "./registrations.service";
import { AuthGroup, type AuthenticatedUser } from "@common/auth/types";
import type { Database } from "@common/database/database.module";
import type { Event } from "../entities/event.schema";
import type { StudentsService } from "@modules/students/services/students.service";
import type { CotisantsService } from "@modules/cotisants/services/cotisants.service";
import type { EventEmitter2 } from "@nestjs/event-emitter";
import type { EventAccessService } from "./event-access.service";
import type { AuditService } from "@common/audit/audit.service";

/**
 * Drizzle double for `register`: each `limit()` resolves the next queued result
 * (the approved event, then the exclusion lookup), and `insert` is recorded so a
 * refusal can prove nothing was written.
 */
const dbFor = (event: Partial<Event>) => {
  const results: unknown[][] = [[event], []];
  const insert = vi.fn();
  const chain = {
    select: () => chain,
    from: () => chain,
    where: () => chain,
    limit: () => Promise.resolve(results.shift() ?? []),
    insert: (...args: unknown[]) => {
      insert(...args);
      return chain;
    },
    values: () => chain,
    returning: () =>
      Promise.resolve([{ id: "reg-1", status: "REGISTERED", registeredAt: new Date() }]),
  };
  return { db: chain as unknown as Database, insert };
};

const openEvent = (cotisantsOnly: boolean): Partial<Event> => ({
  id: "event-1",
  opensAt: new Date("2020-01-01T00:00:00Z"),
  closesAt: null,
  publicationStatus: "NOT_PUBLISHED",
  formSchema: { version: 1, fields: [] },
  cotisantsOnly,
});

const student: AuthenticatedUser = {
  sub: "user-sub",
  email: "etudiant@insa-hdf.fr",
  name: "Étudiant",
  isRoleAccount: false,
  fullAccess: false,
  groups: [],
  group: AuthGroup.STUDENTS,
  orgId: null,
  grants: [],
};

const serviceWith = (event: Partial<Event>, isCotisant: boolean) => {
  const { db, insert } = dbFor(event);
  const cardStatus = vi.fn().mockResolvedValue({ isCotisant, expiresAt: null });
  const service = new RegistrationsService(
    db,
    { findIdByAuthUser: () => Promise.resolve("student-1") } as unknown as StudentsService,
    { cardStatus } as unknown as CotisantsService,
    {} as EventEmitter2,
    {} as EventAccessService,
    {} as AuditService,
  );
  return { service, insert, cardStatus };
};

describe("RegistrationsService.register — cotisants-only events", () => {
  it("refuses a non-cotisant and writes nothing", async () => {
    const { service, insert } = serviceWith(openEvent(true), false);
    const err = await service.register("event-1", student, {}).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ForbiddenException);
    expect((err as ForbiddenException).getResponse()).toMatchObject({ code: "COTISANTS_ONLY" });
    expect(insert).not.toHaveBeenCalled();
  });

  it("registers a cotisant", async () => {
    const { service, insert } = serviceWith(openEvent(true), true);
    await expect(service.register("event-1", student, {})).resolves.toMatchObject({
      status: "REGISTERED",
    });
    expect(insert).toHaveBeenCalledOnce();
  });

  it("does not look up the cotisation for an open-to-all event", async () => {
    const { service, cardStatus } = serviceWith(openEvent(false), false);
    await expect(service.register("event-1", student, {})).resolves.toMatchObject({
      status: "REGISTERED",
    });
    expect(cardStatus).not.toHaveBeenCalled();
  });
});

describe("RegistrationsService.listForEvent — re-registrations", () => {
  const row = (id: string, studentId: string, status: string, minute: number) => ({
    reg: { id, studentId, status, registeredAt: new Date(2026, 0, 1, 0, minute) },
    firstName: studentId,
    lastName: "",
    schoolEmail: "",
    promotion: null,
  });
  // Ordered by registeredAt, as the query returns them.
  const rows = [
    row("a1", "alice", "CANCELLED", 1),
    row("b1", "bob", "CANCELLED", 2),
    row("a2", "alice", "REGISTERED", 3), // re-registered
    row("b2", "bob", "CANCELLED", 4), // withdrew twice
  ];
  const chain = {
    select: () => chain,
    from: () => chain,
    innerJoin: () => chain,
    where: () => chain,
    limit: () => Promise.resolve([{ id: "event-1", registrationMode: "OPEN" }]),
    orderBy: () => Promise.resolve(rows),
  };
  const service = new RegistrationsService(
    chain as unknown as Database,
    {} as StudentsService,
    {} as CotisantsService,
    {} as EventEmitter2,
    { assertCanView: () => Promise.resolve() } as unknown as EventAccessService,
    {} as AuditService,
  );

  it("lists only each student's latest registration", async () => {
    const list = await service.listForEvent("event-1", student);
    expect(list.map((r) => [r.id, r.status])).toEqual([
      ["a2", "REGISTERED"],
      ["b2", "CANCELLED"],
    ]);
  });
});
