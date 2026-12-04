import { describe, expect, it } from "vitest";
import { PartnersService } from "./partners.service";
import { parisToday } from "./partner-offers";
import { AuthGroup, type AuthenticatedUser } from "@common/auth/types";
import type { Database } from "@common/database/database.module";
import type { FilesService } from "@common/files/files.service";
import type { StudentsService } from "@modules/students/services/students.service";
import type { CotisantsService } from "@modules/cotisants/services/cotisants.service";
import type { Partner, PartnerOffer } from "../entities/partner.schema";

/**
 * Minimal Drizzle double. `listPublic` issues exactly two queries, both ending in
 * `orderBy()`: the partner rows, then the category links. Results are handed back
 * in that order; a third query means the service changed shape and the double
 * should be revisited rather than quietly returning nothing.
 */
const dbReturning = (...results: unknown[][]): Database => {
  const queue = [...results];
  const chain = {
    select: () => chain,
    from: () => chain,
    innerJoin: () => chain,
    where: () => chain,
    orderBy: () => Promise.resolve(queue.shift() ?? []),
  };
  return chain as unknown as Database;
};

/** A service that must never be reached. */
const inert = <T>(name: string): T =>
  new Proxy(
    {},
    {
      get() {
        throw new Error(`${name} must not be touched`);
      },
    },
  ) as T;

const student = (sub = "student-sub"): AuthenticatedUser => ({
  sub,
  email: "etudiant@etu.uphf.fr",
  name: "Étudiant",
  isRoleAccount: false,
  fullAccess: false,
  groups: [],
  group: AuthGroup.STUDENTS,
  orgId: null,
  grants: [],
});

const staff = (): AuthenticatedUser => ({
  ...student("staff-sub"),
  email: "membre@bde-insa-hdf.com",
  group: AuthGroup.BDE_STAFF,
});

const students = (studentId: string | null): StudentsService =>
  ({ findIdByAuthUser: () => Promise.resolve(studentId) }) as unknown as StudentsService;

const cotisants = (isCotisant: boolean): CotisantsService =>
  ({
    cardStatus: () => Promise.resolve({ isCotisant, expiresAt: null }),
  }) as unknown as CotisantsService;

const offer = (over: Partial<PartnerOffer> = {}): PartnerOffer => ({
  id: "offer-1",
  label: "-15% en magasin",
  code: "BDE15",
  ...over,
});

const partner = (over: Partial<Partner> = {}): Partner =>
  ({
    id: "partner-1",
    createdAt: new Date(),
    updatedAt: new Date(),
    deletedAt: null,
    name: "Decathlon",
    logoUrl: null,
    description: "",
    websiteUrl: null,
    addressLabel: null,
    lat: null,
    lng: null,
    cotisantsOnly: false,
    offers: [offer()],
    sortOrder: 0,
    isPublished: true,
    createdBy: null,
    ...over,
  }) as Partner;

const service = (rows: Partner[], opts: { studentId?: string | null; isCotisant?: boolean } = {}) =>
  new PartnersService(
    dbReturning(rows, []),
    inert<FilesService>("FilesService"),
    opts.studentId === undefined
      ? inert<StudentsService>("StudentsService")
      : students(opts.studentId),
    opts.isCotisant === undefined
      ? inert<CotisantsService>("CotisantsService")
      : cotisants(opts.isCotisant),
  );

describe("PartnersService.listPublic — the cotisant gate", () => {
  it("hands a cotisant the code on a cotisants-only partner", async () => {
    const svc = service([partner({ cotisantsOnly: true })], {
      studentId: "student-1",
      isCotisant: true,
    });
    const [dto] = await svc.listPublic(student());
    expect(dto.codeLocked).toBe(false);
    expect(dto.offers[0].code).toBe("BDE15");
  });

  // The security property of this whole feature: the code must be absent from
  // the payload, not merely hidden by the app.
  it("strips the code from the payload for a non-cotisant", async () => {
    const svc = service([partner({ cotisantsOnly: true })], {
      studentId: "student-1",
      isCotisant: false,
    });
    const [dto] = await svc.listPublic(student());
    expect(dto.codeLocked).toBe(true);
    expect(dto.offers[0].code).toBeNull();
    expect(JSON.stringify(dto)).not.toContain("BDE15");
  });

  it("still shows the partner itself to a non-cotisant", async () => {
    const svc = service([partner({ cotisantsOnly: true, description: "Sport" })], {
      studentId: "student-1",
      isCotisant: false,
    });
    const [dto] = await svc.listPublic(student());
    expect(dto.name).toBe("Decathlon");
    expect(dto.description).toBe("Sport");
    expect(dto.offers).toHaveLength(1);
  });

  it("leaves an open partner's code alone for a non-cotisant", async () => {
    const svc = service([partner({ cotisantsOnly: false })], {
      studentId: "student-1",
      isCotisant: false,
    });
    const [dto] = await svc.listPublic(student());
    expect(dto.codeLocked).toBe(false);
    expect(dto.offers[0].code).toBe("BDE15");
  });

  it("locks a student with no student row rather than failing open", async () => {
    const svc = service([partner({ cotisantsOnly: true })], { studentId: null });
    const [dto] = await svc.listPublic(student());
    expect(dto.codeLocked).toBe(true);
    expect(dto.offers[0].code).toBeNull();
  });

  // Staff author these codes in the dashboard. Resolving a student row for them
  // would be both pointless and wrong, so neither service may be consulted.
  it("unlocks staff without touching the student or cotisation services", async () => {
    const svc = service([partner({ cotisantsOnly: true })]);
    const [dto] = await svc.listPublic(staff());
    expect(dto.codeLocked).toBe(false);
    expect(dto.offers[0].code).toBe("BDE15");
  });
});

describe("PartnersService.listPublic — offer windows", () => {
  // On the service's own Paris calendar. A UTC date is the previous day from
  // midnight to 01:00/02:00 Paris, which failed two of these every night.
  const day = (shift: number) => parisToday(new Date(Date.now() + shift * 86_400_000));

  it("drops an offer whose window has closed", async () => {
    const svc = service([
      partner({
        offers: [
          offer({ id: "dead", label: "Ancienne", endsAt: day(-1) }),
          offer({ id: "live", label: "En cours" }),
        ],
      }),
    ]);
    const [dto] = await svc.listPublic(staff());
    expect(dto.offers.map((o) => o.id)).toEqual(["live"]);
  });

  it("drops an offer that has not started yet", async () => {
    const svc = service([partner({ offers: [offer({ id: "future", startsAt: day(1) })] })]);
    const [dto] = await svc.listPublic(staff());
    expect(dto.offers).toEqual([]);
  });

  it("keeps an offer on its last day", async () => {
    const svc = service([partner({ offers: [offer({ id: "today", endsAt: day(0) })] })]);
    const [dto] = await svc.listPublic(staff());
    expect(dto.offers.map((o) => o.id)).toEqual(["today"]);
  });
});

describe("PartnersService.listPublic — the carte pin", () => {
  it("sends the address only when the partner has one", async () => {
    const svc = service([
      partner({
        id: "shop",
        addressLabel: "1 Rue de Famars 59300 Valenciennes",
        lat: 50.35,
        lng: 3.52,
      }),
      partner({ id: "online" }),
    ]);
    const dtos = await svc.listPublic(staff());
    expect(dtos.map((d) => d.address)).toEqual([
      { label: "1 Rue de Famars 59300 Valenciennes", lat: 50.35, lng: 3.52 },
      null,
    ]);
  });
});
