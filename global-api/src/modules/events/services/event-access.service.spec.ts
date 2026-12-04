import { describe, expect, it } from "vitest";
import { canDraftAppEvent, EventAccessService, mayAuthorAppEvents } from "./event-access.service";
import { AuthGroup, GrantLevel, type AuthenticatedUser } from "@common/auth/types";
import type { StudentsService } from "@modules/students/services/students.service";
import type { BdePoleMembersService } from "@modules/bde/services/bde-pole-members.service";

const login = (over: Partial<AuthenticatedUser>): AuthenticatedUser => ({
  sub: "user-1",
  email: "x@insa-hdf.fr",
  name: "X",
  isRoleAccount: false,
  fullAccess: false,
  groups: [],
  group: AuthGroup.BDE_STAFF,
  orgId: null,
  grants: [],
  ...over,
});

/** `user-1` is the person `student-1`, who sits in `pole-sport` this mandate. */
const access = new EventAccessService(
  {
    findIdByAuthUser: (sub: string) => Promise.resolve(sub === "user-1" ? "student-1" : null),
  } as unknown as StudentsService,
  {
    currentPoleIdsOf: (id: string) => Promise.resolve(id === "student-1" ? ["pole-sport"] : []),
  } as unknown as BdePoleMembersService,
);

const sportEvent = { ownerOrgId: "org-bde", ownerPoleId: "pole-sport" };
const artsEvent = { ownerOrgId: "org-bde", ownerPoleId: "pole-arts" };
const clubEvent = { ownerOrgId: "org-club", ownerPoleId: null };

describe("EventAccessService: who may edit a shotgun list", () => {
  it("a member of the organising pôle, with no grant at all", async () => {
    expect(await access.canManageRoster(login({}), sportEvent)).toBe(true);
  });

  it("not a member of another pôle, even holding the events grant", async () => {
    const grantHolder = login({ grants: [{ module: "events", level: GrantLevel.WRITE }] });
    expect(await access.canManageRoster(grantHolder, artsEvent)).toBe(false);
    // ...who may still see it, and its history.
    expect(await access.canView(grantHolder, artsEvent)).toBe(true);
  });

  it("not a BDE member on an event no pôle organises", async () => {
    expect(await access.canManageRoster(login({}), clubEvent)).toBe(false);
    expect(await access.canView(login({}), clubEvent)).toBe(false);
  });

  it("the admins, everywhere", async () => {
    expect(await access.canManageRoster(login({ group: AuthGroup.BDI }), artsEvent)).toBe(true);
    const bureau = login({ sub: "user-2", fullAccess: true });
    expect(await access.canManageRoster(bureau, clubEvent)).toBe(true);
  });

  it("an A&C on its own events only", async () => {
    const club = login({ sub: "svc", group: AuthGroup.AC_ACCOUNT, orgId: "org-club" });
    expect(await access.canManageRoster(club, clubEvent)).toBe(true);
    expect(await access.canView(club, sportEvent)).toBe(false);
  });

  it("an unlinked BDE login is in no pôle", async () => {
    expect(await access.canManageRoster(login({ sub: "nobody" }), sportEvent)).toBe(false);
  });
});

describe("app event drafting (GENERAL-161)", () => {
  const draft = { projectId: "project-1", moderationStatus: "DRAFT" as const };

  it("any BDE member drafts an app event that belongs to a project", () => {
    expect(mayAuthorAppEvents(login({}))).toBe(false);
    expect(canDraftAppEvent(login({}), draft)).toBe(true);
    expect(canDraftAppEvent(login({}), { ...draft, moderationStatus: "REJECTED" })).toBe(true);
  });

  it("but not once students may see it, nor while it awaits review", () => {
    expect(canDraftAppEvent(login({}), { ...draft, moderationStatus: "APPROVED" })).toBe(false);
    expect(canDraftAppEvent(login({}), { ...draft, moderationStatus: "PENDING" })).toBe(false);
  });

  it("nor an event outside any project", () => {
    expect(canDraftAppEvent(login({}), { ...draft, projectId: null })).toBe(false);
  });

  it("an A&C never drafts through a project, it authors its own events", () => {
    const club = login({ sub: "svc", group: AuthGroup.AC_ACCOUNT, orgId: "org-club" });
    expect(canDraftAppEvent(club, draft)).toBe(false);
    expect(mayAuthorAppEvents(club)).toBe(true);
  });

  it("the grant and the bureau author without a project", () => {
    expect(
      mayAuthorAppEvents(login({ grants: [{ module: "events", level: GrantLevel.WRITE }] })),
    ).toBe(true);
    expect(
      mayAuthorAppEvents(login({ grants: [{ module: "events", level: GrantLevel.READ }] })),
    ).toBe(false);
    expect(mayAuthorAppEvents(login({ fullAccess: true }))).toBe(true);
    expect(mayAuthorAppEvents(login({ group: AuthGroup.BDI }))).toBe(true);
  });
});
