import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { StudentResolverService, type ResolveInput } from "./student-resolver.service";
import { StudentAmbiguityReason } from "../dto/student.dto";

/**
 * The identity binding.
 *
 * `SessionGuard` links every student session to a `students` row, and the
 * resolver's last matching step falls back to the normalized full name. On the
 * auto-claim path the name comes from `splitName(user.name)`, and `user.name` is
 * mutable by the user — so a name-only match there let a caller pick which row
 * they resolved to, claim an unclaimed cash-desk cotisation ghost, and inherit
 * that student's identity and member card. That is why the guard passes
 * `allowNameMatch: false`.
 *
 * Since `student_identities`, a person may hold SEVERAL logins (a student
 * address on mobile, a BDE address on the dashboard). So the invariant has
 * flipped direction: binding a second login to one person is now the normal
 * case, and what must never happen is one login answering for two people.
 *
 * These pin both properties so a refactor can't quietly reintroduce either.
 */

type SelectResult = Record<string, unknown>[];

/**
 * Minimal stand-in for the Drizzle query builder. The resolver only ever uses
 * `select().from().innerJoin().where().limit()`, `insert().values().returning()`
 * and `update().set().where().returning()`, so a chainable recorder is enough —
 * and it keeps this a real behavioural test without needing a live database.
 */
function fakeDb(selectResults: SelectResult[]) {
  const calls = { selects: 0, inserts: 0, updates: 0 };
  const chain = <T>(resolve: () => T) => {
    const link = {
      from: () => link,
      innerJoin: () => link,
      where: () => link,
      set: () => link,
      values: () => link,
      limit: () => Promise.resolve(resolve()),
      returning: () => Promise.resolve(resolve()),
    };
    return link;
  };
  const db = {
    select: () => {
      const result = selectResults[calls.selects] ?? [];
      calls.selects += 1;
      return chain(() => result);
    },
    insert: () => {
      calls.inserts += 1;
      return chain(() => [{ id: "new-row", userId: "attacker-user" }]);
    },
    update: () => {
      calls.updates += 1;
      return chain(() => [{ id: "victim-row", userId: "attacker-user" }]);
    },
  };
  return { db, calls };
}

const auditStub = { record: () => Promise.resolve() };

function makeResolver(selectResults: SelectResult[]) {
  const { db, calls } = fakeDb(selectResults);
  /* eslint-disable-next-line @typescript-eslint/no-explicit-any,
     @typescript-eslint/no-unsafe-argument */
  const service = new StudentResolverService(db as any, auditStub as any);
  return { service, calls };
}

const autoClaimInput: ResolveInput = {
  userId: "attacker-user",
  schoolEmail: "attacker@insa-hdf.fr",
  firstName: "Jean",
  lastName: "Dupont",
  allowNameMatch: false,
  createdVia: "AUTHENTIK_CLAIM",
  createdBy: "attacker-user",
};

/** A cash-desk cotisation ghost: no identities, no filière, no promotion. */
const victimGhost = {
  id: "victim-row",
  userId: null,
  filiereId: null,
  promotion: null,
  normalizedFullName: "jean|dupont",
};

/** Step 1 joins identities and projects the student row out. */
const asJoined = (row: Record<string, unknown>) => ({ students: row });

describe("StudentResolverService — name-match containment", () => {
  it("does not claim a stranger's ghost row when name matching is disabled", async () => {
    // login miss, schoolEmail miss, then a row that WOULD match on name.
    const { service, calls } = makeResolver([[], [], [victimGhost]]);

    const outcome = await service.resolveOrCreate(autoClaimInput);

    expect(outcome.kind).toBe("created");
    expect(calls.updates).toBe(0); // nothing was claimed
    // Its own fresh row instead: the student, plus its identity.
    expect(calls.inserts).toBe(2);
  });

  it("never issues the name query at all when name matching is disabled", async () => {
    const { service, calls } = makeResolver([[], [], [victimGhost]]);

    await service.resolveOrCreate(autoClaimInput);

    // login + schoolEmail only. No matricule on this input, and step 4 skipped.
    expect(calls.selects).toBe(2);
  });

  /**
   * On the reviewed paths a name hit is a question, not an answer - even a
   * single one. Names are not identifying (homonyms exist, and students can
   * edit their own), so attaching silently would let an admin's cotisation land
   * on the wrong record with nothing on screen to say a match had happened.
   */
  it("asks a human to confirm a single name match instead of attaching", async () => {
    // 1 login miss, 2 schoolEmail miss, 3 name hit -> stops there.
    const { service, calls } = makeResolver([[], [], [victimGhost]]);

    const outcome = await service.resolveOrCreate({
      ...autoClaimInput,
      allowNameMatch: undefined,
      createdVia: "ADMIN",
    });

    expect(outcome.kind).toBe("ambiguous");
    if (outcome.kind === "ambiguous") {
      expect(outcome.reason).toBe(StudentAmbiguityReason.NAME_MATCH_NEEDS_REVIEW);
      expect(outcome.candidates).toHaveLength(1);
    }
    // Nothing was written: no row created, no login attached.
    expect(calls.inserts).toBe(0);
    expect(calls.updates).toBe(0);
  });

  it("still reports several name matches as ambiguous", async () => {
    const other = { ...victimGhost, id: "other-row" };
    const { service } = makeResolver([[], [], [victimGhost, other]]);

    const outcome = await service.resolveOrCreate({
      ...autoClaimInput,
      allowNameMatch: undefined,
      createdVia: "ADMIN",
    });

    expect(outcome.kind).toBe("ambiguous");
    if (outcome.kind === "ambiguous") {
      expect(outcome.reason).toBe(StudentAmbiguityReason.MULTIPLE_NAME_MATCH);
    }
  });

  it("gives a homonym their own row rather than silently returning nobody's", async () => {
    // Student B signs in; A's row already exists with the same normalized name
    // and is already linked. Before the fix this returned A's row and inserted
    // nothing, leaving B with no student record.
    const claimedHomonym = { ...victimGhost, id: "student-a", userId: "student-a-user" };
    const { service, calls } = makeResolver([[], [], [claimedHomonym]]);

    const outcome = await service.resolveOrCreate({
      ...autoClaimInput,
      userId: "student-b-user",
      schoolEmail: "b@insa-hdf.fr",
    });

    expect(outcome.kind).toBe("created");
    expect(calls.inserts).toBe(2);
  });
});

describe("claim() binds logins to people, N-to-one", () => {
  it("links a SECOND login to a person who already has one", async () => {
    // The reported bug: a BDE member whose dashboard login already created the
    // row signs in on mobile, matches by schoolEmail, and must now be linked
    // rather than silently skipped.
    const alreadyLinked = { ...victimGhost, userId: "staff-login" };
    // 1 login miss, 2 schoolEmail hit, 3 identity-bound check (unbound),
    // 4 the re-read `claim` returns.
    const { service, calls } = makeResolver([[], [alreadyLinked], [], [alreadyLinked]]);

    const outcome = await service.resolveOrCreate({
      ...autoClaimInput,
      userId: "student-login",
    });

    expect(outcome.kind).toBe("matched");
    expect(calls.inserts).toBe(1); // the new identity row
  });

  it("is idempotent for a login already bound to the same person", async () => {
    const { service, calls } = makeResolver([
      [asJoined(victimGhost)], // step 1 resolves straight to the person
      [{ studentId: victimGhost.id }], // the bound check finds this same person
      [victimGhost], // the re-read `claim` returns
    ]);

    await service.resolveOrCreate(autoClaimInput);

    // Already bound: no second identity row, no dual-write.
    expect(calls.inserts).toBe(0);
    expect(calls.updates).toBe(0);
  });

  it("refuses to let one login answer for two different people", async () => {
    // The surviving invariant. The login is already bound to someone else.
    const { service } = makeResolver([[{ studentId: "somebody-else" }]]);

    await expect(service.claim("victim-row", "attacker-user")).rejects.toThrow(
      /déjà rattaché à un autre profil/i,
    );
  });
});

describe("auto-claim wiring", () => {
  const guard = readFileSync(
    join(__dirname, "../../../common/auth/guards/session.guard.ts"),
    "utf8",
  );
  const betterAuth = readFileSync(join(__dirname, "../../../common/auth/better-auth.ts"), "utf8");

  it("SessionGuard passes allowNameMatch: false to the resolver", () => {
    const fn = guard.slice(guard.indexOf("private async autoClaimStudent"));
    expect(fn).toContain("allowNameMatch: false");
  });

  /**
   * The guard is the only caller that must not match on name. If a future
   * refactor moves the auto-claim elsewhere, this catches the flag going missing
   * along with it.
   */
  it("the only resolveOrCreate call in the guard is the auto-claim one", () => {
    expect(guard.match(/resolveOrCreate\(/g)).toHaveLength(1);
  });

  /**
   * Defence in depth rather than the fix: /api/auth/* is terminal middleware, so
   * these routes bypass the whole Nest guard chain. Authentik owns identity.
   */
  it("better-auth's profile-mutation endpoints are disabled", () => {
    expect(betterAuth).toContain("disabledPaths");
    expect(betterAuth).toMatch(/disabledPaths:\s*\[[^\]]*"\/update-user"/);
  });

  /**
   * complete-profile is the one place a staff login asserts which student it
   * belongs to, with nothing proving the typed address is theirs. Left name
   * matching on, it would bind the caller to any namesake's record silently.
   */
  it("complete-profile matches on the typed schoolEmail only", () => {
    const me = readFileSync(join(__dirname, "../../../common/auth/me.controller.ts"), "utf8");
    const fn = me.slice(me.indexOf("async completeProfile"));
    expect(fn).toContain("allowNameMatch: false");
  });

  /** A position account is not a person — see the bdi@ retraction in 0068. */
  it("complete-profile refuses role accounts", () => {
    const me = readFileSync(join(__dirname, "../../../common/auth/me.controller.ts"), "utf8");
    const fn = me.slice(me.indexOf("async completeProfile"));
    expect(fn).toContain("user.isRoleAccount");
    expect(fn).toContain("ROLE_ACCOUNT_NOT_LINKABLE");
  });
});

/**
 * The two invariants that keep `school_email` usable as a matching key.
 *
 * Both are one line of source each and neither has a behavioural test that
 * would fail if it went missing, because the resolver's tests run against a
 * stub rather than a database. Losing either is a silent account-takeover
 * regression, so they are pinned as text — the same convention the auto-claim
 * flag above already uses.
 */
describe("school-email invariants", () => {
  const resolver = readFileSync(join(__dirname, "student-resolver.service.ts"), "utf8");

  it("routes a non-school address to personalEmail instead of schoolEmail", () => {
    const fn = resolver.slice(resolver.indexOf("function routeEmail"));
    expect(fn).toContain("isSchoolEmail(lower)");
    expect(fn).toMatch(/schoolEmail: lower, personalEmail: null/);
    expect(fn).toMatch(/schoolEmail: null, personalEmail: lower/);
  });

  it("never stamps schoolEmailVerifiedAt from a domain check", () => {
    // A school domain is a fact about the string. Proof that the caller reads
    // that mailbox comes only from the code flow, and Authentik lets a user
    // edit their own email without verifying the change.
    expect(resolver).not.toContain("schoolEmailVerifiedAt:");
  });

  it("matches on schoolEmail only when the row is verified or has no login", () => {
    const fn = resolver.slice(resolver.indexOf("// 2. By schoolEmail"));
    expect(fn).toContain("schoolEmailVerifiedAt");
    expect(fn).toContain("hasLiveIdentitySql");
  });
});
