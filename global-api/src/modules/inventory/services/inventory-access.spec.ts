import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { AuthGroup, GrantLevel, type AuthenticatedUser } from "@common/auth/types";
import { InventoryAccessService, loginsMayWrite } from "./inventory-access.service";

function login(group: AuthGroup, extra: Partial<AuthenticatedUser> = {}): AuthenticatedUser {
  return {
    sub: "u1",
    email: "x@insa-hdf.fr",
    name: "X",
    groups: [],
    group,
    orgId: null,
    isRoleAccount: false,
    fullAccess: false,
    grants: [],
    impersonator: null,
    ...extra,
  };
}

const untouchable = new Proxy(
  {},
  {
    get: () => () => {
      throw new Error("must not be called");
    },
  },
) as never;

function service(person: {
  studentId: string | null;
  member: boolean;
  logins: { userId: string; groups: string[]; fullAccess: boolean }[];
  grants: Record<string, { module: string; level: GrantLevel }[]>;
  poleIds?: string[];
}) {
  return new InventoryAccessService(
    {
      findIdByAuthUser: () => Promise.resolve(person.studentId),
      isBdeMember: () => Promise.resolve(person.member),
      bdeLoginsOf: () => Promise.resolve(person.logins),
    } as never,
    { loadGrantsForUser: (id: string) => Promise.resolve(person.grants[id] ?? []) } as never,
    { currentPoleIdsOf: () => Promise.resolve(person.poleIds ?? []) } as never,
  );
}

describe("loginsMayWrite", () => {
  const base = { groups: ["bde"], fullAccess: false };
  it("admits the inventory WRITE grant", () => {
    expect(
      loginsMayWrite([{ ...base, grants: [{ module: "inventory", level: GrantLevel.WRITE }] }]),
    ).toBe(true);
  });
  it("refuses a READ grant and other modules' WRITE", () => {
    expect(
      loginsMayWrite([
        {
          ...base,
          grants: [
            { module: "inventory", level: GrantLevel.READ },
            { module: "events", level: GrantLevel.WRITE },
          ],
        },
      ]),
    ).toBe(false);
  });
  it("admits the bureau tier and BDI, which bypass grants", () => {
    expect(loginsMayWrite([{ groups: ["bde"], fullAccess: true, grants: [] }])).toBe(true);
    expect(loginsMayWrite([{ groups: ["bdi"], fullAccess: false, grants: [] }])).toBe(true);
  });
  it("ignores the full-access flag outside the bde group", () => {
    expect(loginsMayWrite([{ groups: ["students"], fullAccess: true, grants: [] }])).toBe(false);
  });
});

describe("InventoryAccessService.accessOf", () => {
  it("refuses an A&C account without touching anything", async () => {
    const s = new InventoryAccessService(untouchable, untouchable, untouchable);
    await expect(s.accessOf(login(AuthGroup.AC_ACCOUNT))).resolves.toEqual({
      read: false,
      write: false,
      poleId: null,
    });
  });

  it("gives a member's phone the write grant held by their BDE login", async () => {
    const s = service({
      studentId: "s1",
      member: true,
      logins: [{ userId: "bde-login", groups: ["bde"], fullAccess: false }],
      grants: { "bde-login": [{ module: "inventory", level: GrantLevel.WRITE }] },
      poleIds: ["pole-bds"],
    });
    await expect(s.accessOf(login(AuthGroup.STUDENTS))).resolves.toEqual({
      read: true,
      write: true,
      poleId: "pole-bds",
    });
  });

  it("lets a member without the grant read only", async () => {
    const s = service({
      studentId: "s1",
      member: true,
      logins: [{ userId: "bde-login", groups: ["bde"], fullAccess: false }],
      grants: {},
    });
    await expect(s.accessOf(login(AuthGroup.STUDENTS))).resolves.toMatchObject({
      read: true,
      write: false,
    });
  });

  it("refuses a student who is not a BDE member", async () => {
    const s = service({ studentId: "s1", member: false, logins: [], grants: {} });
    await expect(s.accessOf(login(AuthGroup.STUDENTS))).resolves.toMatchObject({
      read: false,
      write: false,
    });
  });

  it("reads a dashboard login's own grant without needing a person", async () => {
    const s = service({ studentId: null, member: false, logins: [], grants: {} });
    const staff = login(AuthGroup.BDE_STAFF, {
      grants: [{ module: "inventory", level: GrantLevel.WRITE }],
    });
    await expect(s.accessOf(staff)).resolves.toEqual({ read: true, write: true, poleId: null });
  });
});

describe("inventory controllers", () => {
  const dir = join(__dirname, "../controllers");
  const files = readdirSync(dir).filter((f) => f.endsWith(".controller.ts"));
  const bde = files.filter((f) => !f.startsWith("my-org-"));

  it.each(bde)("%s is gated by the person-based guard, never GrantGuard", (file) => {
    const src = readFileSync(join(dir, file), "utf8");
    expect(src).toContain("@UseGuards(InventoryAccessGuard)");
    // @RequireGrant reads the login's own grants and would refuse every phone.
    expect(src).not.toContain("@RequireGrant(");
    expect(src).not.toContain("AC_ACCOUNT");
  });

  // GENERAL-186: the A&C inventory is a separate audience, never a widened BDE one.
  it("my-org-inventory.controller.ts admits A&C only, held to its level and its org", () => {
    const src = readFileSync(join(dir, "my-org-inventory.controller.ts"), "utf8");
    expect(src).toContain("@AllowGroups(AuthGroup.AC_ACCOUNT)");
    expect(src).toContain('@AcModule("inventory")');
    expect(src).not.toContain("@RequireGrant(");
    expect(src).not.toContain("InventoryAccessGuard");
    // Every call is scoped to the session's org, never the BDE's. The one
    // exception is the BDE items shown to every A&C (GENERAL-187), a fixed
    // read-only list, whose route still refuses a session with no org.
    expect(src).not.toContain("BDE_SCOPE");
    const calls = (src.match(/this\.inventory\.\w+\(/g) ?? []).filter(
      (c) => c !== "this.inventory.listSharedWithAc(",
    );
    expect(calls.length).toBeGreaterThan(0);
    expect(src.match(/orgOf\(user\)\)/g)?.length).toBe(calls.length);
    expect(src).toMatch(/orgOf\(user\);[^\n]*\n\s*return this\.inventory\.listSharedWithAc\(\)/);
  });
});
