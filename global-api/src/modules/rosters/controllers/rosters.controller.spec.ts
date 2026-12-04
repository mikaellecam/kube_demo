import "reflect-metadata";
import { describe, expect, it, vi } from "vitest";
import { BadRequestException, ForbiddenException } from "@nestjs/common";
import { AuthGroup, type AuthenticatedUser } from "@common/auth/types";
import { RostersController, resolveTargetOrg } from "./rosters.controller";
import type { RostersService } from "../services/rosters.service";

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";

function makeUser(overrides: Partial<AuthenticatedUser> = {}): AuthenticatedUser {
  return {
    sub: "user-1",
    email: "user@insa-hdf.fr",
    name: "Test User",
    groups: [],
    group: AuthGroup.AC_ACCOUNT,
    orgId: null,
    isRoleAccount: false,
    fullAccess: false,
    grants: [],
    impersonator: null,
    ...overrides,
  };
}

// A BDI impersonating an A&C is resolved AS that A&C: group AC_ACCOUNT, the
// org bound on orgId, plus the real BDI in `impersonator`.
function makeImpersonatingBdi(orgId: string): AuthenticatedUser {
  return makeUser({
    group: AuthGroup.AC_ACCOUNT,
    orgId,
    impersonator: { sub: "bdi-1", email: "bdi@bde-insa-hdf.com", name: "BDI" },
  });
}

describe("resolveTargetOrg", () => {
  it("requires ?orgId for a plain BDI", () => {
    const bdi = makeUser({ group: AuthGroup.BDI });
    expect(() => resolveTargetOrg(bdi, undefined)).toThrow(BadRequestException);
  });

  it("lets BDI target any org via ?orgId", () => {
    const bdi = makeUser({ group: AuthGroup.BDI });
    expect(resolveTargetOrg(bdi, ORG_B)).toBe(ORG_B);
  });

  it("scopes an impersonating BDI (resolved as the A&C) to the impersonated org", () => {
    const impersonating = makeImpersonatingBdi(ORG_A);
    expect(resolveTargetOrg(impersonating, undefined)).toBe(ORG_A);
    // As the A&C, a request for a different org is rejected (not silently re-scoped).
    expect(() => resolveTargetOrg(impersonating, ORG_B)).toThrow(ForbiddenException);
  });

  it("scopes an A&C account to its own org", () => {
    const ac = makeUser({ orgId: ORG_A });
    expect(resolveTargetOrg(ac, undefined)).toBe(ORG_A);
    expect(resolveTargetOrg(ac, ORG_A)).toBe(ORG_A);
  });

  it("rejects an A&C account targeting another org", () => {
    const ac = makeUser({ orgId: ORG_A });
    expect(() => resolveTargetOrg(ac, ORG_B)).toThrow(ForbiddenException);
  });

  it("rejects an A&C account with no bound org", () => {
    const ac = makeUser({ orgId: null });
    expect(() => resolveTargetOrg(ac, undefined)).toThrow(ForbiddenException);
  });

  it("rejects groups other than BDI / A&C", () => {
    const staff = makeUser({ group: AuthGroup.BDE_STAFF });
    expect(() => resolveTargetOrg(staff, ORG_A)).toThrow(ForbiddenException);
    const student = makeUser({ group: AuthGroup.STUDENTS });
    expect(() => resolveTargetOrg(student, ORG_A)).toThrow(ForbiddenException);
  });
});

describe("RostersController org scoping", () => {
  function makeController() {
    const service = {
      list: vi.fn().mockResolvedValue([]),
      create: vi.fn().mockResolvedValue({}),
      update: vi.fn().mockResolvedValue({}),
      archive: vi.fn().mockResolvedValue({}),
      duplicateMandate: vi.fn().mockResolvedValue({ created: 0 }),
    };
    return { controller: new RostersController(service as unknown as RostersService), service };
  }

  it("threads the A&C org into list/create without trusting the client", async () => {
    const { controller, service } = makeController();
    const ac = makeUser({ orgId: ORG_A });
    await controller.list({}, ac);
    expect(service.list).toHaveBeenCalledWith(ORG_A, undefined, undefined);
    await controller.create(undefined, { studentId: "s-1", mandateYear: "2026-2027" }, ac);
    expect(service.create).toHaveBeenCalledWith(
      ORG_A,
      { studentId: "s-1", mandateYear: "2026-2027" },
      ac.sub,
    );
  });

  it("hard-scopes A&C update/archive to their own org", async () => {
    const { controller, service } = makeController();
    const ac = makeUser({ orgId: ORG_A });
    await controller.update("m-1", { roleInOrg: "trésorier" }, ac);
    expect(service.update).toHaveBeenCalledWith("m-1", { roleInOrg: "trésorier" }, ORG_A);
    await controller.archive("m-1", ac);
    expect(service.archive).toHaveBeenCalledWith("m-1", ORG_A, "user-1");
  });

  it("rejects update/archive for an A&C account with no bound org (never unscoped)", async () => {
    const { controller, service } = makeController();
    const ac = makeUser({ orgId: null });
    expect(() => controller.update("m-1", {}, ac)).toThrow(ForbiddenException);
    await expect(controller.archive("m-1", ac)).rejects.toThrow(ForbiddenException);
    expect(service.update).not.toHaveBeenCalled();
    expect(service.archive).not.toHaveBeenCalled();
  });

  it("leaves BDI update/archive unscoped (any org, by id)", async () => {
    const { controller, service } = makeController();
    const bdi = makeUser({ group: AuthGroup.BDI });
    await controller.update("m-1", {}, bdi);
    expect(service.update).toHaveBeenCalledWith("m-1", {}, undefined);
    await controller.archive("m-1", bdi);
    expect(service.archive).toHaveBeenCalledWith("m-1", undefined, "user-1");
  });

  it("routes an impersonating BDI's list to the impersonated org", async () => {
    const { controller, service } = makeController();
    const impersonating = makeImpersonatingBdi(ORG_A);
    await controller.list({}, impersonating);
    expect(service.list).toHaveBeenCalledWith(ORG_A, undefined, undefined);
  });

  it("scopes duplicate to the resolved org", async () => {
    const { controller, service } = makeController();
    const ac = makeUser({ orgId: ORG_A });
    const dto = { fromMandate: "2025-2026", toMandate: "2026-2027" };
    await controller.duplicate(undefined, dto, ac);
    expect(service.duplicateMandate).toHaveBeenCalledWith(ORG_A, dto, ac.sub);
  });
});
