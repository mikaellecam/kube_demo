import { describe, expect, it, vi } from "vitest";
import { ForbiddenException, type ExecutionContext } from "@nestjs/common";
import type { ModuleRef, Reflector } from "@nestjs/core";
import type { Database } from "@common/database/database.module";
import { PermissionsService } from "@modules/permissions/services/permissions.service";
import { StudentResolverService } from "@modules/students/services/student-resolver.service";
import { AcAccessService } from "@modules/ac-access/services/ac-access.service";
import { ALLOW_STUDENTS_KEY } from "../decorators/allow-students.decorator";
import { session } from "../entities/session.schema";
import type { BetterAuthInstance } from "../better-auth";
import { AuthGroup, GrantLevel, type AuthenticatedUser } from "../types";
import { SessionGuard } from "./session.guard";

/**
 * A person acting for an A&C (modules/ac-access), driven through the real guard.
 *
 * What is pinned: the substitution happens only for a live access row, it drops
 * grants and the bureau tier, impersonation and role accounts never take it, and
 * the student block is read off the FINAL group, so a student who is not acting
 * is still turned away from the dashboard while the mobile routes stay open.
 */

const ORG = "2e69758f-6ae8-4eaf-9a89-c6959248510e";
const LEVELS = {
  application: GrantLevel.WRITE,
  events: null,
  treasury: GrantLevel.READ,
  organisation: null,
};

interface Scenario {
  raw: { id: string; email: string; name: string; groups: string[]; orgId?: string | null };
  /** `user` table rows, in read order: the caller's flags, then any impersonation target. */
  userRows: Record<string, unknown>[];
  sessionRow: { impersonatedUserId: string | null; actingOrgId: string | null };
  canActFor?: boolean;
  allowStudents?: boolean;
  grants?: { module: string; level: GrantLevel }[];
}

const flags = (over: Record<string, unknown> = {}) => ({
  disabledAt: null,
  isRoleAccount: false,
  fullAccess: false,
  groups: ["students"],
  orgId: null,
  ...over,
});

function run(s: Scenario) {
  const userRows = [...s.userRows];
  let table: unknown;
  const chain: Record<string, unknown> = {
    select: () => chain,
    from: (t: unknown) => {
      table = t;
      return chain;
    },
    where: () => chain,
    limit: () => Promise.resolve(table === session ? [s.sessionRow] : [userRows.shift()]),
    update: () => ({ set: () => ({ where: () => Promise.resolve() }) }),
  };

  // `levelsFor` is the access check: levels for a live row, null without one.
  const levelsFor = vi.fn(() => Promise.resolve(s.canActFor ? LEVELS : null));
  const services = new Map<unknown, unknown>([
    [PermissionsService, { loadGrantsForUser: () => Promise.resolve(s.grants ?? []) }],
    [StudentResolverService, { resolveOrCreate: () => Promise.resolve(undefined) }],
    [AcAccessService, { levelsFor }],
  ]);

  const reflector = {
    getAllAndOverride: (key: string) => (key === ALLOW_STUDENTS_KEY ? !!s.allowStudents : false),
  } as unknown as Reflector;
  const auth = {
    api: { getSession: () => Promise.resolve({ user: s.raw, session: { id: "sess-1" } }) },
  } as unknown as BetterAuthInstance;
  const moduleRef = { get: (token: unknown) => services.get(token) } as unknown as ModuleRef;

  const guard = new SessionGuard(reflector, auth, chain as unknown as Database, moduleRef);
  const req: { url: string; headers: object; user?: AuthenticatedUser } = {
    url: "/api/events",
    headers: {},
  };
  const context = {
    getHandler: () => () => undefined,
    getClass: () => class {},
    switchToHttp: () => ({ getRequest: () => req }),
  } as unknown as ExecutionContext;

  return { result: guard.canActivate(context), req, levelsFor };
}

const student = {
  id: "user-student",
  email: "lea@gmail.com",
  name: "Léa Martin",
  groups: ["students"],
};

describe("SessionGuard, a person acting for an A&C", () => {
  it("resolves a student with live access as the org, keeping their own identity", async () => {
    const { result, req, levelsFor } = run({
      raw: student,
      userRows: [flags()],
      sessionRow: { impersonatedUserId: null, actingOrgId: ORG },
      canActFor: true,
    });
    await expect(result).resolves.toBe(true);
    expect(levelsFor).toHaveBeenCalledWith("user-student", ORG);
    expect(req.user).toMatchObject({
      sub: "user-student",
      email: "lea@gmail.com",
      group: AuthGroup.AC_ACCOUNT,
      orgId: ORG,
      isRoleAccount: false,
      grants: [],
      fullAccess: false,
      impersonator: null,
      // Carried for AcModuleGuard, so a request within them costs no query.
      acLevels: LEVELS,
    });
  });

  it("drops a BDE member's own grants and bureau tier while acting", async () => {
    const { result, req } = run({
      raw: { ...student, id: "user-staff", groups: ["bde"] },
      userRows: [flags({ groups: ["bde"], fullAccess: true })],
      sessionRow: { impersonatedUserId: null, actingOrgId: ORG },
      canActFor: true,
      grants: [{ module: "member-card", level: GrantLevel.WRITE }],
    });
    await expect(result).resolves.toBe(true);
    expect(req.user?.group).toBe(AuthGroup.AC_ACCOUNT);
    expect(req.user?.grants).toEqual([]);
    expect(req.user?.fullAccess).toBe(false);
  });

  it("ignores a stale choice, so a student without access is still refused", async () => {
    const { result } = run({
      raw: student,
      userRows: [flags()],
      sessionRow: { impersonatedUserId: null, actingOrgId: ORG },
      canActFor: false,
    });
    await expect(result).rejects.toBeInstanceOf(ForbiddenException);
    await expect(result).rejects.toMatchObject({
      response: { code: "STUDENTS_NOT_ALLOWED" },
    });
  });

  it("leaves a student who is not acting exactly as before on a mobile route", async () => {
    const { result, req, levelsFor } = run({
      raw: student,
      userRows: [flags()],
      sessionRow: { impersonatedUserId: null, actingOrgId: null },
      allowStudents: true,
    });
    await expect(result).resolves.toBe(true);
    expect(req.user?.group).toBe(AuthGroup.STUDENTS);
    expect(req.user?.orgId).toBeNull();
    expect(levelsFor).not.toHaveBeenCalled();
  });

  it("never substitutes onto a role account, whatever its session row says", async () => {
    const { result, req, levelsFor } = run({
      raw: { ...student, id: "svc", groups: ["a&c-account"], orgId: "own-org" },
      userRows: [flags({ groups: ["a&c-account"], orgId: "own-org", isRoleAccount: true })],
      sessionRow: { impersonatedUserId: null, actingOrgId: ORG },
      canActFor: true,
    });
    await expect(result).resolves.toBe(true);
    expect(levelsFor).not.toHaveBeenCalled();
    expect(req.user?.orgId).toBe("own-org");
  });

  it("lets a BDI impersonation win over an acting org", async () => {
    const { result, req, levelsFor } = run({
      raw: { ...student, id: "user-bdi", groups: ["bdi"] },
      userRows: [
        flags({ groups: ["bdi"] }),
        {
          id: "svc-target",
          email: "svc@x",
          name: "Club",
          groups: ["a&c-account"],
          orgId: "target-org",
          disabledAt: null,
          isRoleAccount: true,
          fullAccess: false,
        },
      ],
      sessionRow: { impersonatedUserId: "svc-target", actingOrgId: ORG },
      canActFor: true,
    });
    await expect(result).resolves.toBe(true);
    expect(levelsFor).not.toHaveBeenCalled();
    expect(req.user?.sub).toBe("svc-target");
    expect(req.user?.orgId).toBe("target-org");
    expect(req.user?.impersonator?.sub).toBe("user-bdi");
  });

  // The other way into AC_ACCOUNT. Unlike the acting-org path above there is no
  // substitution to drop them on, so a stray permission_grants row on the A&C
  // login used to survive all the way to userHasGrant and to /api/me, where the
  // dashboard sidebar read it as "this session may moderate" and fired a
  // guaranteed 403 at GET /api/events/moderation.
  it("drops grants an A&C service account should never have held", async () => {
    const { result, req } = run({
      raw: { ...student, id: "user-bdi", groups: ["bdi"] },
      userRows: [
        flags({ groups: ["bdi"] }),
        {
          id: "svc-target",
          email: "svc@x",
          name: "Club",
          groups: ["a&c-account"],
          orgId: "target-org",
          disabledAt: null,
          isRoleAccount: true,
          fullAccess: false,
        },
      ],
      sessionRow: { impersonatedUserId: "svc-target", actingOrgId: null },
      grants: [{ module: "events", level: GrantLevel.READ }],
    });
    await expect(result).resolves.toBe(true);
    expect(req.user?.group).toBe(AuthGroup.AC_ACCOUNT);
    expect(req.user?.grants).toEqual([]);
  });
});
