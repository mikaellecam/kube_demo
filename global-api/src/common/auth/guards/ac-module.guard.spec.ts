import { describe, expect, it, vi } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ForbiddenException } from "@nestjs/common";
import type { ExecutionContext } from "@nestjs/common";
import type { ModuleRef, Reflector } from "@nestjs/core";
import { AuthGroup, GrantLevel, type AcLevels, type AuthenticatedUser } from "../types";
import { AcModuleGuard } from "./ac-module.guard";

const SRC = join(__dirname, "../../..");

const READER: AcLevels = {
  application: GrantLevel.READ,
  events: null,
  treasury: null,
  organisation: GrantLevel.WRITE,
  inventory: null,
};

function person(over: Partial<AuthenticatedUser> = {}): AuthenticatedUser {
  return {
    sub: "user-1",
    email: "lea@gmail.com",
    name: "Léa",
    groups: ["students"],
    group: AuthGroup.AC_ACCOUNT,
    orgId: "org-1",
    isRoleAccount: false,
    fullAccess: false,
    grants: [],
    impersonator: null,
    acLevels: READER,
    ...over,
  };
}

/** `allows` stands in for AcAccessService: stored levels, plus an officer switch. */
function run(
  method: string,
  module: string | undefined,
  user?: AuthenticatedUser,
  officer = false,
) {
  const allows = vi.fn((u: AuthenticatedUser, m: keyof AcLevels, level: GrantLevel) =>
    Promise.resolve(
      officer ||
        u.acLevels?.[m] === GrantLevel.WRITE ||
        (u.acLevels?.[m] === GrantLevel.READ && level === GrantLevel.READ),
    ),
  );
  const reflector = { getAllAndOverride: () => module } as unknown as Reflector;
  const moduleRef = { get: () => ({ allows }) } as unknown as ModuleRef;
  const context = {
    switchToHttp: () => ({ getRequest: () => ({ method, user }) }),
    getHandler: () => ({}),
    getClass: () => ({}),
  } as unknown as ExecutionContext;
  return { result: new AcModuleGuard(reflector, moduleRef).canActivate(context), allows };
}

describe("AcModuleGuard", () => {
  it("never narrows a session that is not a person acting for an org", async () => {
    // The legacy shared login, impersonation and the BDE carry no levels.
    const { result, allows } = run("POST", "treasury", person({ acLevels: undefined }));
    await expect(result).resolves.toBe(true);
    expect(allows).not.toHaveBeenCalled();
  });

  it("lets a route of no module through", async () => {
    await expect(run("POST", undefined, person()).result).resolves.toBe(true);
  });

  it("asks read of a GET and write of anything else", async () => {
    await expect(run("GET", "application", person()).result).resolves.toBe(true);
    await expect(run("PATCH", "application", person()).result).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(run("DELETE", "organisation", person()).result).resolves.toBe(true);
  });

  it("refuses a module held at none, and names it", async () => {
    await expect(run("GET", "treasury", person()).result).rejects.toMatchObject({
      response: {
        code: "AC_MODULE_FORBIDDEN",
        message: expect.stringContaining("pas accès au module Trésorerie"),
      },
    });
  });

  it("tells a reader they may look but not change, and nobody else that", async () => {
    await expect(run("POST", "application", person()).result).rejects.toMatchObject({
      response: { message: expect.stringContaining("consulter le module Application") },
    });
    await expect(run("POST", "events", person()).result).rejects.toMatchObject({
      response: { message: expect.stringContaining("pas accès au module Événements") },
    });
  });

  it("admits an officer whatever is stored", async () => {
    await expect(run("POST", "treasury", person(), true).result).resolves.toBe(true);
  });

  it("is registered after GroupsGuard and GrantGuard, before the charter block", () => {
    const src = readFileSync(join(SRC, "common/auth/auth.module.ts"), "utf8");
    const guards = [...src.matchAll(/useClass: (\w+Guard)/g)].map((m) => m[1]);
    const at = guards.indexOf("AcModuleGuard");
    expect(at).toBeGreaterThan(guards.indexOf("SessionGuard"));
    expect(at).toBeGreaterThan(guards.indexOf("GrantGuard"));
    expect(at).toBeLessThan(guards.indexOf("CharterWriteBlockGuard"));
  });
});

describe("A&C module coverage", () => {
  function controllerFiles(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) return controllerFiles(full);
      return entry.name.endsWith(".controller.ts") ? [full] : [];
    });
  }

  /**
   * Every route that declares AC_ACCOUNT, with the module it resolves to as the
   * reflector would (route-level metadata fully overrides the class). Same scan
   * as charter-write-block-coverage.spec.ts.
   */
  function acRoutes(): Map<string, string | null> {
    const out = new Map<string, string | null>();
    for (const file of controllerFiles(SRC)) {
      const src = readFileSync(file, "utf8");
      const classAt = /^export (?:abstract )?class /m.exec(src);
      if (!classAt) continue;
      const header = src.slice(0, classAt.index);
      const body = src.slice(classAt.index);
      const classGroups = [...header.matchAll(/@AllowGroups\(([^)]*)\)/g)].at(-1)?.[1] ?? null;
      const classModule = [...header.matchAll(/@AcModule\("(\w+)"\)/g)].at(-1)?.[1] ?? null;
      const verbs = [...body.matchAll(/^\s*@(Get|Post|Patch|Put|Delete)\(\s*(?:"([^"]*)")?/gm)];
      const bounds = [...verbs.map((m) => m.index), body.length];
      verbs.forEach((verb, i) => {
        const chunk = body.slice(bounds[i], bounds[i + 1]);
        const groups = /@AllowGroups\(([^)]*)\)/.exec(chunk)?.[1] ?? classGroups;
        if (groups === null || !groups.includes("AC_ACCOUNT")) return;
        const module = /@AcModule\("(\w+)"\)/.exec(chunk)?.[1] ?? classModule;
        const route = `${verb[1].toUpperCase()} ${verb[2] ?? ""}`.trim();
        out.set(`${file.slice(SRC.length + 1)} :: ${route}`, module);
      });
    }
    return out;
  }

  it("finds the surface at all, guarding against a silently broken scan", () => {
    const routes = acRoutes();
    expect(routes.size).toBeGreaterThan(100);
    expect(routes.get("modules/documents/controllers/my-org-charter.controller.ts :: POST")).toBe(
      "organisation",
    );
  });

  /**
   * The routes any person with access to the org reaches whatever the officers
   * gave them. Reference data the module pages read, the person's own inbox,
   * the student typeahead, and the charter status behind the banner on every
   * page. GENERAL-108: a new route lands here only on purpose.
   */
  it("pins the routes open to every member", () => {
    const open = [...acRoutes()]
      .filter(([, module]) => module === null)
      .map(([route]) => route)
      .sort();
    expect(open).toEqual(
      [
        "modules/documents/controllers/my-org-charter.controller.ts :: GET status",
        "modules/ecole/filieres/controllers/filieres.controller.ts :: GET",
        "modules/ecole/filieres/controllers/filieres.controller.ts :: GET :id",
        "modules/notifications/controllers/notifications.controller.ts :: GET",
        "modules/notifications/controllers/notifications.controller.ts :: POST :id/read",
        "modules/organizations/controllers/ac-categories.controller.ts :: GET",
        "modules/organizations/controllers/ac-categories.controller.ts :: GET :id",
        "modules/organizations/controllers/bde-info.controller.ts :: GET",
        "modules/organizations/controllers/spending-entities.controller.ts :: GET",
        "modules/organizations/controllers/spending-entities.controller.ts :: GET :id",
        "modules/students/controllers/students.controller.ts :: POST search",
      ].sort(),
    );
  });

  /** One route per module the levels exist for, so moving one is a decision. */
  it("keeps each surface in its module", () => {
    const routes = acRoutes();
    for (const [route, module] of [
      ["modules/application/content/controllers/fiche.controller.ts :: PUT card", "application"],
      ["modules/push/controllers/communications.controller.ts :: POST broadcasts", "application"],
      ["modules/events/controllers/events.controller.ts :: POST", "events"],
      ["modules/member-card/controllers/member-card.controller.ts :: POST scan", "events"],
      [
        "modules/treasury/my-org/controllers/my-org-ledger.controller.ts :: POST transactions",
        "treasury",
      ],
      [
        "modules/treasury/expense-reports/controllers/my-org-expense-reports.controller.ts :: POST :id/reimbursed",
        "treasury",
      ],
      [
        "modules/ac-access/controllers/my-org-access.controller.ts :: PATCH :studentId/levels",
        "organisation",
      ],
      ["modules/rosters/controllers/rosters.controller.ts :: POST", "organisation"],
    ] as const) {
      expect(routes.get(route), route).toBe(module);
    }
  });
});
