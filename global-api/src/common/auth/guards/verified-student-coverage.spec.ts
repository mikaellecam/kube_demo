import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import type { ExecutionContext } from "@nestjs/common";
import { REQUIRE_VERIFIED_STUDENT_KEY } from "../decorators/require-verified-student.decorator";
import { VerifiedStudentGuard } from "./verified-student.guard";
import { canStudentInteract } from "../verified-student";
import { AuthGroup, type AuthenticatedUser } from "../types";

const SRC = join(__dirname, "../../..");

function student(): AuthenticatedUser {
  return {
    sub: "u1",
    email: "etudiant@insa-hdf.fr",
    name: "Etudiant",
    groups: ["students"],
    group: AuthGroup.STUDENTS,
    orgId: null,
    isRoleAccount: false,
    fullAccess: false,
    grants: [],
    impersonator: null,
  };
}

function ctx(user: AuthenticatedUser): ExecutionContext {
  return {
    getHandler: () => "handler",
    getClass: () => "class",
    switchToHttp: () => ({ getRequest: () => ({ user }) }),
  } as unknown as ExecutionContext;
}

function reflectorFor(meta: Record<string, unknown>) {
  return { getAllAndOverride: (key: string) => meta[key] } as never;
}

/** A db stub returning one students row from the guard's select chain. */
function dbReturning(row: unknown) {
  const chain = {
    select: () => chain,
    from: () => chain,
    innerJoin: () => chain,
    where: () => chain,
    limit: () => Promise.resolve(row === null ? [] : [row]),
  };
  return chain as never;
}

describe("canStudentInteract", () => {
  const now = new Date("2026-09-01T12:00:00Z");
  const future = new Date("2026-11-01T00:00:00Z");
  const past = new Date("2026-08-01T00:00:00Z");

  it("admits a proven school address even with no grace left", () => {
    expect(canStudentInteract({ schoolEmailVerifiedAt: past, accessGraceUntil: past }, now)).toBe(
      true,
    );
  });

  it("admits an unproven account while the grace window is open", () => {
    expect(canStudentInteract({ schoolEmailVerifiedAt: null, accessGraceUntil: future }, now)).toBe(
      true,
    );
  });

  it("refuses an unproven account once the grace window has closed", () => {
    expect(canStudentInteract({ schoolEmailVerifiedAt: null, accessGraceUntil: past }, now)).toBe(
      false,
    );
  });

  it("refuses an unproven account that never had a grace window", () => {
    expect(canStudentInteract({ schoolEmailVerifiedAt: null, accessGraceUntil: null }, now)).toBe(
      false,
    );
  });

  it("refuses when there is no student at all", () => {
    expect(canStudentInteract(null, now)).toBe(false);
  });
});

describe("VerifiedStudentGuard", () => {
  const open = { [REQUIRE_VERIFIED_STUDENT_KEY]: true };

  it("lets undecorated routes through untouched", async () => {
    const guard = new VerifiedStudentGuard(reflectorFor({}), dbReturning(null));
    await expect(guard.canActivate(ctx(student()))).resolves.toBe(true);
  });

  it("never applies to a non-student login", async () => {
    const guard = new VerifiedStudentGuard(reflectorFor(open), dbReturning(null));
    const staff = { ...student(), group: AuthGroup.BDE_STAFF, groups: ["bde"] };
    await expect(guard.canActivate(ctx(staff))).resolves.toBe(true);
  });

  it("admits a student inside their grace window", async () => {
    const row = {
      schoolEmailVerifiedAt: null,
      accessGraceUntil: new Date(Date.now() + 86_400_000),
    };
    const guard = new VerifiedStudentGuard(reflectorFor(open), dbReturning(row));
    await expect(guard.canActivate(ctx(student()))).resolves.toBe(true);
  });

  it("refuses an unproven student whose grace has expired", async () => {
    const row = {
      schoolEmailVerifiedAt: null,
      accessGraceUntil: new Date(Date.now() - 86_400_000),
    };
    const guard = new VerifiedStudentGuard(reflectorFor(open), dbReturning(row));
    await expect(guard.canActivate(ctx(student()))).rejects.toMatchObject({
      response: { code: "SCHOOL_EMAIL_NOT_VERIFIED" },
    });
  });

  it("refuses a login with no student profile at all", async () => {
    const guard = new VerifiedStudentGuard(reflectorFor(open), dbReturning(null));
    await expect(guard.canActivate(ctx(student()))).rejects.toMatchObject({
      response: { code: "SCHOOL_EMAIL_NOT_VERIFIED" },
    });
  });
});

/**
 * The fail-open backstop.
 *
 * `VerifiedStudentGuard` returns true for any route that forgot the decorator,
 * exactly like `GroupsGuard` does for a missing `@AllowGroups`. That is the
 * right runtime behaviour (a read route must not need an opt-out) and the wrong
 * thing to leave unwatched, because a new student-facing write then ships
 * ungated and nothing says so.
 *
 * So every route a student can reach is enumerated here and must be either
 * decorated or listed below with a reason. Adding one and classifying neither
 * fails the build.
 */
describe("verification gate covers every student-reachable route", () => {
  /**
   * Student-reachable WRITES that are deliberately ungated, and why.
   *
   * Only mutating verbs need an entry. Reads are ungated by policy, not by
   * oversight: an unproven account keeps full access to everything the BDE
   * publishes, and the point of the gate is to keep it out of the scarce and
   * the identity-bearing. Requiring a line here for each of the twenty-odd read
   * routes would bury the handful of decisions that actually matter.
   *
   * `GET /api/member-card/token` is the exception that proves it: it reads like
   * a read and is really a mint, so it IS gated, and "pins the gated set" below
   * fails if anyone quietly drops that.
   *
   * The through-line for what stays open: nothing that lets somebody LEAVE a
   * state they are already in. Gating "cancel my registration" or "unsubscribe"
   * would trap an expired account in a slot it no longer wants and in
   * notifications it cannot stop, punishing the student for the school's
   * provisioning delay.
   */
  const EXEMPT_WRITES: Record<string, string> = {
    "common/auth/me.controller.ts::POST onboarding":
      "first-run profile, necessarily precedes any verification",
    "common/auth/me.controller.ts::PATCH profile":
      "editing your own profile must never require the thing you edit it to obtain",
    "common/auth/me.controller.ts::POST problem-reports":
      "the channel somebody uses to report that verification itself is broken",
    "common/auth/me.controller.ts::POST link-confirm":
      "links a second login to the same person, an identity operation of its own",
    "common/auth/me.controller.ts::POST school-email/request":
      "the route that grants verification cannot require it",
    "common/auth/me.controller.ts::POST school-email/confirm": "same",
    "modules/events/controllers/events-public.controller.ts::DELETE :id/register":
      "cancelling frees the slot; an expired grace must not trap somebody in a registration",
    "modules/subscriptions/controllers/me-subscriptions.controller.ts::DELETE :orgId":
      "unsubscribing only ever reduces what we send",
    "modules/push/controllers/me-push-tokens.controller.ts::POST ":
      "device token registration is plumbing, not a preference; the toggles are the gate",
    "modules/push/controllers/me-push-tokens.controller.ts::DELETE ":
      "same, and it only ever stops sends",
    "modules/notifications/controllers/notifications.controller.ts::POST :id/read":
      "marking your own notification read",
    "modules/account/account.controller.ts::DELETE ":
      "erasing your own account is a right, not a feature",
    "modules/application/colocs/controllers/colocs.controller.ts::DELETE mine/request":
      "withdrawing a request only takes content out of the validation queue",
    "modules/application/colocs/controllers/colocs.controller.ts::PATCH mine/visibility":
      "the owner must always be able to take their address off the map; turning it " +
      "on only reveals content the BDE already approved",
    "modules/application/colocs/controllers/colocs.controller.ts::DELETE mine":
      "closing your own coloc only ever removes what students see",
    "modules/application/colocs/controllers/colocs.controller.ts::DELETE mine/offer":
      "closing an offer only takes it down",
    "modules/application/colocs/controllers/colocs.controller.ts::POST mine/transfer":
      "handing your coloc over is leaving it: an owner whose grace ran out must " +
      "still be able to pass it on, and the recipient's acceptance is gated",
    "modules/application/colocs/controllers/colocs.controller.ts::DELETE mine/transfer":
      "cancelling only withdraws a request",
    "modules/application/colocs/controllers/colocs.controller.ts::POST transfers/:id/refuse":
      "refusing changes nothing",
    "modules/cotisants/controllers/cotisation-claim.controller.ts::POST claim":
      "attaching a paper cotisation to your own account, proved by the phone number " +
      "given at the desk. Gating it on a proven school address would close it to " +
      "everyone it exists for: school mail no longer works, so nobody can verify, " +
      "and the whole cohort this serves paid on paper precisely because the " +
      "digital path was down. Its own proof is the phone number, and the import's " +
      "self_claim_enabled switch bounds the window.",
    "common/auth/acting-org.controller.ts::POST acting-org":
      "switches which A&C this dashboard session acts for, among orgs the person " +
      "already holds access to. Access is granted by the org's officers or the BDE, " +
      "not by a school address, and school mail no longer works anyway.",
    "modules/member-card/controllers/member-card.controller.ts::POST scan":
      "staff work, not student interaction: the caller is a BDE member scanning " +
      "somebody ELSE's card, and their own school address has no bearing on that. " +
      "Reachable by students only because a BDE member's phone is signed in with " +
      "their student login; the service refuses anyone who is not a BDE member.",
    "modules/inventory/controllers/inventory.controller.ts::POST items":
      "staff work on the BDE inventory, reachable by students only because a BDE " +
      "member's phone is signed in with their student login. InventoryAccessGuard " +
      "requires the person's inventory WRITE grant; a school address has no bearing.",
    "modules/inventory/controllers/inventory.controller.ts::POST photos": "same",
    "modules/inventory/controllers/inventory.controller.ts::PATCH items/:id": "same",
    "modules/inventory/controllers/inventory.controller.ts::POST items/:id/quantity": "same",
    "modules/inventory/controllers/inventory.controller.ts::POST items/:id/variants": "same",
    "modules/inventory/controllers/inventory.controller.ts::PATCH items/:id/variants/:variantId":
      "same",
    "modules/inventory/controllers/inventory.controller.ts::POST items/:id/variants/:variantId/quantity":
      "same",
    "modules/inventory/controllers/inventory.controller.ts::DELETE items/:id/variants/:variantId":
      "same",
    "modules/inventory/controllers/inventory.controller.ts::DELETE items/:id": "same",
    "modules/inventory/controllers/inventory-locations.controller.ts::POST ": "same",
    "modules/inventory/controllers/inventory-locations.controller.ts::PATCH :id": "same",
    "modules/inventory/controllers/inventory-locations.controller.ts::DELETE :id": "same",
    "modules/inventory/controllers/inventory-reservations.controller.ts::POST ": "same",
    "modules/inventory/controllers/inventory-reservations.controller.ts::POST :id/close": "same",
    "modules/inventory/controllers/inventory-reservations.controller.ts::POST :id/cancel": "same",
    "modules/inventory/controllers/inventory-categories.controller.ts::POST ": "same",
    "modules/inventory/controllers/inventory-categories.controller.ts::PATCH :id": "same",
    "modules/inventory/controllers/inventory-categories.controller.ts::DELETE :id": "same",
  };

  const READ_VERBS = new Set(["GET"]);

  function controllerFiles(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) return controllerFiles(full);
      return entry.name.endsWith(".controller.ts") ? [full] : [];
    });
  }

  /**
   * Comments are stripped first. Several controllers DISCUSS `@AllowStudents()`
   * in their header doc block without carrying it, and matching those would
   * pull genuinely public routes (the legal documents, which are `@Public()`)
   * into a list about students.
   */
  function stripComments(src: string): string {
    return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  }

  /** Every (file, verb, path) a student can reach, with whether it is gated. */
  function studentRoutes(file: string): { key: string; verb: string; gated: boolean }[] {
    const src = stripComments(readFileSync(file, "utf8"));
    const classAt = /^export (?:abstract )?class /m.exec(src);
    if (!classAt) return [];
    const header = src.slice(0, classAt.index);
    const body = src.slice(classAt.index);

    const classAllowsStudents = /@AllowStudents\(\)/.test(header);
    const rel = relative(SRC, file).replace(/\\/g, "/");

    const verbs = [...body.matchAll(/^\s*@(Get|Post|Patch|Put|Delete)\(\s*(?:"([^"]*)")?/gm)];
    const bounds = [...verbs.map((m) => m.index ?? 0), body.length];

    return verbs.flatMap((verb, i) => {
      const slice = body.slice(bounds[i], bounds[i + 1]);
      const reachable = classAllowsStudents || /@AllowStudents\(\)/.test(slice);
      if (!reachable) return [];
      const v = verb[1].toUpperCase();
      return [
        {
          key: `${rel}::${v} ${verb[2] ?? ""}`,
          verb: v,
          gated: /@RequireVerifiedStudent\(\)/.test(slice),
        },
      ];
    });
  }

  const routes = controllerFiles(SRC).flatMap(studentRoutes);

  it("finds the student surface (guards against a broken scanner)", () => {
    expect(routes.length).toBeGreaterThan(25);
    expect(routes.some((r) => r.gated)).toBe(true);
  });

  it("classifies every student-reachable write as gated or deliberately exempt", () => {
    const unclassified = routes
      .filter((r) => !READ_VERBS.has(r.verb) && !r.gated && !(r.key in EXEMPT_WRITES))
      .map((r) => r.key);
    expect(unclassified).toEqual([]);
  });

  it("keeps the exempt list honest (no stale entries)", () => {
    const keys = new Set(routes.map((r) => r.key));
    expect(Object.keys(EXEMPT_WRITES).filter((k) => !keys.has(k))).toEqual([]);
  });

  it("pins the gated set", () => {
    expect(
      routes
        .filter((r) => r.gated)
        .map((r) => r.key)
        .sort(),
    ).toEqual([
      "modules/application/colocs/controllers/colocs.controller.ts::POST logo",
      "modules/application/colocs/controllers/colocs.controller.ts::POST transfers/:id/accept",
      "modules/application/colocs/controllers/colocs.controller.ts::PUT mine/offer",
      "modules/application/colocs/controllers/colocs.controller.ts::PUT mine/request",
      "modules/events/controllers/events-public.controller.ts::POST :id/register",
      "modules/member-card/controllers/member-card.controller.ts::GET token",
      "modules/subscriptions/controllers/me-notification-preferences.controller.ts::PUT ",
      "modules/subscriptions/controllers/me-subscriptions.controller.ts::POST ",
      "modules/subscriptions/controllers/me-subscriptions.controller.ts::PUT ",
    ]);
  });
});
