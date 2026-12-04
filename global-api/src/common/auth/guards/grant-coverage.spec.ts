import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { REQUIRE_GRANT_KEY, type GrantRequirement } from "../decorators/grant.decorator";
import { ALLOW_GROUPS_KEY } from "../decorators/groups.decorator";
import { GrantGuard } from "./grant.guard";
import { GroupsGuard } from "./groups.guard";
import { AuthGroup, GrantLevel, userHasGrant, type AuthenticatedUser } from "../types";
import type { ExecutionContext } from "@nestjs/common";

const SRC = join(__dirname, "../../..");

function staff(grants: AuthenticatedUser["grants"] = []): AuthenticatedUser {
  return {
    sub: "u1",
    email: "membre@bde-insa-hdf.com",
    name: "Membre BDE",
    groups: ["bde"],
    group: AuthGroup.BDE_STAFF,
    orgId: null,
    isRoleAccount: false,
    fullAccess: false,
    grants,
    impersonator: null,
  };
}

/** An ExecutionContext carrying the resolved user; metadata comes from the reflector. */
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

describe("GrantGuard — a grant-less BDE_STAFF is refused", () => {
  const requirement: GrantRequirement = { module: "events", level: GrantLevel.WRITE };

  it("refuses BDE_STAFF holding no grants", () => {
    const guard = new GrantGuard(reflectorFor({ [REQUIRE_GRANT_KEY]: requirement }));
    expect(guard.canActivate(ctx(staff()))).toBe(false);
  });

  it("refuses BDE_STAFF holding only READ when WRITE is required", () => {
    const guard = new GrantGuard(reflectorFor({ [REQUIRE_GRANT_KEY]: requirement }));
    const user = staff([{ module: "events", level: GrantLevel.READ }]);
    expect(guard.canActivate(ctx(user))).toBe(false);
  });

  it("admits BDE_STAFF holding the WRITE grant", () => {
    const guard = new GrantGuard(reflectorFor({ [REQUIRE_GRANT_KEY]: requirement }));
    const user = staff([{ module: "events", level: GrantLevel.WRITE }]);
    expect(guard.canActivate(ctx(user))).toBe(true);
  });

  it("refuses a grant for a different module", () => {
    const guard = new GrantGuard(reflectorFor({ [REQUIRE_GRANT_KEY]: requirement }));
    const user = staff([{ module: "treasury", level: GrantLevel.WRITE }]);
    expect(guard.canActivate(ctx(user))).toBe(false);
  });
});

/**
 * An array requirement means "any of these modules". It exists for reference data
 * two modules legitimately share: `GET /api/organizations` is read both by the
 * treasury reports and by the Assos & Clubs module, and neither grant should have
 * to imply the other. The any-of must not become a back door, so it is held to the
 * same level check as a single module.
 */
describe("GrantGuard — any-of module requirements", () => {
  const requirement: GrantRequirement = {
    module: ["organizations", "assos-clubs"],
    level: GrantLevel.READ,
  };

  it("refuses BDE_STAFF holding neither module", () => {
    const guard = new GrantGuard(reflectorFor({ [REQUIRE_GRANT_KEY]: requirement }));
    expect(guard.canActivate(ctx(staff([{ module: "treasury", level: GrantLevel.WRITE }])))).toBe(
      false,
    );
  });

  it("admits BDE_STAFF holding either module", () => {
    const guard = new GrantGuard(reflectorFor({ [REQUIRE_GRANT_KEY]: requirement }));
    for (const module of ["organizations", "assos-clubs"]) {
      const user = staff([{ module, level: GrantLevel.READ }]);
      expect(guard.canActivate(ctx(user))).toBe(true);
    }
  });

  it("still enforces the level across every module in the list", () => {
    const write: GrantRequirement = {
      module: ["organizations", "assos-clubs"],
      level: GrantLevel.WRITE,
    };
    const guard = new GrantGuard(reflectorFor({ [REQUIRE_GRANT_KEY]: write }));
    const readOnly = staff([
      { module: "organizations", level: GrantLevel.READ },
      { module: "assos-clubs", level: GrantLevel.READ },
    ]);
    expect(guard.canActivate(ctx(readOnly))).toBe(false);
  });
});

describe("GroupsGuard — A&C accounts stay out of BDE-only surfaces", () => {
  it("refuses AC_ACCOUNT on a BDE-only controller", () => {
    const guard = new GroupsGuard(
      reflectorFor({ [ALLOW_GROUPS_KEY]: [AuthGroup.BDI, AuthGroup.BDE_STAFF] }),
    );
    const ac = { ...staff(), group: AuthGroup.AC_ACCOUNT, orgId: "org-1" };
    expect(guard.canActivate(ctx(ac))).toBe(false);
  });
});

/**
 * Source-level coverage checks. These are the routes the pre-production audit
 * found reachable by any BDE account holding zero grants; they exist so that
 * deleting a decorator fails the build rather than silently re-opening the hole.
 */
describe("grant coverage on the previously-ungated controllers", () => {
  function read(rel: string): string {
    return readFileSync(join(SRC, rel), "utf8");
  }

  /** The body of one method, up to the next member at class indentation. */
  function method(src: string, name: string): string {
    const start = src.search(new RegExp(`\\n  (?:private )?(?:async )?${name}[<(]`));
    expect(start, `${name} not found`).toBeGreaterThan(-1);
    const rest = src.slice(start + 1);
    const end = rest.slice(1).search(/\n {2}(?:async |private |\/\*\*|\/\/ ──)/);
    return end === -1 ? rest : rest.slice(0, end + 1);
  }

  /**
   * GENERAL-161: every BDE member may draft an app event from a project, so
   * create, cover upload and edit are the three routes left without the grant.
   * Exactly those three, and the service must still make the call on each.
   */
  it("every other events.controller route requires an events grant", () => {
    const src = read("modules/events/controllers/events.controller.ts");
    const routes = [...src.matchAll(/^\s*@(Get|Post|Patch|Delete)\(\s*(?:"([^"]*)")?/gm)];
    const ungated = routes
      .filter((r, i) => {
        const chunk = src.slice(r.index, routes[i + 1]?.index ?? src.length);
        return !chunk.includes('@RequireGrant("events",');
      })
      .map((r) => `${r[1]} ${r[2] ?? ""}`.trim());
    expect(routes.length).toBeGreaterThan(3);
    expect(ungated).toEqual(["Post", "Post image", "Patch :id"]);
  });

  it("a grant-less create or edit is held to a project's draft", () => {
    const events = read("modules/events/services/events.service.ts");
    expect(method(events, "create")).toMatch(/this\.ownerOrgForNewEvent\(dto, user\)/);
    expect(method(events, "ownerOrgForNewEvent")).toMatch(/!mayAuthorAppEvents\(user\)/);
    const update = method(events, "update");
    expect(update).toMatch(/!mayAuthor && !canDraftAppEvent\(user, existing\)/);
    // Re-checked under the row lock, or a publish racing the edit slips through.
    expect(update).toMatch(/!mayAuthor && !canDraftAppEvent\(user, locked\)/);
  });

  /**
   * The roster controller is the deliberate exception: a member of the
   * organising pôle runs the shotgun list without an `events` grant, so its
   * routes carry no `@RequireGrant` and the rule lives in EventAccessService.
   * These pin that every one of them still reaches the check, since the guard
   * no longer tells the story. The roster is student PII.
   */
  describe("event-roster.controller: access decided in the service", () => {
    it("declares no grant, so nobody mistakes the group gate for the whole story", () => {
      const src = read("modules/events/controllers/event-roster.controller.ts");
      expect(src).not.toMatch(/@RequireGrant\(/);
      const routes = src.match(/^\s*@(Get|Post|Patch|Put|Delete)\(/gm) ?? [];
      expect(routes).toHaveLength(6);
    });

    it("every read checks who may see the event", () => {
      const regs = read("modules/events/services/registrations.service.ts");
      for (const name of ["listForEvent", "history"]) {
        expect(method(regs, name)).toMatch(/this\.access\.assertCanView\(/);
      }
      const events = read("modules/events/services/events.service.ts");
      expect(method(events, "findOwn")).toMatch(/this\.access\.assertCanView\(/);
      // Without the grant, the list narrows to the caller's own pôles.
      expect(method(events, "listMine")).toMatch(
        /!userHasGrant\(user, "events", GrantLevel\.READ\)[\s\S]*this\.access\.myPoleIds\(user\)/,
      );
    });

    it("every edit checks who may edit the list", () => {
      const regs = read("modules/events/services/registrations.service.ts");
      for (const name of ["adjust", "swap"]) {
        expect(method(regs, name)).toMatch(/this\.access\.assertCanManageRoster\(user,/);
      }
    });
  });

  it("every feed.controller route requires an application grant", () => {
    const src = read("modules/application/feed/controllers/feed.controller.ts");
    const routes = src.match(/^\s*@(Get|Post|Patch|Delete)\(/gm) ?? [];
    const grants = src.match(/@RequireGrant\("application",/g) ?? [];
    expect(routes.length).toBeGreaterThan(0);
    expect(grants).toHaveLength(routes.length);
  });
});

/**
 * The cotisant register is the one BDE-wide surface with no module grant at all:
 * the permanence stand is held by whoever is free, so the reads and the create
 * are gated by group alone. That makes `@AllowGroups` the entire authorization
 * story here, and these assertions are what keep the two halves of it honest —
 * the class must not narrow back to BDI (which would silently re-break the
 * stand), and it must not widen to an A&C or a student (which would hand a club's
 * shared credential the paying-student directory).
 *
 * Note for anyone reading the inventory below: neither this controller nor the
 * widened `POST /students/search` enters it. `reachableRoutes` only counts routes
 * that carry a `@RequireGrant` AND admit an A&C; the one grant-gated route here
 * (`PATCH :id/date`) inherits the class groups, which do not.
 */
describe("cotisants — the register is BDE-wide by group, not by grant", () => {
  function read(rel: string): string {
    return readFileSync(join(SRC, rel), "utf8");
  }

  const COTISANTS = "modules/cotisants/controllers/cotisants.controller.ts";

  it("keeps the register open to BDI + BDE staff at class level", () => {
    expect(read(COTISANTS)).toMatch(
      /@Controller\("cotisants"\)\n@AllowGroups\(AuthGroup\.BDI, AuthGroup\.BDE_STAFF\)/,
    );
  });

  it("never admits an A&C account or a student", () => {
    const code = read(COTISANTS)
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\/\/.*$/gm, "");
    expect(code).not.toContain("AC_ACCOUNT");
    expect(code).not.toContain("@AllowStudents");
    expect(code).not.toMatch(/^\s*@Public\(\)$/m);
  });

  /**
   * Undoing now follows recording: every route inherits the class decorator and
   * NO route carries an override of its own.
   *
   * Counted file-wide rather than checked in a window after each verb, for the
   * same reason the students assertion below does it: a decorator written ABOVE
   * a verb still applies, so a forward-only `slice(idx, idx + 400)` can neither
   * prove a narrowing is absent nor catch one added later. A count also fails on
   * a widening that a `not.toContain("@AllowGroups(AuthGroup.BDI)")` would sail
   * through, such as a route-level `@AllowGroups(AuthGroup.BDI,
   * AuthGroup.AC_ACCOUNT)`.
   */
  it("carries exactly one @AllowGroups, on the class", () => {
    const code = read(COTISANTS)
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\/\/.*$/gm, "");
    expect(code.match(/@AllowGroups\(/g) ?? []).toHaveLength(1);
    expect(code.indexOf("@AllowGroups(")).toBeLessThan(
      code.indexOf("export class CotisantsController"),
    );
  });

  /**
   * The archive rule moved from a decorator into the service, where the batch is
   * in scope, so the guard no longer tells the whole story. Pin the wiring: if
   * the actor stops being threaded through, `canUnwindCotisation` cannot run and
   * a settled batch silently becomes unwindable by ~50 stand logins.
   */
  it("threads the acting login into archive so the unwind rule can run", () => {
    const src = read(COTISANTS);
    expect(src).toContain("this.cotisants.archive(id, actor)");
    expect(src).toMatch(/@Delete\(":id"\)[\s\S]{0,400}@CurrentUser\(\) actor/);
    expect(read("modules/cotisants/services/cotisants.service.ts")).toContain(
      "canUnwindCotisation(actor, settled)",
    );
  });

  /**
   * Moving a payment's date moves it between compta lines, so it is the
   * treasurer's, unlike every other route here. Without the grant it would fall
   * back to the class groups and open to every stand login.
   */
  it("keeps the payment-date move behind treasury WRITE", () => {
    expect(read(COTISANTS)).toMatch(
      /@Patch\(":id\/date"\)\n\s*@RequireGrant\("treasury", GrantLevel\.WRITE\)/,
    );
  });

  /**
   * Same reason for moving a payment onto another cotisation (GENERAL-141): it
   * reattributes money in lines the treasurer may have signed off, and without
   * the grant it would open to every stand login.
   */
  it("keeps the payment transfer behind treasury WRITE", () => {
    expect(read(COTISANTS)).toMatch(
      /@Post\(":id\/transfer"\)\n\s*@RequireGrant\("treasury", GrantLevel\.WRITE\)/,
    );
  });

  /**
   * PATCH is only safe without an override because it no longer restates money.
   * Re-adding any of these fields puts a ledger-restating write back on a route
   * open to every BDE account: `cotisationType` re-prices from TODAY's tariff,
   * `paymentMethod` has to move the row between batches, and `mandateYear` is
   * the field `cardStatus` reads, so it mints a membership with no treasury
   * signal at all.
   */
  it("keeps the update DTO to notes only", () => {
    const dto = read("modules/cotisants/dto/cotisant.dto.ts")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\/\/.*$/gm, "");
    const start = dto.indexOf("export class UpdateCotisantDto");
    // Bounded at the next declaration: CotisantQueryDto and CotisantWithStudent
    // both legitimately carry these names, and a slice to EOF would swallow them.
    const end = dto.indexOf("export class CotisantQueryDto");
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const body = dto.slice(start, end);
    for (const field of ["mandateYear", "paymentMethod", "cotisationType"]) {
      expect(body).not.toMatch(new RegExp(`\\b${field}\\b`));
    }
    expect(body).toMatch(/\bnotes\b/);
  });

  /**
   * The amount is stamped server-side from app_settings. A caller-supplied one
   * would be an unvalidated string SUMmed straight onto the ledger line and, for
   * ESPECES, credited to the caisse — by any of ~50 staff logins.
   */
  it("gives the create DTO no amount override", () => {
    // Comments stripped first: the class carries a doc block explaining why the
    // field is absent, and matching that prose would fail the build for saying
    // the right thing. The check is then for the identifier anywhere in the
    // class body, not for one spelling of it — `amount?:`, `amount!:` and a
    // decorated re-add are all the same defect.
    const dto = read("modules/cotisants/dto/cotisant.dto.ts")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\/\/.*$/gm, "");
    const start = dto.indexOf("export class CreateCotisantDto");
    const end = dto.indexOf("export class UpdateCotisantDto");
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    expect(dto.slice(start, end)).not.toMatch(/\bamount\b/);
  });

  /**
   * Same rule for the demi-to-full top-up (GENERAL-96), open to the same stand
   * logins: the second demi is stamped from app_settings, never sent. The slice
   * also covers the double-payment DTOs declared after it (GENERAL-141).
   */
  it("gives the upgrade DTO no amount override", () => {
    const dto = read("modules/cotisants/dto/cotisant.dto.ts")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\/\/.*$/gm, "");
    const start = dto.indexOf("export class UpgradeCotisationDto");
    const end = dto.indexOf("export interface CotisantWithStudent");
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    expect(dto.slice(start, end)).not.toMatch(/\bamount\b/);
  });

  /**
   * Widening the typeahead is only safe because the list route stayed put: the
   * summary drops phone / matricule / birthDate / notes and caps at 8 rows, while
   * `GET /students` returns whole rows behind a page parameter.
   */
  it("opens the student typeahead to BDE staff while the list stays BDI-only", () => {
    const src = read("modules/students/controllers/students.controller.ts");
    expect(src).toMatch(/@Controller\("students"\)\n(?:\/\/.*\n)*@AllowGroups\(AuthGroup\.BDI\)\n/);

    // Whole-file, not a window around one route. A window anchored on a verb
    // decorator only looks forward, so a widening written ABOVE the verb it
    // applies to would slip past it; counting occurrences cannot be dodged that
    // way. Comments stripped so the prose explaining the split does not count.
    const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    const widenings = [...code.matchAll(/BDE_STAFF/g)];
    expect(widenings).toHaveLength(1);

    // ...and the single one belongs to the typeahead, between its @Post and its
    // handler body. Anywhere else means another route was opened.
    const search = code.indexOf('@Post("search")');
    const handler = code.indexOf("async search(");
    expect(search).toBeGreaterThan(-1);
    expect(handler).toBeGreaterThan(search);
    expect(widenings[0].index).toBeGreaterThan(search);
    expect(widenings[0].index).toBeLessThan(handler);
    expect(code.slice(search, handler)).toContain(
      "@AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF, AuthGroup.AC_ACCOUNT)",
    );
  });

  it("drops the dead cotisations grant key from the mirrored module list", () => {
    expect(read("modules/permissions/dto/permission.dto.ts")).not.toMatch(/^\s*"cotisations",$/m);
  });
});

/**
 * Event permanences are the second grant-less money surface, for the same reason
 * as the cotisant register: the stand is held by whoever is free that hour.
 *
 * This block matters more than the cotisants one, because nothing else in the
 * suite can see this controller. `reachableRoutes` only counts routes carrying a
 * `@RequireGrant`, and there are none here, so the inventory at the bottom of
 * this file reports zero either way. Meanwhile `GroupsGuard` FAILS OPEN for a
 * controller declaring no groups, and an A&C bypasses `GrantGuard` outright.
 * Delete the one class decorator and every club's shared credential, plus every
 * student, reaches the whole encaissement surface with a green build.
 *
 * So the decorator itself is the assertion.
 */
describe("permanences — the stand is BDE-wide by group, not by grant", () => {
  function read(rel: string): string {
    return readFileSync(join(SRC, rel), "utf8");
  }

  const PERMANENCES = "modules/permanences/controllers/permanences.controller.ts";
  const stripped = (rel: string): string =>
    read(rel)
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\/\/.*$/gm, "");

  it("keeps the stand open to BDI + BDE staff at class level", () => {
    expect(read(PERMANENCES)).toMatch(
      /@Controller\("permanences"\)\n@AllowGroups\(AuthGroup\.BDI, AuthGroup\.BDE_STAFF\)/,
    );
  });

  it("never admits an A&C account or a student", () => {
    const code = stripped(PERMANENCES);
    expect(code).not.toContain("AC_ACCOUNT");
    expect(code).not.toContain("@AllowStudents");
    expect(code).not.toMatch(/^\s*@Public\(\)$/m);
  });

  /**
   * Counted file-wide rather than in a window after each verb: a decorator
   * written ABOVE a verb still applies, so a forward-only slice can neither prove
   * a narrowing is absent nor catch one added later. A count also fails on a
   * widening such as a route-level `@AllowGroups(AuthGroup.BDI,
   * AuthGroup.AC_ACCOUNT)`, which a `not.toContain` would sail through.
   */
  it("carries exactly one @AllowGroups, on the class", () => {
    const code = stripped(PERMANENCES);
    expect(code.match(/@AllowGroups\(/g) ?? []).toHaveLength(1);
    expect(code.indexOf("@AllowGroups(")).toBeLessThan(
      code.indexOf("export class PermanencesController"),
    );
  });

  /**
   * No grant on any route, deliberately, and no `@BdiOnly` either. A grant here
   * would have to be issued to the whole bureau and would be wiped by the annual
   * reset; `@BdiOnly` would put the stand behind the four platform-handover
   * surfaces and strand the crew at the table.
   */
  it("carries no module grant and reserves nothing to BDI", () => {
    const code = stripped(PERMANENCES);
    expect(code).not.toContain("@RequireGrant");
    expect(code).not.toContain("@BdiOnly");
  });

  /**
   * The module must never create a student. Bulk person creation is what makes
   * `cotisation-import.controller.ts` `@BdiOnly()`, and it is the single reason
   * this surface can stay at group level, so it is pinned rather than trusted.
   */
  it("creates no student anywhere in the module", () => {
    const dir = join(SRC, "modules/permanences");
    const files: string[] = [];
    const walk = (d: string): void => {
      for (const entry of readdirSync(d, { withFileTypes: true })) {
        const full = join(d, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".spec.ts")) files.push(full);
      }
    };
    walk(dir);
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) {
      const code = readFileSync(f, "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/\/\/.*$/gm, "");
      expect(code).not.toContain("insert(students)");
      expect(code).not.toContain("resolveOrCreate");
      expect(code).not.toContain("StudentResolverService");
    }
  });

  /**
   * The reopen and void rules moved into the service, where the session is in
   * scope, so the guard no longer tells the whole story. Pin the wiring: if the
   * actor stops being threaded through, `canReopenPermanenceSession` cannot run
   * and an imported session silently becomes correctable by every stand login.
   */
  it("threads the acting login into void and reopen so the ledger rule can run", () => {
    const src = read(PERMANENCES);
    expect(src).toMatch(/@Delete\("payments\/:id"\)[\s\S]{0,400}@CurrentUser\(\) actor/);
    expect(src).toMatch(/@Post\("sessions\/:id\/reopen"\)[\s\S]{0,400}@CurrentUser\(\) actor/);
    const service = read("modules/permanences/services/permanences.service.ts");
    expect(service).toContain("canReopenPermanenceSession(actor, row.importedAt !== null)");
    expect(service).toContain("canReopenPermanenceSession(actor, session.importedAt !== null)");
  });

  /**
   * The money leaves the stand only through the treasurer. These three routes are
   * the entire bridge into compta détaillée, and each one is the treasurer's.
   */
  it("keeps the compta handoff behind treasury grants", () => {
    const src = read("modules/treasury/transactions/controllers/transactions.controller.ts");
    expect(src).toMatch(
      /@Get\("permanence-sessions"\)\n\s*@RequireGrant\("treasury", GrantLevel\.READ\)/,
    );
    expect(src).toMatch(
      /@Post\("permanence-sessions\/:id\/import"\)\n\s*@RequireGrant\("treasury", GrantLevel\.WRITE\)/,
    );
    expect(src).toMatch(
      /@Delete\("permanence-sessions\/:id\/import"\)\n\s*@RequireGrant\("treasury", GrantLevel\.WRITE\)/,
    );
  });
});

function acAccount(grants: AuthenticatedUser["grants"] = []): AuthenticatedUser {
  return {
    sub: "svc-1",
    email: "club@ac.bde-insa-hdf.com",
    name: "Club de test",
    groups: ["a&c-account"],
    group: AuthGroup.AC_ACCOUNT,
    orgId: "2e69758f-6ae8-4eaf-9a89-c6959248510e",
    isRoleAccount: true,
    fullAccess: false,
    grants,
    impersonator: null,
  };
}

/**
 * An A&C service account is provisioned in Authentik with a group and an `org_id`
 * and nothing else. It holds zero rows in permission_grants by design, so a module
 * grant can only ever 403 it on its own pages. The GrantGuard lets it through; what
 * bounds it is `@AllowGroups` plus the org scoping every service applies.
 */
describe("GrantGuard — an A&C service account passes by group", () => {
  const requirement: GrantRequirement = { module: "events", level: GrantLevel.WRITE };

  it("admits AC_ACCOUNT holding no grants at all", () => {
    const guard = new GrantGuard(reflectorFor({ [REQUIRE_GRANT_KEY]: requirement }));
    expect(guard.canActivate(ctx(acAccount()))).toBe(true);
  });

  it("still refuses a grant-less BDE_STAFF on the same requirement", () => {
    const guard = new GrantGuard(reflectorFor({ [REQUIRE_GRANT_KEY]: requirement }));
    expect(guard.canActivate(ctx(staff()))).toBe(false);
  });
});

/**
 * The bypass lives in the GUARD and must never move into `userHasGrant`, which
 * services call directly. Two of those calls decide who may scan a student's card:
 * `member-card.service.ts` gates standing scanner access, and
 * `registrations.service.ts` returns early on this grant BEFORE its own-event
 * ownership check. An A&C that satisfied it would be able to read any student's
 * full identity and scan any org's event door, which the service-account runbook
 * forbids outright.
 */
describe("userHasGrant — the bypass stays out of the service layer", () => {
  it("does not give an A&C the member-card grant", () => {
    expect(userHasGrant(acAccount(), "member-card", GrantLevel.READ)).toBe(false);
  });

  it("does not give an A&C any other module either", () => {
    for (const module of ["events", "application", "treasury"]) {
      expect(userHasGrant(acAccount(), module, GrantLevel.READ)).toBe(false);
    }
  });

  it("still honours a real grant row and the BDI bypass", () => {
    expect(userHasGrant(acAccount([{ module: "events", level: GrantLevel.WRITE }]), "events")).toBe(
      true,
    );
    expect(userHasGrant({ ...staff(), group: AuthGroup.BDI }, "member-card")).toBe(true);
  });
});

/**
 * The Assos & Clubs domain. It is the BDE's cross-org administration of the
 * clubs, so every route is BDE-only and grant-gated, and no A&C account may
 * reach any of it — an A&C's own surfaces are its own modules (rosters, fiche
 * self-service, org categories, my-place), which this domain deliberately does
 * not touch.
 *
 * These assertions are what keep that true. Without them the cheap way to give
 * the pôle access to something is to widen an existing A&C-facing controller,
 * which is a no-op for A&C accounts (they bypass GrantGuard) while quietly
 * enlarging the reachability inventory below.
 */
describe("assos-clubs — the new module stays BDE-only", () => {
  const AC_CONTROLLERS = [
    "modules/assos-clubs/overview/controllers/ac-overview.controller.ts",
    "modules/assos-clubs/org-detail/controllers/ac-org-detail.controller.ts",
    "modules/assos-clubs/fiches/controllers/ac-fiches-admin.controller.ts",
    "modules/assos-clubs/fiches/controllers/ac-submissions.controller.ts",
    "modules/assos-clubs/rosters/controllers/ac-rosters-admin.controller.ts",
    "modules/assos-clubs/categories/controllers/ac-categories-admin.controller.ts",
    "modules/assos-clubs/catalogue/controllers/org-catalogue.controller.ts",
    "modules/assos-clubs/documents/controllers/ac-charters-admin.controller.ts",
    "modules/assos-clubs/documents/controllers/ac-charter-templates-admin.controller.ts",
    "modules/assos-clubs/documents/controllers/ac-documents-admin.controller.ts",
    "modules/assos-clubs/documents/controllers/ac-mandates-admin.controller.ts",
  ];

  const read = (rel: string) => readFileSync(join(SRC, rel), "utf8");

  /**
   * Source with comments removed. Every "must not contain" check below has to
   * run on this: these files explain in prose exactly which groups and
   * decorators they deliberately avoid, and matching that prose would fail the
   * build for saying the right thing.
   */
  const code = (rel: string) =>
    read(rel)
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\/\/.*$/gm, "");

  it.each(AC_CONTROLLERS)("gates every route on %s behind assos-clubs", (rel) => {
    const src = read(rel);
    const routes = src.match(/^\s*@(Get|Post|Put|Patch|Delete)\(/gm) ?? [];
    const grants = [...src.matchAll(/@RequireGrant\(([^)]*)\)/g)].map((m) => m[1]);
    expect(routes.length).toBeGreaterThan(0);
    expect(grants).toHaveLength(routes.length);
    // The capture also covers the array form, @RequireGrant(["a", "assos-clubs"], …).
    for (const grant of grants) expect(grant).toContain('"assos-clubs"');
  });

  it.each(AC_CONTROLLERS)("keeps %s unreachable by an A&C or a student", (rel) => {
    // The decorator pairing is checked on the raw source, where the two lines
    // are adjacent; everything else on the comment-free form.
    expect(read(rel)).toMatch(
      /@Controller\("[^"]*"\)\n@AllowGroups\(AuthGroup\.BDI, AuthGroup\.BDE_STAFF\)/,
    );
    const src = code(rel);
    expect(src).not.toContain("AC_ACCOUNT");
    expect(src).not.toMatch(/^\s*@Public\(\)$/m);
    expect(src).not.toContain("@AllowStudents");
  });

  /**
   * Every mutation is WRITE, never READ. A READ grant is what the pôle gets to
   * look at the clubs; publishing a fiche, approving a submission, editing a
   * roster or curating the theme catalogue all change what students see, so
   * they are a separate decision.
   */
  it.each([
    [
      "fiches/controllers/ac-fiches-admin.controller.ts",
      ['@Post("image")', '@Put(":orgId/card")', '@Put(":orgId/detail")'],
    ],
    [
      "fiches/controllers/ac-submissions.controller.ts",
      ['@Post(":id/approve")', '@Post(":id/reject")'],
    ],
    [
      "rosters/controllers/ac-rosters-admin.controller.ts",
      ["@Post()", '@Post("duplicate")', '@Patch(":id")', '@Delete(":id")'],
    ],
    [
      "categories/controllers/ac-categories-admin.controller.ts",
      ["@Post()", '@Patch(":id")', '@Delete(":id")', '@Post(":id/restore")'],
    ],
    ["org-detail/controllers/ac-org-detail.controller.ts", ['@Put(":orgId/categories")']],
    [
      "catalogue/controllers/org-catalogue.controller.ts",
      ["@Post()", '@Post("bulk")', '@Patch(":id")', '@Delete(":id")', '@Post(":id/restore")'],
    ],
    // Accepting or refusing a charter decides whether an association can write
    // to the platform at all, and extending its deadline overrides that
    // decision. Chasing one sends mail in the BDE's name. None of those is a
    // "looking at the clubs" action.
    [
      "documents/controllers/ac-charters-admin.controller.ts",
      [
        '@Post("remind/:orgId")',
        '@Post("extend/:orgId")',
        '@Post(":id/validate")',
        '@Post(":id/reject")',
      ],
    ],
    // Publishing re-clocks every association at once.
    [
      "documents/controllers/ac-charter-templates-admin.controller.ts",
      ["@Post()", '@Post(":id/publish")'],
    ],
    [
      "documents/controllers/ac-documents-admin.controller.ts",
      ['@Post("categories")', '@Patch("categories/:id")', '@Delete("categories/:id")'],
    ],
    ["documents/controllers/ac-mandates-admin.controller.ts", ["@Post()", '@Patch(":id")']],
  ])("requires WRITE for every mutation on %s", (rel, routes) => {
    const src = read(`modules/assos-clubs/${rel}`);
    for (const route of routes) {
      const idx = src.indexOf(route);
      expect(idx, `${route} not found in ${rel}`).toBeGreaterThan(-1);
      expect(src.slice(idx, idx + 260)).toContain("GrantLevel.WRITE");
    }
  });

  /**
   * Reading an association's own filing cabinet takes WRITE, not READ, and that
   * asymmetry is deliberate rather than an oversight. Its bilan financier,
   * statuts and récépissé de préfecture are private legal papers; the owner's
   * decision was that only staff who already administer the associations may
   * open them, not everyone who can see the club list. Every access is also
   * audited as a READ, so opening one names who looked.
   */
  it("reserves an association's private documents to assos-clubs WRITE", () => {
    const src = read("modules/assos-clubs/documents/controllers/ac-documents-admin.controller.ts");
    for (const route of ['@Get("orgs/:orgId")', '@Get("orgs/:orgId/:id/file")']) {
      const idx = src.indexOf(route);
      expect(idx, `${route} not found`).toBeGreaterThan(-1);
      const block = src.slice(idx, idx + 260);
      expect(block).toContain("GrantLevel.WRITE");
      expect(block).toContain('action: "READ"');
    }
  });

  /**
   * The charter queue and the compliance board stay at READ, so anyone in the
   * pôle can see who is out of compliance and chase them without being able to
   * decide the outcome.
   */
  it("keeps the charter queue and board readable at READ", () => {
    const src = read("modules/assos-clubs/documents/controllers/ac-charters-admin.controller.ts");
    for (const route of ['@Get("board")', "@Get()"]) {
      const idx = src.indexOf(route);
      expect(idx, `${route} not found`).toBeGreaterThan(-1);
      expect(src.slice(idx, idx + 200)).toContain("GrantLevel.READ");
    }
  });

  /**
   * The pôle has no org of its own, so there is no implicit one to fall back on.
   * Making `orgId` required on the DTO puts that rule in the global
   * ValidationPipe, ahead of any handler code: unlike a helper branch, it cannot
   * be forgotten on a route added later.
   */
  it("makes the admin roster demand an explicit org", () => {
    const dto = read("modules/assos-clubs/rosters/dto/ac-roster-admin.dto.ts");
    expect(dto).toMatch(/@IsUUID\(\)\n\s*orgId!: string;/);
    expect(dto).not.toMatch(/orgId\?: string/);

    const src = read("modules/assos-clubs/rosters/controllers/ac-rosters-admin.controller.ts");
    const handlers = src.match(/^\s*@(Get|Post|Patch|Delete)\(/gm) ?? [];
    const uses = src.match(/query\.orgId/g) ?? [];
    expect(handlers.length).toBeGreaterThan(0);
    expect(uses.length).toBeGreaterThanOrEqual(handlers.length);
  });

  /**
   * The one irreversible action in the module. A WRITE grant lets the pôle set a
   * club up and archive it; erasing the row is a different decision, and the
   * route-level @AllowGroups overrides the class-level one entirely.
   */
  it("keeps the hard delete BDI-only", () => {
    const src = read("modules/assos-clubs/catalogue/controllers/org-catalogue.controller.ts");
    const idx = src.indexOf('@Delete(":id/permanent")');
    expect(idx).toBeGreaterThan(-1);
    expect(src.slice(idx, idx + 260)).toContain("@AllowGroups(AuthGroup.BDI)");
  });

  /**
   * The A&C's own read of its org stayed behind when the catalogue moved. It has
   * to keep BOTH properties: admitting AC_ACCOUNT, and carrying no grant. That
   * pairing is what holds the reachability inventory below at its current size.
   */
  it("keeps the A&C org self-read grant-free", () => {
    const src = code("modules/organizations/controllers/my-org.controller.ts");
    expect(src).toContain("AuthGroup.AC_ACCOUNT");
    expect(src).not.toContain("@RequireGrant");
  });

  /**
   * The org list is reference data with four unrelated consumers (the treasury
   * relevé, the comms audience picker, the event owner picker, and this module),
   * so it takes either grant. If this ever collapses to one, the other side
   * silently gets an empty dropdown rather than an error.
   */
  it("lets either grant read the org list", () => {
    const src = read("modules/assos-clubs/catalogue/controllers/org-catalogue.controller.ts");
    expect(src).toContain('@RequireGrant(["organizations", "assos-clubs"], GrantLevel.READ)');
  });

  it("keeps the cross-org overview free of student PII", () => {
    // A READ-level endpoint that returns every club at once must carry counts,
    // never people. If a member *count* ever becomes a member *list*, this is
    // the assertion that says so.
    const dto = code("modules/assos-clubs/overview/dto/ac-overview.dto.ts");
    for (const leak of [
      "firstName",
      "lastName",
      "schoolEmail",
      "bdeEmail",
      "studentId",
      "promotion",
    ]) {
      expect(dto).not.toContain(leak);
    }
  });
});

/**
 * The A&C-facing controllers must stay A&C-facing and grant-free. Each one is
 * the counterpart of something in modules/assos-clubs: the BDE side lives there,
 * the club's own side lives here. Adding a @RequireGrant to any of them would
 * put all of its routes into the inventory below for no security gain, since
 * AC_ACCOUNT bypasses GrantGuard anyway.
 */
describe("the A&C's own surfaces stay grant-free", () => {
  const AC_FACING = [
    "modules/rosters/controllers/rosters.controller.ts",
    "modules/organizations/controllers/org-categories.controller.ts",
    "modules/application/content/controllers/fiche.controller.ts",
    "modules/carte/controllers/my-place.controller.ts",
    "modules/organizations/controllers/my-org.controller.ts",
    "modules/organizations/controllers/ac-categories.controller.ts",
    "modules/organizations/controllers/my-org-mandates.controller.ts",
    "modules/documents/controllers/my-org-documents.controller.ts",
    "modules/documents/controllers/my-org-assemblies.controller.ts",
    "modules/documents/controllers/my-org-charter.controller.ts",
    "modules/ac-structure/controllers/my-org-structure.controller.ts",
    "modules/ac-structure/controllers/my-org-roster-structure.controller.ts",
    "modules/ac-structure/controllers/my-org-alumni.controller.ts",
    "modules/ac-timeline/controllers/my-org-timeline.controller.ts",
    // The association ledger. Especially worth pinning: it delegates to the
    // very services the BDE side gates behind `treasury`, so a @RequireGrant
    // added here "for symmetry" would be a no-op for AC_ACCOUNT (which
    // bypasses GrantGuard) while reading as though the money were protected
    // by it. What actually protects it is `resolveOwnBooks`.
    "modules/treasury/my-org/controllers/my-org-ledger.controller.ts",
    "modules/treasury/my-org/controllers/my-org-treasury.controller.ts",
    "modules/ac-access/controllers/my-org-access.controller.ts",
    // An association deciding the NDFs it pays. Pinned for the same reason as
    // the ledger: a @RequireGrant here would look like protection and be a
    // no-op, since AC_ACCOUNT bypasses GrantGuard. `assertMayDecide` is what
    // actually keeps this controller off a BDE-paid NDF.
    "modules/treasury/expense-reports/controllers/my-org-expense-reports.controller.ts",
  ];

  it.each(AC_FACING)("keeps %s an A&C surface with no @RequireGrant", (rel) => {
    const src = readFileSync(join(SRC, rel), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\/\/.*$/gm, "");
    expect(src).toContain("AuthGroup.AC_ACCOUNT");
    expect(src).not.toContain("@RequireGrant");
  });
});

/**
 * Both module keys survive. `organizations` gates GET /api/organizations, which
 * the treasury relevé, the comms audience picker and the event owner picker all
 * read as reference data. Once the Assos & Clubs section owns the org pages it
 * opens no page of its own, so it looks dead. It is not.
 */
describe("the grant list keeps both org-related keys", () => {
  it("still declares assos-clubs and organizations", () => {
    const src = readFileSync(join(SRC, "modules/permissions/dto/permission.dto.ts"), "utf8");
    expect(src).toContain('"assos-clubs"');
    expect(src).toContain('"organizations"');
  });
});

/**
 * The inventory. Because AC_ACCOUNT bypasses the GrantGuard, `@AllowGroups` is the
 * ONLY thing deciding which grant-gated routes an A&C can reach — and GroupsGuard
 * fails open, so a controller with no `@AllowGroups` at all is reachable too (that
 * is how the NDF validation trio nearly opened). This walks every controller,
 * resolves each route's effective groups the way the reflector does (route-level
 * overrides class-level, it does not merge), and pins the resulting set.
 *
 * If this fails, a route just became reachable by every A&C account without a
 * grant. Either pin it with a route-level `@AllowGroups(AuthGroup.BDI,
 * AuthGroup.BDE_STAFF)`, or add it below on purpose.
 */
describe("routes an A&C reaches despite a @RequireGrant", () => {
  /** Every route on these two is an organizer action scoped to the caller's own org. */
  const EXPECTED: Record<string, number> = {
    "modules/events/controllers/events.controller.ts": 6,
    "modules/application/feed/controllers/feed.controller.ts": 8,
  };

  function controllerFiles(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) return controllerFiles(full);
      return entry.name.endsWith(".controller.ts") ? [full] : [];
    });
  }

  function reachableRoutes(src: string): string[] {
    const classAt = /^export (?:abstract )?class /m.exec(src);
    if (!classAt) return [];
    const header = src.slice(0, classAt.index);
    const body = src.slice(classAt.index);

    // The last @AllowGroups before `export class` is the class-level one.
    const classGroups = [...header.matchAll(/@AllowGroups\(([^)]*)\)/g)].at(-1)?.[1] ?? null;

    // Split on the HTTP verb decorators: each slice holds one route's decorators.
    const verbs = [...body.matchAll(/^\s*@(Get|Post|Patch|Put|Delete)\(\s*(?:"([^"]*)")?/gm)];
    const bounds = [...verbs.map((m) => m.index), body.length];

    const found: string[] = [];
    verbs.forEach((verb, i) => {
      const chunk = body.slice(bounds[i], bounds[i + 1]);
      if (!/@RequireGrant\(/.test(chunk)) return;
      // Route-level @AllowGroups fully overrides the class one; null means the
      // controller declares none, and GroupsGuard then admits every group.
      const groups = /@AllowGroups\(([^)]*)\)/.exec(chunk)?.[1] ?? classGroups;
      if (groups !== null && !groups.includes("AC_ACCOUNT")) return;
      found.push(`${verb[1]} ${verb[2] ?? ""}`);
    });
    return found;
  }

  it("matches the checked-in inventory exactly", () => {
    const actual: Record<string, number> = {};
    for (const file of controllerFiles(SRC)) {
      const hits = reachableRoutes(readFileSync(file, "utf8"));
      if (hits.length > 0) actual[file.slice(SRC.length + 1)] = hits.length;
    }
    expect(actual).toEqual(EXPECTED);
  });

  it("keeps the NDF validation routes and the submission switch out of it", () => {
    // Their controller has no class-level @AllowGroups on purpose (anyone may file
    // an NDF), and `assertCanSee` admits the charged org's own service account, so
    // the route-level pin is the only thing stopping a club approving its own.
    //
    // `@Patch(":id")` rewrites the amount and the IBAN of an NDF awaiting payment,
    // so unpinned it would let a club edit the ones charged to itself into
    // whatever it wanted paid, to whichever account.
    //
    // `@Put("settings")` is here for the same reason with a wider blast radius: it
    // is the platform-wide submission kill-switch, so without the pin any A&C
    // service account could close, or re-open, NDF submission for everyone.
    const src = readFileSync(
      join(SRC, "modules/treasury/expense-reports/controllers/expense-reports.controller.ts"),
      "utf8",
    );
    for (const route of [
      '@Post(":id/reject")',
      '@Post(":id/reimbursed")',
      '@Patch(":id")',
      '@Put("settings")',
      // Archiving hides an NDF from the BDE's queue: a club must not do that to
      // the ones charged to itself.
      '@Post(":id/archive")',
      '@Post(":id/unarchive")',
      // Files an NDF under another person's login and skips the kill-switch.
      '@Post("on-behalf")',
    ]) {
      const idx = src.indexOf(route);
      expect(idx).toBeGreaterThan(-1);
      expect(src.slice(idx, idx + 200)).toContain(
        "@AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF)",
      );
    }
  });
});
