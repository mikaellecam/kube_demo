import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ForbiddenException } from "@nestjs/common";
import type { ExecutionContext } from "@nestjs/common";
import type { Reflector } from "@nestjs/core";
import type { Database } from "@common/database/database.module";
import { AuthGroup, GrantLevel, type AuthenticatedUser } from "../types";
import { ALLOW_GROUPS_KEY } from "../decorators/groups.decorator";
import { ALLOW_WHILE_CHARTER_BLOCKED_KEY } from "../decorators/allow-while-charter-blocked.decorator";
import { CharterWriteBlockGuard } from "./charter-write-block.guard";

const SRC = join(__dirname, "../../..");

/**
 * Minimal Drizzle double for the two shapes `loadCharterFactsForOrgs` issues:
 * the clocks, select().from().limit(), then the facts,
 * select().from().leftJoin().leftJoin().where(). Anything else fails loudly
 * rather than silently returning nothing, which is what caught the change from
 * a single-org `.limit(1)` read to the batched one.
 *
 * The clocks are the regime the block was specified under. With none set
 * nothing blocks at all, which is the default and is covered in
 * `charter-access.spec.ts`; these tests are about the guard.
 */
const dbReturning = (rows: unknown[]): Database => {
  const chain = {
    select: () => chain,
    from: () => chain,
    limit: () => Promise.resolve([{ validityDays: 365, graceDays: 30, onboardingDays: 60 }]),
    leftJoin: () => chain,
    where: () => Promise.resolve(rows),
  };
  return chain as unknown as Database;
};

/** A database that must never be reached, proving a check short-circuited first. */
const inertDb = new Proxy(
  {},
  {
    get() {
      throw new Error("database must not be touched");
    },
  },
) as Database;

function user(over: Partial<AuthenticatedUser> = {}): AuthenticatedUser {
  return {
    sub: "svc-1",
    email: "svc@ac.bde-insa-hdf.com",
    name: "Asso",
    groups: ["a&c-account"],
    group: AuthGroup.AC_ACCOUNT,
    orgId: "org-1",
    isRoleAccount: true,
    fullAccess: false,
    grants: [],
    impersonator: null,
    ...over,
  };
}

function reflector(meta: Record<string, unknown>): Reflector {
  return {
    getAllAndOverride: (key: string) => meta[key],
  } as unknown as Reflector;
}

function context(method: string, current?: AuthenticatedUser): ExecutionContext {
  return {
    switchToHttp: () => ({ getRequest: () => ({ method, user: current }) }),
    getHandler: () => ({}),
    getClass: () => ({}),
  } as unknown as ExecutionContext;
}

/** An association past its grace window, as the facts query would return it. */
const BLOCKED_ROW = {
  // The batched loader keys its result map by this, so it must match user().orgId.
  orgId: "org-1",
  orgType: "ASSOCIATION" as const,
  orgCreatedAt: new Date("2020-01-01"),
  templateId: "tpl-1",
  templatePublishedAt: new Date("2020-01-01"),
  templateResignBy: null,
  charterTemplateId: "tpl-1",
  charterTemplateOrgType: "ASSOCIATION" as const,
  charterValidUntil: "2020-06-01",
  charterValidatedAt: new Date("2019-06-01"),
  latestPassationRecordedAt: null,
  extensionUntil: null,
  // Someone has been able to act for this org since long before the template.
  // Without a date here the org has never had dashboard access, its onboarding
  // runway has not started, and nothing can block it.
  firstAccessAt: new Date("2020-01-01"),
  hasPendingSubmission: false,
};

const AC_SURFACE = { [ALLOW_GROUPS_KEY]: [AuthGroup.BDI, AuthGroup.AC_ACCOUNT] };

describe("CharterWriteBlockGuard", () => {
  it("blocks a write from an association past its grace window", async () => {
    const guard = new CharterWriteBlockGuard(reflector(AC_SURFACE), dbReturning([BLOCKED_ROW]));
    await expect(guard.canActivate(context("POST", user()))).rejects.toThrow(ForbiddenException);
  });

  it("names the failure so a client can tell it from a generic refusal", async () => {
    const guard = new CharterWriteBlockGuard(reflector(AC_SURFACE), dbReturning([BLOCKED_ROW]));
    await guard.canActivate(context("POST", user())).catch((err: ForbiddenException) => {
      expect((err.getResponse() as { code: string }).code).toBe("CHARTER_EXPIRED");
    });
    expect.assertions(1);
  });

  it.each(["GET", "HEAD", "OPTIONS"])(
    "never touches the database for a %s, however lapsed the charter",
    async (method) => {
      const guard = new CharterWriteBlockGuard(reflector(AC_SURFACE), inertDb);
      await expect(guard.canActivate(context(method, user()))).resolves.toBe(true);
    },
  );

  it.each([AuthGroup.BDI, AuthGroup.BDE_STAFF, AuthGroup.STUDENTS])(
    "leaves %s alone entirely",
    async (group) => {
      const guard = new CharterWriteBlockGuard(reflector(AC_SURFACE), inertDb);
      await expect(guard.canActivate(context("POST", user({ group })))).resolves.toBe(true);
    },
  );

  it("lets an exempt route through without a query", async () => {
    const guard = new CharterWriteBlockGuard(
      reflector({ ...AC_SURFACE, [ALLOW_WHILE_CHARTER_BLOCKED_KEY]: true }),
      inertDb,
    );
    await expect(guard.canActivate(context("POST", user()))).resolves.toBe(true);
  });

  it("lets an impersonating BDI through, or they are trapped inside the block", async () => {
    // POST /impersonation/stop is itself an A&C-reachable mutating route, so
    // without this the only way out would be clearing the session cookie.
    const guard = new CharterWriteBlockGuard(reflector(AC_SURFACE), inertDb);
    const impersonating = user({
      impersonator: { sub: "bdi-1", email: "bdi@bde-insa-hdf.com", name: "BDI" },
    });
    await expect(guard.canActivate(context("POST", impersonating))).resolves.toBe(true);
  });

  it("checks the impersonator, not the full-access tier", async () => {
    // Under impersonation the tier resolved onto the request is the TARGET's, so
    // hasFullAccess() is false and would not have exempted anybody.
    const guard = new CharterWriteBlockGuard(reflector(AC_SURFACE), dbReturning([BLOCKED_ROW]));
    const notImpersonating = user({ fullAccess: true, impersonator: null });
    await expect(guard.canActivate(context("POST", notImpersonating))).rejects.toThrow(
      ForbiddenException,
    );
  });

  it("ignores a route that admits an A&C only by fail-open", async () => {
    // The /me pair, a personal expense claim, registering for an event: reachable
    // because GroupsGuard admits everybody when no groups are declared. Those are
    // person-facing, and the charter binds the organization.
    const guard = new CharterWriteBlockGuard(reflector({}), inertDb);
    await expect(guard.canActivate(context("POST", user()))).resolves.toBe(true);
  });

  it("ignores a route whose declared groups exclude A&C accounts", async () => {
    const guard = new CharterWriteBlockGuard(
      reflector({ [ALLOW_GROUPS_KEY]: [AuthGroup.BDI, AuthGroup.BDE_STAFF] }),
      inertDb,
    );
    await expect(guard.canActivate(context("POST", user()))).resolves.toBe(true);
  });

  it("lets a service account with no bound org through, so the service can say why", async () => {
    const guard = new CharterWriteBlockGuard(reflector(AC_SURFACE), inertDb);
    await expect(guard.canActivate(context("POST", user({ orgId: null })))).resolves.toBe(true);
  });

  it("blocks a club past its grace window, exactly as it blocks an association", async () => {
    // Clubs sign their own charter and are gated by it on identical terms. What
    // keeps a club out of the block before its campaign starts is the absence of
    // a CLUB template, covered below, not its type.
    const guard = new CharterWriteBlockGuard(
      reflector(AC_SURFACE),
      dbReturning([{ ...BLOCKED_ROW, orgType: "CLUB" as const }]),
    );
    await expect(guard.canActivate(context("POST", user()))).rejects.toThrow(ForbiddenException);
  });

  it("lets a club write while only the association charter is published", async () => {
    // `loadCharterFacts` joins the template on `org_type`, so a club reaches the
    // guard with no template at all while the BDE has published only the
    // associations'. Publishing one series therefore cannot block the other.
    const guard = new CharterWriteBlockGuard(
      reflector(AC_SURFACE),
      dbReturning([
        { ...BLOCKED_ROW, orgType: "CLUB" as const, templateId: null, templatePublishedAt: null },
      ]),
    );
    await expect(guard.canActivate(context("POST", user()))).resolves.toBe(true);
  });

  it("never blocks the BDE umbrella row", async () => {
    const guard = new CharterWriteBlockGuard(
      reflector(AC_SURFACE),
      dbReturning([{ ...BLOCKED_ROW, orgType: "UMBRELLA" as const }]),
    );
    await expect(guard.canActivate(context("POST", user()))).resolves.toBe(true);
  });

  it("lets an association write while its submission awaits review", async () => {
    const guard = new CharterWriteBlockGuard(
      reflector(AC_SURFACE),
      dbReturning([{ ...BLOCKED_ROW, hasPendingSubmission: true }]),
    );
    await expect(guard.canActivate(context("POST", user()))).resolves.toBe(true);
  });

  it("lets an association write while no template is published", async () => {
    const guard = new CharterWriteBlockGuard(
      reflector(AC_SURFACE),
      dbReturning([{ ...BLOCKED_ROW, templateId: null, templatePublishedAt: null }]),
    );
    await expect(guard.canActivate(context("POST", user()))).resolves.toBe(true);
  });
});

/**
 * The inventory, and the reason a fail-CLOSED guard is safe to run.
 *
 * The guard needs no metadata to block, so nothing can be forgotten INTO the
 * block. What can be forgotten is an exemption that should not be there, or an
 * organization-facing write landing on a controller the guard skips. Both sides
 * are pinned below.
 */
describe("charter write-block coverage", () => {
  function controllerFiles(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) return controllerFiles(full);
      return entry.name.endsWith(".controller.ts") ? [full] : [];
    });
  }

  interface Route {
    file: string;
    route: string;
    declared: boolean;
    exempt: boolean;
  }

  /** Every non-GET route an A&C account can reach, resolved as the reflector does. */
  function acWriteRoutes(): Route[] {
    const out: Route[] = [];
    for (const file of controllerFiles(SRC)) {
      const src = readFileSync(file, "utf8");
      const classAt = /^export (?:abstract )?class /m.exec(src);
      if (!classAt) continue;
      const header = src.slice(0, classAt.index);
      const body = src.slice(classAt.index);
      const classGroups = [...header.matchAll(/@AllowGroups\(([^)]*)\)/g)].at(-1)?.[1] ?? null;
      const verbs = [...body.matchAll(/^\s*@(Get|Post|Patch|Put|Delete)\(\s*(?:"([^"]*)")?/gm)];
      const bounds = [...verbs.map((m) => m.index), body.length];
      verbs.forEach((verb, i) => {
        if (verb[1] === "Get") return;
        const chunk = body.slice(bounds[i], bounds[i + 1]);
        // Route-level @AllowGroups fully overrides the class one; null means the
        // controller declares none and GroupsGuard then admits every group.
        const groups = /@AllowGroups\(([^)]*)\)/.exec(chunk)?.[1] ?? classGroups;
        if (groups !== null && !groups.includes("AC_ACCOUNT")) return;
        out.push({
          file: file.slice(SRC.length + 1),
          route: `${verb[1].toUpperCase()} ${verb[2] ?? ""}`.trim(),
          declared: groups !== null && groups.includes("AC_ACCOUNT"),
          exempt: /@AllowWhileCharterBlocked\(\)/.test(chunk),
        });
      });
    }
    return out;
  }

  it("finds the surface at all, guarding against a silently broken scan", () => {
    const routes = acWriteRoutes();
    expect(routes.length).toBeGreaterThan(50);
    expect(routes.some((r) => r.route === "POST" && r.file.includes("my-org-charter"))).toBe(true);
  });

  /**
   * Everything that stays writable while an association is blocked. Four
   * categories only: the exit, obligations already owed to a student, anything
   * that merely reduces, and writes that are really reads. Adding a fifth fails
   * here, which is the point.
   */
  it("pins the routes that survive the block", () => {
    const exempt = acWriteRoutes()
      .filter((r) => r.exempt)
      .map((r) => `${r.file} :: ${r.route}`)
      .sort();

    expect(exempt).toEqual(
      [
        // The exit. A gate whose only exit is behind the gate is a lockout.
        "modules/documents/controllers/my-org-charter.controller.ts :: POST",
        "modules/documents/controllers/my-org-charter.controller.ts :: POST :id/withdraw",
        // Re-signing needs a president, and naming one is a write. Gating these
        // would make the block a deadlock with no exit.
        "modules/organizations/controllers/my-org-mandates.controller.ts :: POST",
        "modules/organizations/controllers/my-org-mandates.controller.ts :: PATCH :id",
        "modules/organizations/controllers/my-org-mandates.controller.ts :: DELETE :id",
        "modules/rosters/controllers/rosters.controller.ts :: POST",
        "modules/rosters/controllers/rosters.controller.ts :: PATCH :id",
        "modules/rosters/controllers/rosters.controller.ts :: DELETE :id",
        "modules/rosters/controllers/rosters.controller.ts :: POST duplicate",
        // Giving dashboard access to the person who will sign is on the same
        // path out: under per-person access nobody else can act for the org.
        "modules/ac-access/controllers/my-org-access.controller.ts :: POST",
        "modules/ac-access/controllers/my-org-access.controller.ts :: DELETE :studentId",
        // Same category, one model later. Under the roster structure the
        // président is DESIGNATED by assigning the role carrying
        // officerKind = PRESIDENT, so these two are now on the path out of the
        // block for the same reason the mandate routes above are. The passation
        // is the event that re-clocks the charter in the first place: gating it
        // would block an association from recording the very handover that
        // starts its new grace window.
        "modules/ac-structure/controllers/my-org-roster-structure.controller.ts :: POST :membershipId/roles",
        "modules/ac-structure/controllers/my-org-roster-structure.controller.ts :: DELETE :membershipId/roles/:assignmentId",
        "modules/ac-structure/controllers/my-org-roster-structure.controller.ts :: POST passation",
        // The address the charter reminders are sent to. An association with a
        // stale one is warned into a void and then blocked, so leaving it unable
        // to fix that while blocked would make the silence self-sustaining.
        "modules/organizations/controllers/my-org.controller.ts :: PATCH :id/contact",
        // Obligations already owed to students. A blocked association may have
        // two hundred people holding sealed shotgun entries, and may be standing
        // at its own door with a scanner.
        "modules/events/controllers/events.controller.ts :: POST :id/close-registration",
        "modules/events/controllers/events.controller.ts :: POST :id/reopen-registration",
        "modules/events/controllers/events.controller.ts :: POST :id/publish-results",
        "modules/events/controllers/event-roster.controller.ts :: PATCH :id/registrations/:regId",
        // A swap is the same obligation: it hands a spot someone already gave up
        // to someone else, after publication.
        "modules/events/controllers/event-roster.controller.ts :: POST :id/registrations/swap",
        "modules/member-card/controllers/member-card.controller.ts :: POST scan",
        // Reductions. Blocking a removal traps people in a state they are trying
        // to leave, and clogs the BDE's own queues with items nobody wants.
        "modules/application/content/controllers/fiche.controller.ts :: POST :section/withdraw",
        "modules/application/feed/controllers/feed.controller.ts :: POST :id/withdraw",
        "modules/application/feed/controllers/feed.controller.ts :: DELETE :id",
        "modules/events/controllers/events.controller.ts :: POST :id/withdraw",
        "modules/events/controllers/events.controller.ts :: DELETE :id",
        "modules/documents/controllers/my-org-assemblies.controller.ts :: DELETE :id",
        "modules/documents/controllers/my-org-documents.controller.ts :: DELETE :id",
        "modules/documents/controllers/my-org-documents.controller.ts :: DELETE :id/assemblies/:assemblyId",
        "modules/treasury/requests/controllers/my-org-treasury-requests.controller.ts :: POST :id/cancel",
        // Writes that are really reads, and acknowledgements.
        "modules/notifications/controllers/notifications.controller.ts :: POST :id/read",
        "modules/push/controllers/communications.controller.ts :: POST preview",
        "modules/students/controllers/students.controller.ts :: POST search",
      ].sort(),
    );
  });

  /**
   * The other half of the line. These routes admit an A&C only because
   * GroupsGuard fails open on a controller declaring no groups, so the guard
   * skips them as person-facing rather than organization-facing.
   *
   * If an organization-facing write ever lands on one of these controllers it
   * would be silently unblockable, so the set is pinned. A new entry here is a
   * prompt to ask whether it belongs to the person or to the organization.
   */
  it("pins the writes an A&C reaches only by fail-open", () => {
    const undeclared = acWriteRoutes()
      .filter((r) => !r.declared)
      .map((r) => `${r.file} :: ${r.route}`)
      .sort();

    expect(undeclared).toEqual(
      [
        // The person behind the account, not the organization.
        "common/auth/me.controller.ts :: POST onboarding",
        "common/auth/me.controller.ts :: PATCH profile",
        "common/auth/me.controller.ts :: POST problem-reports",
        "common/auth/me.controller.ts :: POST link-confirm",
        "common/auth/me.controller.ts :: POST school-email/request",
        "common/auth/me.controller.ts :: POST school-email/confirm",
        "modules/account/account.controller.ts :: DELETE",
        "modules/push/controllers/me-push-tokens.controller.ts :: POST",
        "modules/push/controllers/me-push-tokens.controller.ts :: DELETE",
        "modules/subscriptions/controllers/me-notification-preferences.controller.ts :: PUT",
        "modules/subscriptions/controllers/me-subscriptions.controller.ts :: PUT",
        "modules/subscriptions/controllers/me-subscriptions.controller.ts :: POST",
        "modules/subscriptions/controllers/me-subscriptions.controller.ts :: DELETE :orgId",
        "modules/reimbursement-profiles/controllers/reimbursement-profiles.controller.ts :: PUT",
        // The person's own coloc, resolved from their student row.
        "modules/application/colocs/controllers/colocs.controller.ts :: PUT mine/request",
        "modules/application/colocs/controllers/colocs.controller.ts :: DELETE mine/request",
        "modules/application/colocs/controllers/colocs.controller.ts :: PATCH mine/visibility",
        "modules/application/colocs/controllers/colocs.controller.ts :: DELETE mine",
        "modules/application/colocs/controllers/colocs.controller.ts :: POST logo",
        "modules/application/colocs/controllers/colocs.controller.ts :: PUT mine/offer",
        "modules/application/colocs/controllers/colocs.controller.ts :: DELETE mine/offer",
        "modules/application/colocs/controllers/colocs.controller.ts :: POST mine/transfer",
        "modules/application/colocs/controllers/colocs.controller.ts :: DELETE mine/transfer",
        "modules/application/colocs/controllers/colocs.controller.ts :: POST transfers/:id/accept",
        "modules/application/colocs/controllers/colocs.controller.ts :: POST transfers/:id/refuse",
        // Which org this dashboard session acts for. A
        // person switching AWAY from a blocked org must never be refused.
        "common/auth/acting-org.controller.ts :: POST acting-org",
        // An individual reclaiming money they personally advanced.
        "modules/treasury/expense-reports/controllers/expense-reports.controller.ts :: POST",
        // A person taking or giving up a place at an event.
        "modules/events/controllers/events-public.controller.ts :: POST :id/register",
        "modules/events/controllers/events-public.controller.ts :: DELETE :id/register",
      ].sort(),
    );
  });

  /** The block is worthless if the surfaces it exists for are not on it. */
  it("keeps publishing, spending and notifying blocked", () => {
    const blocked = new Set(
      acWriteRoutes()
        .filter((r) => r.declared && !r.exempt)
        .map((r) => `${r.file} :: ${r.route}`),
    );
    for (const route of [
      "modules/application/content/controllers/fiche.controller.ts :: PUT card",
      "modules/application/feed/controllers/feed.controller.ts :: POST",
      "modules/events/controllers/events.controller.ts :: POST",
      "modules/events/controllers/events.controller.ts :: POST :id/submit",
      "modules/carte/controllers/my-place.controller.ts :: PUT my-place",
      "modules/push/controllers/communications.controller.ts :: POST broadcasts",
      "modules/treasury/requests/controllers/my-org-treasury-requests.controller.ts :: POST",
      "modules/documents/controllers/my-org-documents.controller.ts :: POST",
      // Recording a meeting is not the way out of a charter block, and it is
      // symmetrical with POST /my-org/documents just above. The way out is
      // POST /my-org/charter, which is exempt.
      "modules/documents/controllers/my-org-assemblies.controller.ts :: PUT :id/attendance",
      "modules/documents/controllers/my-org-assemblies.controller.ts :: PUT quorum-rules/:kind",
      // An association whose charter has lapsed should not be posting to its
      // own ledger either. Spending is spending, whichever books it lands on.
      "modules/treasury/my-org/controllers/my-org-ledger.controller.ts :: POST transactions",
      "modules/treasury/my-org/controllers/my-org-ledger.controller.ts :: POST bank-entries",
      // No `POST cash/movements` any more: the caisse has no write surface on
      // either side. Every movement is written by the compta détaillée line it
      // mirrors, so `POST transactions` above is the route that carries the
      // block for cash too.
      // Widening what a member may do, the money included, is not a way out
      // of a block either.
      "modules/ac-access/controllers/my-org-access.controller.ts :: PATCH :studentId/levels",
      // Paying the NDFs the association itself owes. A genuine judgement
      // call: "obligations already owed" above would also fit, since a member
      // who paid out of pocket is waiting on this, and blocking it bills the
      // org's paperwork failure to that member. It stays blocked because
      // approving posts a real expense to the ledger, which is spending, and
      // the grace window is short. Revisit if associations start sitting on
      // members' money while a charter is late.
      "modules/treasury/expense-reports/controllers/my-org-expense-reports.controller.ts :: POST :id/reimbursed",
      // Planning next year's spending is not the way out of a charter block
      // either, and it is the same shape as POST /my-org/documents.
      "modules/treasury/my-org/controllers/my-org-treasury.controller.ts :: POST budget",
    ]) {
      expect(blocked.has(route), `${route} must stay blocked`).toBe(true);
    }
  });

  it("registers the guard last in the chain", () => {
    const src = readFileSync(join(SRC, "common/auth/auth.module.ts"), "utf8");
    const guards = [...src.matchAll(/useClass: (\w+Guard)/g)].map((m) => m[1]);
    expect(guards.at(-1)).toBe("CharterWriteBlockGuard");
    expect(guards).toContain("SessionGuard");
    // It reads request.user, so it can never precede the guard that sets it.
    expect(guards.indexOf("CharterWriteBlockGuard")).toBeGreaterThan(
      guards.indexOf("SessionGuard"),
    );
  });
});

/** Keeps the unused import honest for lint. */
export const _grantLevelIsReferenced = GrantLevel.READ;
