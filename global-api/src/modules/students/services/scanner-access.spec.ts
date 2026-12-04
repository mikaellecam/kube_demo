import { describe, expect, it } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { StudentsService } from "./students.service";
import { AuthGroup, type AuthenticatedUser } from "@common/auth/types";
import type { Database } from "@common/database/database.module";
import type { AuditService } from "@common/audit/audit.service";
import type { StudentResolverService } from "./student-resolver.service";
import type { FilieresService } from "@modules/ecole/filieres/services/filieres.service";

/**
 * Who may open the member-card scanner.
 *
 * Worth pinning because the rule INVERTED: it used to be the `member-card`
 * grant, and it is now BDE membership resolved from the PERSON. The two diverge in
 * exactly the case that made this change necessary - a BDE member's phone is
 * signed in with their `@insa-hdf.fr` student login, which is in the `students`
 * group and holds no grants at all - and the scan endpoint reveals another
 * student's full record, so a regression here is a PII leak rather than a
 * missing button.
 */

/** Drizzle double: builders return the chain, `limit()` pops the next row set. */
const dbSequence = (...results: unknown[][]): Database => {
  const queue = [...results];
  const chain = {
    select: () => chain,
    from: () => chain,
    innerJoin: () => chain,
    where: () => chain,
    limit: () => Promise.resolve(queue.shift() ?? []),
  };
  return chain as unknown as Database;
};

/** A db that must never be reached - proves a check answered before any query. */
const inertDb = new Proxy(
  {},
  {
    get() {
      throw new Error("database must not be touched");
    },
  },
) as Database;

const service = (db: Database) =>
  new StudentsService(
    db,
    null as unknown as AuditService,
    null as unknown as StudentResolverService,
    null as unknown as FilieresService,
  );

const user = (group: AuthGroup, fullAccess = false): AuthenticatedUser => ({
  sub: "login-1",
  email: "someone@insa-hdf.fr",
  name: "Someone",
  isRoleAccount: false,
  fullAccess,
  groups: [],
  group,
  orgId: null,
  grants: [],
});

describe("StudentsService.mayScanMemberCards", () => {
  it("admits BDI without touching the database", async () => {
    await expect(service(inertDb).mayScanMemberCards(user(AuthGroup.BDI))).resolves.toBe(true);
  });

  it("admits the bureau full-access tier without touching the database", async () => {
    await expect(
      service(inertDb).mayScanMemberCards(user(AuthGroup.BDE_STAFF, true)),
    ).resolves.toBe(true);
  });

  it("admits any BDE staff login without touching the database", async () => {
    await expect(service(inertDb).mayScanMemberCards(user(AuthGroup.BDE_STAFF))).resolves.toBe(
      true,
    );
  });

  it("admits a student login whose person holds a BDE login", async () => {
    const db = dbSequence([{ bdeEmail: null, hasBdeLogin: true }]);
    await expect(
      service(db).mayScanMemberCards(user(AuthGroup.STUDENTS), "student-1"),
    ).resolves.toBe(true);
  });

  it("admits a student login whose person has a BDE address but no linked BDE login", async () => {
    // The roster-import case: only a BDE or BDI login can ever write that
    // column, so it is not the student asserting membership for themselves.
    const db = dbSequence([{ bdeEmail: "someone@bde-insa-hdf.com", hasBdeLogin: false }]);
    await expect(
      service(db).mayScanMemberCards(user(AuthGroup.STUDENTS), "student-1"),
    ).resolves.toBe(true);
  });

  it("refuses a student login whose person is not a BDE member", async () => {
    const db = dbSequence([{ bdeEmail: null, hasBdeLogin: false }]);
    await expect(
      service(db).mayScanMemberCards(user(AuthGroup.STUDENTS), "student-1"),
    ).resolves.toBe(false);
  });

  it("refuses a student login with no linked person, without querying", async () => {
    await expect(service(inertDb).mayScanMemberCards(user(AuthGroup.STUDENTS), null)).resolves.toBe(
      false,
    );
  });

  it("refuses an A&C service account (it never held the grant either)", async () => {
    await expect(
      service(inertDb).mayScanMemberCards(user(AuthGroup.AC_ACCOUNT), null),
    ).resolves.toBe(false);
  });

  it("resolves the person itself when the caller did not", async () => {
    // Two queries: findIdByAuthUser, then isBdeMember.
    const db = dbSequence([{ id: "student-1" }], [{ bdeEmail: null, hasBdeLogin: true }]);
    await expect(service(db).mayScanMemberCards(user(AuthGroup.STUDENTS))).resolves.toBe(true);
  });

  it("refuses when the login resolves to nobody", async () => {
    const db = dbSequence([]);
    await expect(service(db).mayScanMemberCards(user(AuthGroup.STUDENTS))).resolves.toBe(false);
  });
});

describe("StudentsService.isBdeMember", () => {
  it("is false for a person whose row is missing or archived", async () => {
    // The query filters on `archived_at IS NULL`, so an archived person comes
    // back as no row at all rather than as a row to inspect.
    await expect(service(dbSequence([])).isBdeMember("student-1")).resolves.toBe(false);
  });
});

describe("isBdeMember SQL", () => {
  /**
   * The doubles above never render the query, which is how a bare `"id"` reached
   * production: Drizzle qualifies an interpolated column in where/join but NOT in
   * a select list, so `${students.id}` inside the EXISTS subquery came out as
   * `"id"` and every GET /api/me for a student 500'd with
   * `column reference "id" is ambiguous`.
   */
  it("qualifies every column inside the EXISTS subquery", async () => {
    let fields: Record<string, unknown> = {};
    const chain = {
      select: (f: Record<string, unknown>) => {
        fields = f;
        return chain;
      },
      from: () => chain,
      where: () => chain,
      limit: () => Promise.resolve([]),
    };
    await service(chain as unknown as Database).isBdeMember("student-1");

    const rendered = new PgDialect().sqlToQuery(fields.hasBdeLogin as SQL).sql;
    expect(rendered).toContain(`si."student_id" = "students"."id"`);
  });
});
