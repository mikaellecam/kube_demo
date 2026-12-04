import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { REQUIRE_GRANT_KEY, type GrantRequirement } from "../decorators/grant.decorator";
import { ALLOW_GROUPS_KEY } from "../decorators/groups.decorator";
import { BDI_ONLY_KEY } from "../decorators/bdi-only.decorator";
import { GrantGuard } from "./grant.guard";
import { GroupsGuard } from "./groups.guard";
import {
  AuthGroup,
  GrantLevel,
  hasFullAccess,
  isPlatformAdmin,
  userHasGrant,
  type AuthenticatedUser,
} from "../types";
import type { ExecutionContext } from "@nestjs/common";

/**
 * "Accès complet (bureau)" — the app-side BDI-equivalent tier for the BDE
 * président / VP / secrétaire, so they do not have to join the Authentik `bdi`
 * group (which is is_superuser there and would hand them the identity provider).
 *
 * The tier reaches everything the BDI reaches EXCEPT a platform-admin core that
 * stays reserved to real `bdi` membership: permission grants, impersonation,
 * account disable/enable plus session revocation, and the GDPR deletion queue.
 *
 * Two properties hold that boundary and both are pinned below:
 *   1. the reserved controllers carry @BdiOnly(), and NOTHING else does;
 *   2. every other BDI authority check goes through hasFullAccess(), so a raw
 *      `group === AuthGroup.BDI` cannot quietly reappear and re-close a surface.
 */

const SRC = join(__dirname, "../../..");

function read(rel: string): string {
  return readFileSync(join(SRC, rel), "utf8");
}

function controllerFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return controllerFiles(full);
    return entry.name.endsWith(".controller.ts") ? [full] : [];
  });
}

function tsFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return tsFiles(full);
    return entry.name.endsWith(".ts") && !entry.name.endsWith(".spec.ts") ? [full] : [];
  });
}

/** Strip comments so a decorator or comparison named in prose is not a hit. */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

function base(): Omit<AuthenticatedUser, "group" | "fullAccess"> {
  return {
    sub: "u1",
    email: "membre@bde-insa-hdf.com",
    name: "Membre BDE",
    groups: ["bde"],
    orgId: null,
    isRoleAccount: false,
    grants: [],
    impersonator: null,
  };
}

const staff = (fullAccess = false): AuthenticatedUser => ({
  ...base(),
  group: AuthGroup.BDE_STAFF,
  fullAccess,
});

const bureau = (): AuthenticatedUser => staff(true);

const bdi = (): AuthenticatedUser => ({
  ...base(),
  groups: ["bdi"],
  group: AuthGroup.BDI,
  fullAccess: false,
});

const acAccount = (fullAccess = false): AuthenticatedUser => ({
  ...base(),
  groups: ["a&c-account"],
  group: AuthGroup.AC_ACCOUNT,
  orgId: "2e69758f-6ae8-4eaf-9a89-c6959248510e",
  isRoleAccount: true,
  fullAccess,
});

const student = (fullAccess = false): AuthenticatedUser => ({
  ...base(),
  groups: ["students"],
  group: AuthGroup.STUDENTS,
  fullAccess,
});

function ctx(user: AuthenticatedUser | undefined): ExecutionContext {
  return {
    getHandler: () => "handler",
    getClass: () => "class",
    switchToHttp: () => ({ getRequest: () => ({ user }) }),
  } as unknown as ExecutionContext;
}

function reflectorFor(meta: Record<string, unknown>) {
  return { getAllAndOverride: (key: string) => meta[key] } as never;
}

describe("hasFullAccess", () => {
  it("is true for the bdi group regardless of the flag", () => {
    expect(hasFullAccess(bdi())).toBe(true);
  });

  it("is true for a BDE staff login carrying the flag", () => {
    expect(hasFullAccess(bureau())).toBe(true);
  });

  it("is false for a BDE staff login without it", () => {
    expect(hasFullAccess(staff())).toBe(false);
  });

  /**
   * The escalation this closes. Without the BDE_STAFF condition, a `full_access`
   * row hand-written onto a club's shared service account would take the BDI
   * branch of resolveTargetOrg / resolveAuthoringOrg / resolveOrg and let that
   * one club read and write EVERY other club's roster, fiche, pin and themes
   * via ?orgId=. AccountFlagsService also refuses to write it; this is the half
   * that survives someone reaching for SQL.
   */
  it("is false for an A&C service account even when the flag is set", () => {
    expect(hasFullAccess(acAccount(true))).toBe(false);
  });

  it("is false for a student even when the flag is set", () => {
    expect(hasFullAccess(student(true))).toBe(false);
  });

  it("is false for no user", () => {
    expect(hasFullAccess(null)).toBe(false);
    expect(hasFullAccess(undefined)).toBe(false);
  });
});

describe("isPlatformAdmin — the reserved core", () => {
  it("is true only for real bdi membership", () => {
    expect(isPlatformAdmin(bdi())).toBe(true);
  });

  it("is false for the bureau tier, which is the whole point", () => {
    expect(isPlatformAdmin(bureau())).toBe(false);
  });

  it("is false for no user", () => {
    expect(isPlatformAdmin(null)).toBe(false);
  });
});

describe("GroupsGuard — @BdiOnly reserves a surface from the tier", () => {
  it("refuses the bureau tier on a @BdiOnly route", () => {
    const guard = new GroupsGuard(reflectorFor({ [BDI_ONLY_KEY]: true }));
    expect(guard.canActivate(ctx(bureau()))).toBe(false);
  });

  it("refuses the tier even when the class also declares @AllowGroups(BDI)", () => {
    const guard = new GroupsGuard(
      reflectorFor({ [BDI_ONLY_KEY]: true, [ALLOW_GROUPS_KEY]: [AuthGroup.BDI] }),
    );
    expect(guard.canActivate(ctx(bureau()))).toBe(false);
  });

  it("still admits a real BDI", () => {
    const guard = new GroupsGuard(reflectorFor({ [BDI_ONLY_KEY]: true }));
    expect(guard.canActivate(ctx(bdi()))).toBe(true);
  });

  /**
   * The ordering trap. GroupsGuard fails OPEN for a controller declaring no
   * @AllowGroups, so if the @BdiOnly branch sat after that early return, a
   * reserved controller that ever lost its @AllowGroups would fall straight
   * through the fail-open path and admit everyone.
   */
  it("is checked before the no-metadata fail-open", () => {
    const guard = new GroupsGuard(
      reflectorFor({ [BDI_ONLY_KEY]: true, [ALLOW_GROUPS_KEY]: undefined }),
    );
    expect(guard.canActivate(ctx(bureau()))).toBe(false);
    expect(guard.canActivate(ctx(staff()))).toBe(false);
    expect(guard.canActivate(ctx(undefined))).toBe(false);
  });
});

describe("GroupsGuard — @AllowGroups(BDI) now admits the tier", () => {
  it("admits the bureau tier", () => {
    const guard = new GroupsGuard(reflectorFor({ [ALLOW_GROUPS_KEY]: [AuthGroup.BDI] }));
    expect(guard.canActivate(ctx(bureau()))).toBe(true);
  });

  it("still refuses a BDE staff login without the flag", () => {
    const guard = new GroupsGuard(reflectorFor({ [ALLOW_GROUPS_KEY]: [AuthGroup.BDI] }));
    expect(guard.canActivate(ctx(staff()))).toBe(false);
  });

  it("still refuses an A&C carrying the flag on a BDI+staff controller", () => {
    const guard = new GroupsGuard(
      reflectorFor({ [ALLOW_GROUPS_KEY]: [AuthGroup.BDI, AuthGroup.BDE_STAFF] }),
    );
    expect(guard.canActivate(ctx(acAccount(true)))).toBe(false);
  });
});

describe("GrantGuard and userHasGrant", () => {
  const requirement: GrantRequirement = { module: "treasury", level: GrantLevel.WRITE };

  it("admits the tier holding no grant rows at all", () => {
    const guard = new GrantGuard(reflectorFor({ [REQUIRE_GRANT_KEY]: requirement }));
    expect(guard.canActivate(ctx(bureau()))).toBe(true);
  });

  it("still refuses a BDE staff login holding no grant rows", () => {
    const guard = new GrantGuard(reflectorFor({ [REQUIRE_GRANT_KEY]: requirement }));
    expect(guard.canActivate(ctx(staff()))).toBe(false);
  });

  /**
   * Deliberate, and the asymmetry with the A&C bypass matters: the tier's
   * bypass is NOT guard-level only, it lives in userHasGrant too, so it reaches
   * the two service-level calls (member-card scanning, event door scanning).
   * The tier is a named BDE officer; an A&C is a credential shared across a club
   * bureau, which is why that one must stay guard-level.
   */
  it("gives the tier the service-level member-card checks", () => {
    expect(userHasGrant(bureau(), "member-card", GrantLevel.WRITE)).toBe(true);
  });

  it("keeps an A&C out of them, flag or no flag", () => {
    expect(userHasGrant(acAccount(), "member-card")).toBe(false);
    expect(userHasGrant(acAccount(true), "member-card")).toBe(false);
    expect(userHasGrant(acAccount(true), "treasury")).toBe(false);
  });
});

/**
 * If this fails, a controller was either reserved or un-reserved without anyone
 * deciding to. @AllowGroups(AuthGroup.BDI) no longer means "owner only", so the
 * only thing separating "the bureau may run this" from "only the BDI may hand
 * the platform away" is this decorator.
 */
describe("the @BdiOnly inventory", () => {
  const RESERVED = [
    "common/auth/admin-users.controller.ts",
    "modules/account/account-deletions-admin.controller.ts",
    "modules/permissions/controllers/permissions.controller.ts",
    // Not a platform-admin surface like the other three, and reserved anyway:
    // one commit writes hundreds of rows into `students`, the canonical person
    // table, and posts hundreds of payments into the compta détaillée and the
    // caisse. Creating ONE student is already BDI-only on POST /students, so
    // doing it three hundred times in a click cannot be looser.
    "modules/cotisants/controllers/cotisation-import.controller.ts",
  ];

  it.each(RESERVED)("reserves %s", (rel) => {
    expect(stripComments(read(rel))).toMatch(/^@BdiOnly\(\)$/m);
  });

  it("reserves nothing else", () => {
    const hits = controllerFiles(SRC)
      .filter((f) => /^@BdiOnly\(/m.test(stripComments(readFileSync(f, "utf8"))))
      .map((f) => f.slice(SRC.length + 1))
      .sort();
    expect(hits).toEqual([...RESERVED].sort());
  });

  it("keeps @AllowGroups adjacent to @Controller on every reserved controller", () => {
    // admin-users.spec.ts pins this shape too; @BdiOnly goes AFTER @AllowGroups
    // so both assertions can hold.
    for (const rel of RESERVED) {
      expect(read(rel)).toMatch(/@AllowGroups\(AuthGroup\.BDI\)\n@BdiOnly\(\)/);
    }
  });
});

/**
 * `user.group === AuthGroup.BDI` reads as "has BDI authority" and no longer is:
 * it excludes the bureau tier. Every authority check must go through
 * hasFullAccess(); the three files below are the legitimate exceptions, each
 * asking about real Authentik membership rather than authority.
 */
describe("no raw BDI comparison outside the three files allowed to keep one", () => {
  const ALLOWED = [
    // the predicates themselves
    "common/auth/types.ts",
    // the impersonation branch and the loadGrants skip: both must be TRUE bdi
    "common/auth/guards/session.guard.ts",
    // requireBdiSession, on the raw cookie identity
    "common/auth/impersonation.controller.ts",
    // deciding who may HOLD the flag. An identity question, not an authority
    // one: a bdi login is refused because granting it there is a no-op today
    // and an escalation at passation.
    "common/auth/account-flags.service.ts",
  ];

  it("matches the checked-in inventory exactly", () => {
    const hits = tsFiles(SRC)
      .filter((f) => /[!=]==\s*AuthGroup\.BDI/.test(stripComments(readFileSync(f, "utf8"))))
      .map((f) => f.slice(SRC.length + 1))
      .sort();
    expect(hits).toEqual([...ALLOWED].sort());
  });
});

/**
 * Impersonation is reserved WITHOUT the decorator, on purpose. It resolves the
 * real cookie identity itself, and a class-level @BdiOnly() would run in
 * GroupsGuard ahead of the handler and permanently strand an impersonating BDI:
 * under an active impersonation `request.user` is the TARGET, so stop() would be
 * refused and they could never come back.
 */
describe("impersonation stays on the real cookie identity", () => {
  const src = read("common/auth/impersonation.controller.ts");

  it("gates the three entry points on requireBdiSession", () => {
    for (const handler of ["async listUsers(", "async start(", "async startOrg("]) {
      const at = src.indexOf(handler);
      expect(at).toBeGreaterThan(-1);
      expect(src.slice(at, at + 400)).toContain("requireBdiSession");
    }
  });

  it("resolves the group from the cookie, never from request.user or the flag", () => {
    const fn = src.slice(src.indexOf("private async requireBdiSession"));
    expect(fn).toContain("resolveAuthGroup(groups) !== AuthGroup.BDI");
    expect(fn).not.toContain("fullAccess");
    expect(fn).not.toContain("hasFullAccess");
    expect(fn).not.toContain("request.user");
  });

  it("does not gate stop(), or an impersonating BDI could never come back", () => {
    const start = src.indexOf('@Post("stop")');
    expect(start).toBeGreaterThan(-1);
    const stop = src.slice(start, src.indexOf("private async beginImpersonation"));
    expect(stop).not.toContain("requireBdiSession");
  });

  it("carries no @BdiOnly", () => {
    expect(stripComments(src)).not.toMatch(/@BdiOnly\(/);
  });
});

describe("the flag is read live, and cannot be set from outside the API", () => {
  /**
   * Revocation must take effect on the next request. `user.groups` is served
   * from the better-auth cookie cache and is up to 5 minutes stale, so reading
   * the flag off the session payload would keep a revoked tier alive that long.
   */
  it("is read from the user row inside loadAccountFlags", () => {
    const guard = read("common/auth/guards/session.guard.ts");
    const fn = guard.slice(guard.indexOf("private async loadAccountFlags"));
    expect(fn).toContain("fullAccess: userTable.fullAccess");
    expect(guard).not.toMatch(/rawUser\.fullAccess/);
  });

  /**
   * An OIDC claim that could set it would make Authentik the grantor again,
   * which is the entire thing this design exists to avoid.
   */
  it("is not a better-auth additionalField", () => {
    const ba = read("common/auth/better-auth.ts");
    const block = ba.slice(ba.indexOf("additionalFields"), ba.indexOf("session:"));
    expect(block).not.toContain("fullAccess");
    expect(block).not.toContain("full_access");
  });

  it("is refused on anything but a BDE staff login", () => {
    const svc = read("common/auth/account-flags.service.ts");
    expect(svc).toContain("group !== AuthGroup.BDE_STAFF");
    expect(svc).toContain("group === AuthGroup.BDI");
    expect(svc).toContain("group === AuthGroup.AC_ACCOUNT");
  });
});

describe("the annual reset clears the tier too", () => {
  const controller = read("modules/permissions/controllers/permissions.controller.ts");
  const reset = controller.slice(controller.indexOf("async reset("));

  it("clears the switches as part of the reset", () => {
    expect(reset).toContain("clearAllFullAccess");
  });

  /**
   * Flags before grants: if the process dies between them, the state left behind
   * must be "the powerful thing is gone, the weak thing survives".
   */
  it("clears them before wiping the grants", () => {
    expect(reset.indexOf("clearAllFullAccess")).toBeLessThan(reset.indexOf("resetAll"));
  });
});

describe("migration 0076", () => {
  const journal = JSON.parse(readFileSync(join(SRC, "../drizzle/meta/_journal.json"), "utf8")) as {
    entries: { tag: string }[];
  };
  const sql = readFileSync(join(SRC, "../drizzle/0076_user_full_access.sql"), "utf8");

  it("is registered in the journal, or db:migrate silently skips it", () => {
    expect(journal.entries.map((e) => e.tag)).toContain("0076_user_full_access");
  });

  it("adds the column idempotently, so a re-run cannot fail a deploy", () => {
    expect(sql).toContain("ADD COLUMN IF NOT EXISTS");
  });

  it("defaults to false, so the migration itself elevates nobody", () => {
    expect(sql).toMatch(/"full_access"\s+boolean\s+NOT NULL\s+DEFAULT\s+false/i);
  });
});
