import "reflect-metadata";
import { describe, expect, it } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { IS_PUBLIC_KEY } from "@common/auth/decorators/public.decorator";
import { ALLOW_STUDENTS_KEY } from "@common/auth/decorators/allow-students.decorator";
import type { Database } from "@common/database/database.module";
import type { OrganizationsService } from "@modules/organizations/services/organizations.service";
import type { OrgCategoriesService } from "@modules/organizations/services/org-categories.service";
import { AppSubmissionsService } from "../services/app-submissions.service";
import { AcDirectoryService } from "../services/ac-directory.service";
import { AcPublicController } from "./ac-public.controller";
import { AcDirectoryController } from "./ac-directory.controller";

const PUBLIC_FIELDS = [
  "slug",
  "name",
  "type",
  "status",
  "themes",
  "logoUrl",
  "shortDescription",
  "links",
  "coverUrl",
  "mainText",
  "images",
  "publishedAt",
].sort();

const EARLY = new Date("2026-10-01T10:00:00Z");
const LATE = new Date("2026-10-20T10:00:00Z");

/**
 * Only the DB is stubbed: it answers each section query with the rows given for
 * that kind (newest first, as the ORDER BY does) and keeps every WHERE it saw.
 */
function build(rowsByKind: Record<string, unknown[]>) {
  const wheres: SQL[] = [];
  const db = {
    select: () => ({
      from: () => ({
        where: (where: SQL) => {
          wheres.push(where);
          const { params } = new PgDialect().sqlToQuery(where);
          const kind = params.find((p) => p === "AC_PROFILE" || p === "AC_DETAIL") as string;
          const rows = rowsByKind[kind] ?? [];
          // getLiveSections awaits the ORDER BY; getLiveSection adds LIMIT 1.
          return {
            orderBy: () =>
              Object.assign(Promise.resolve(rows), {
                limit: () => Promise.resolve(rows.slice(0, 1)),
              }),
          };
        },
      }),
    }),
  } as unknown as Database;
  const rows = [
    { id: "o1", name: "Caribou Quest", slug: "caribou-quest", type: "CLUB", status: "ACTIVE" },
    { id: "o2", name: "Asso Vide", slug: "asso-vide", type: "ASSOCIATION", status: "ARCHIVED" },
  ];
  const orgs = {
    listAcDirectory: () => Promise.resolve(rows),
    // The full org row carries more than the directory may show.
    findBySlug: (slug: string) => {
      const row = rows.find((r) => r.slug === slug);
      return Promise.resolve(row ? { ...row, contactEmail: "bureau@asso.fr" } : null);
    },
  } as unknown as OrganizationsService;
  const categories = {
    getCategoriesForOrgs: () =>
      Promise.resolve(new Map([["o1", [{ id: "c1", slug: "sport", name: "Sport" }]]])),
  } as unknown as OrgCategoriesService;
  const submissions = new AppSubmissionsService(db, orgs, {} as never, {} as never);
  const directory = new AcDirectoryService(orgs, categories, submissions);
  const controller = new AcPublicController(directory);
  return { controller, directory, wheres };
}

describe("GET /api/public/assos-clubs (GENERAL-193)", () => {
  it("is public, and the student directory still is not", () => {
    expect(Reflect.getMetadata("path", AcPublicController)).toBe("public/assos-clubs");
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, AcPublicController.prototype.list)).toBe(true);
    for (const handler of [
      AcDirectoryController.prototype.list,
      AcDirectoryController.prototype.detail,
    ]) {
      expect(Reflect.getMetadata(IS_PUBLIC_KEY, handler)).toBeUndefined();
      expect(Reflect.getMetadata(ALLOW_STUDENTS_KEY, handler)).toBe(true);
    }
  });

  it("returns only the listed fields, from the latest live section", async () => {
    const { controller } = build({
      AC_PROFILE: [
        {
          orgId: "o1",
          publishedAt: EARLY,
          payload: {
            logoUrl: "/api/application/ac-logos/new.webp",
            shortDescription: "Escalade et randonnée",
            links: [{ kind: "instagram", url: "https://instagram.com/caribou", label: "stray" }],
            contactEmail: "president@caribou.fr",
          },
        },
        { orgId: "o1", publishedAt: new Date("2026-09-01"), payload: { logoUrl: "/old.webp" } },
      ],
      AC_DETAIL: [
        {
          orgId: "o1",
          publishedAt: LATE,
          payload: {
            images: ["/api/application/ac-logos/a.webp"],
            mainText: "**Bienvenue**",
            coverUrl: "/api/application/ac-logos/cover.webp",
            members: ["someone"],
          },
        },
      ],
    });

    const [caribou, vide] = await controller.list();

    for (const item of [caribou, vide]) expect(Object.keys(item).sort()).toEqual(PUBLIC_FIELDS);
    expect(caribou).toEqual({
      slug: "caribou-quest",
      name: "Caribou Quest",
      type: "CLUB",
      status: "ACTIVE",
      themes: [{ slug: "sport", name: "Sport" }],
      logoUrl: "/api/application/ac-logos/new.webp",
      shortDescription: "Escalade et randonnée",
      links: [{ kind: "instagram", url: "https://instagram.com/caribou" }],
      coverUrl: "/api/application/ac-logos/cover.webp",
      mainText: "**Bienvenue**",
      images: ["/api/application/ac-logos/a.webp"],
      publishedAt: LATE.toISOString(),
    });
    // No fiche published and dormant: still listed, like the mobile directory.
    expect(vide).toEqual({
      slug: "asso-vide",
      name: "Asso Vide",
      type: "ASSOCIATION",
      status: "ARCHIVED",
      themes: [],
      logoUrl: null,
      shortDescription: null,
      links: [],
      coverUrl: null,
      mainText: null,
      images: [],
      publishedAt: null,
    });
  });

  it("asks the database for APPROVED rows only, never a draft or a pending one", async () => {
    const { controller, wheres } = build({});
    await controller.list();
    expect(wheres).toHaveLength(2);
    for (const where of wheres) {
      const { sql, params } = new PgDialect().sqlToQuery(where);
      expect(sql).toContain(`"app_submissions"."status" = $2`);
      expect(params[1]).toBe("APPROVED");
      expect(params).not.toContain("DRAFT");
      expect(params).not.toContain("PENDING");
      expect(sql).toContain(`"app_submissions"."deleted_at" is null`);
    }
  });
});

describe("the student directory flags dormant A&Cs (GENERAL-203)", () => {
  it("keeps a dormant org in the list, with its status", async () => {
    const { directory } = build({});
    const items = await directory.list();
    expect(items.map(({ slug, status }) => ({ slug, status }))).toEqual([
      { slug: "caribou-quest", status: "ACTIVE" },
      { slug: "asso-vide", status: "ARCHIVED" },
    ]);
  });

  it("opens a dormant org's detail page, with its status and nothing else of the org", async () => {
    const { directory } = build({
      AC_DETAIL: [{ orgId: "o2", publishedAt: LATE, payload: { images: [], mainText: "Hello" } }],
    });
    const detail = await directory.detail("asso-vide");
    expect(detail).toEqual({
      id: "o2",
      name: "Asso Vide",
      slug: "asso-vide",
      categories: [],
      type: "ASSOCIATION",
      status: "ARCHIVED",
      logoUrl: null,
      shortDescription: null,
      images: [],
      mainText: "Hello",
    });
  });
});
