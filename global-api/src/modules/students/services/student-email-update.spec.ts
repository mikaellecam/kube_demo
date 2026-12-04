import { describe, expect, it } from "vitest";
import { BadRequestException, ConflictException } from "@nestjs/common";
import { StudentsService } from "./students.service";
import type { Database } from "@common/database/database.module";
import type { AuditService } from "@common/audit/audit.service";
import type { StudentResolverService } from "./student-resolver.service";
import type { FilieresService } from "@modules/ecole/filieres/services/filieres.service";
import type { Student } from "../entities/student.schema";

/**
 * The three addresses a BDI may patch onto a fiche, and what each one is
 * allowed to touch.
 *
 * Worth pinning because the columns are NOT interchangeable, and the dashboard
 * now shows all three in one dialog:
 *  - `schoolEmail` is a matching key the resolver binds logins on,
 *  - `bdeEmail` is what `isBdeMember` reads, so writing it hands out member-card
 *    scanner access,
 *  - `personalEmail` is matched on by nothing, which is why it is the only one
 *    that stays editable for a claimed person.
 */

/** Drizzle double: reads pop the queue, the write captures its patch. */
const dbDouble = (...reads: unknown[][]) => {
  const queue = [...reads];
  let patch: Record<string, unknown> = {};
  const chain = {
    select: () => chain,
    from: () => chain,
    where: () => chain,
    limit: () => Promise.resolve(queue.shift() ?? []),
    update: () => chain,
    set: (p: Record<string, unknown>) => {
      patch = p;
      return chain;
    },
    returning: () => Promise.resolve([{ id: "s1" }]),
  };
  return { db: chain as unknown as Database, patch: () => patch };
};

const service = (db: Database) =>
  new StudentsService(
    db,
    null as unknown as AuditService,
    null as unknown as StudentResolverService,
    null as unknown as FilieresService,
  );

const fiche = (over: Partial<Student> = {}) =>
  ({
    id: "s1",
    firstName: "Jean",
    lastName: "Dupont",
    schoolEmail: "jean.dupont@insa-hdf.fr",
    schoolEmailVerifiedAt: new Date("2026-01-01"),
    personalEmail: null,
    bdeEmail: null,
    ...over,
  }) as Student;

/** No live identity, no other fiche holding the address. */
const CLEAR = [[], []] as unknown[][];

describe("StudentsService.update - personalEmail", () => {
  it("writes it lowercased for a CLAIMED person (it is not a matching key)", async () => {
    // One read only: the school-email guard never runs, so `hasLiveIdentity`
    // is never asked. A queue of one proves it.
    const { db, patch } = dbDouble([fiche()]);
    await service(db).update("s1", { personalEmail: " Jean.Dupont@Gmail.com " });
    expect(patch().personalEmail).toBe("jean.dupont@gmail.com");
  });

  it("clears it on an empty string", async () => {
    const { db, patch } = dbDouble([fiche({ personalEmail: "old@gmail.com" })]);
    await service(db).update("s1", { personalEmail: "" });
    expect(patch().personalEmail).toBeNull();
  });

  it("refuses a school address rather than routing it to the guarded column", async () => {
    const { db } = dbDouble([fiche()]);
    await expect(
      service(db).update("s1", { personalEmail: "victime@insa-hdf.fr" }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe("StudentsService.update - bdeEmail", () => {
  it("writes it lowercased when no other live fiche holds it", async () => {
    const { db, patch } = dbDouble([fiche()], ...CLEAR);
    await service(db).update("s1", { bdeEmail: "Jean.Dupont@bde-insa-hdf.com" });
    expect(patch().bdeEmail).toBe("jean.dupont@bde-insa-hdf.com");
  });

  it("refuses an address already on another live fiche", async () => {
    // Same address on two fiches would make both of them BDE members.
    const { db } = dbDouble([fiche()], [{ firstName: "Marie", lastName: "Martin" }]);
    await expect(
      service(db).update("s1", { bdeEmail: "marie.martin@bde-insa-hdf.com" }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it("clears it on an empty string, without a uniqueness query", async () => {
    const { db, patch } = dbDouble([fiche({ bdeEmail: "jean@bde-insa-hdf.com" })]);
    await service(db).update("s1", { bdeEmail: "" });
    expect(patch().bdeEmail).toBeNull();
  });
});

describe("StudentsService.update - schoolEmail", () => {
  it("drops the verification stamp when the address changes", async () => {
    const { db, patch } = dbDouble([fiche()], ...CLEAR);
    await service(db).update("s1", { schoolEmail: "j.dupont@insa-hdf.fr" });
    expect(patch().schoolEmail).toBe("j.dupont@insa-hdf.fr");
    expect(patch().schoolEmailVerifiedAt).toBeNull();
  });

  it("keeps the stamp when the address is resubmitted unchanged", async () => {
    const { db, patch } = dbDouble([fiche()], ...CLEAR);
    await service(db).update("s1", { schoolEmail: "Jean.Dupont@insa-hdf.fr" });
    expect(patch().schoolEmailVerifiedAt).toBeUndefined();
  });

  it("refuses a change once somebody can sign in as this person", async () => {
    const { db } = dbDouble([fiche()], [{ id: "identity-1" }]);
    await expect(
      service(db).update("s1", { schoolEmail: "autre@insa-hdf.fr" }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
