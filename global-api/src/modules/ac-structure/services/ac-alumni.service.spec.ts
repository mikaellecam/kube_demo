import { describe, expect, it, vi } from "vitest";
import { BadRequestException } from "@nestjs/common";
import type { EventEmitter2 } from "@nestjs/event-emitter";
import type { Database } from "@common/database/database.module";
import type { OrgMembershipsService } from "@modules/memberships/services/org-memberships.service";
import type { StudentsService } from "@modules/students/services/students.service";
import { AcAlumniService } from "./ac-alumni.service";

/** Every builder call returns the chain; awaiting it yields the upserted row. */
function chainDb(): Database {
  const chain: Record<string | symbol, unknown> = new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === "then")
          return (resolve: (v: unknown) => unknown) => resolve([{ id: "alum-1" }]);
        return () => chain;
      },
    },
  );
  return chain as unknown as Database;
}

function build(callerStudentId: string | null) {
  const memberships = {
    findById: vi.fn().mockResolvedValue({ studentId: "stu-1", mandateYear: "2025-2026" }),
  } as unknown as OrgMembershipsService;
  const students = {
    findIdByAuthUser: vi.fn().mockResolvedValue(callerStudentId),
  } as unknown as StudentsService;
  const events = { emitAsync: vi.fn().mockResolvedValue([]) };
  const service = new AcAlumniService(
    chainDb(),
    memberships,
    students,
    events as unknown as EventEmitter2,
  );
  return { service, events };
}

describe("AcAlumniService.recordFromMembership (GENERAL-85)", () => {
  it("refuses passing yourself to alumni, before anything is written or revoked", async () => {
    const { service, events } = build("stu-1");
    await expect(
      service.recordFromMembership("org-1", "mem-1", undefined, "user-1"),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(events.emitAsync).not.toHaveBeenCalled();
  });

  it("records somebody else and fires the access revocation", async () => {
    const { service, events } = build("stu-other");
    await expect(
      service.recordFromMembership("org-1", "mem-1", undefined, "user-1"),
    ).resolves.toEqual({ id: "alum-1" });
    expect(events.emitAsync).toHaveBeenCalledOnce();
  });

  it("records for a caller with no student record (BDI, placeholder account)", async () => {
    const { service } = build(null);
    await expect(
      service.recordFromMembership("org-1", "mem-1", undefined, "user-1"),
    ).resolves.toEqual({ id: "alum-1" });
  });
});
