import { describe, expect, it } from "vitest";
import { BadRequestException } from "@nestjs/common";
import { MenuService } from "./menu.service";
import type { Database } from "@common/database/database.module";
import type { AppMenuItem } from "../entities/app-menu-item.schema";
import { HREF_PATTERN, ICON_PATTERN, type CreateAppMenuItemDto } from "../dto/app-menu.dto";

/**
 * Minimal Drizzle double: the builder chain returns itself, and both terminals
 * this service uses (`limit()` for the single-row lookups, and awaiting the
 * builder itself for the list queries) resolve the same rows. A query shaped
 * differently fails loudly rather than silently returning nothing.
 */
const dbReturning = (rows: unknown[]): Database => {
  const chain = {
    select: () => chain,
    from: () => chain,
    where: () => chain,
    orderBy: () => chain,
    limit: () => Promise.resolve(rows),
    then: (resolve: (v: unknown) => unknown) => Promise.resolve(rows).then(resolve),
  };
  return chain as unknown as Database;
};

/** A db that must never be reached — proves a check rejected before any query. */
const inertDb = new Proxy(
  {},
  {
    get() {
      throw new Error("database must not be touched");
    },
  },
) as Database;

const row = (over: Partial<AppMenuItem> = {}): AppMenuItem =>
  ({
    id: "11111111-1111-4111-8111-111111111111",
    createdAt: new Date(),
    updatedAt: new Date(),
    deletedAt: null,
    screen: "MENU",
    key: "chants",
    label: "Les chants de l'INSA HdF",
    icon: null,
    variant: "TILE",
    href: "/(app)/(tabs)/menu/infos/chants",
    isVisible: true,
    sortOrder: 9,
    createdBy: null,
    updatedBy: null,
    ...over,
  }) as AppMenuItem;

const create = (over: Partial<CreateAppMenuItemDto> = {}): CreateAppMenuItemDto =>
  ({
    screen: "MENU",
    key: "nouveau",
    label: "Nouveau",
    variant: "TILE",
    href: "/(app)/(tabs)/menu/equipe",
    ...over,
  }) as CreateAppMenuItemDto;

describe("MenuService — a variant belongs to one screen", () => {
  it("refuses a PROFIL variant on the MENU screen", async () => {
    const service = new MenuService(inertDb);
    await expect(service.create(create({ variant: "GOLD" }), "u1")).rejects.toThrow(
      BadRequestException,
    );
  });

  it("refuses a MENU variant on the PROFIL screen", async () => {
    const service = new MenuService(inertDb);
    await expect(
      service.create(create({ screen: "PROFIL", variant: "TILE" }), "u1"),
    ).rejects.toThrow(BadRequestException);
  });
});

/**
 * The banner and the search bar are structural: seeded once, never created. If
 * creating one is refused, deleting one has to be refused too, or a delete would
 * be unrecoverable from the dashboard.
 */
describe("MenuService — the two singletons cannot be created or deleted", () => {
  it.each(["BANNER", "SEARCH"])("refuses creating a second %s", async (variant) => {
    const service = new MenuService(inertDb);
    await expect(service.create(create({ variant }), "u1")).rejects.toThrow(BadRequestException);
  });

  it.each(["BANNER", "SEARCH"])("refuses deleting the %s", async (variant) => {
    const service = new MenuService(dbReturning([row({ variant })]));
    await expect(service.remove(row().id)).rejects.toThrow(BadRequestException);
  });
});

describe("MenuService — reorder takes exactly the screen's entries", () => {
  const ids = ["a", "b", "c"].map((c) => `${c.repeat(8)}-1111-4111-8111-111111111111`);
  const service = () => new MenuService(dbReturning(ids.map((id) => ({ id }))));

  it("refuses a short list (a dropped entry would silently keep its old order)", async () => {
    await expect(service().reorder("MENU", ids.slice(0, 2))).rejects.toThrow(BadRequestException);
  });

  it("refuses an unknown id", async () => {
    await expect(
      service().reorder("MENU", [ids[0], ids[1], "dddddddd-1111-4111-8111-111111111111"]),
    ).rejects.toThrow(BadRequestException);
  });
});

describe("MenuService — a destination is mandatory", () => {
  it("refuses a new entry with no href", async () => {
    const service = new MenuService(inertDb);
    await expect(service.create(create({ href: undefined }), "u1")).rejects.toThrow(
      BadRequestException,
    );
  });
});

/**
 * The href is handed straight to the mobile router and to the in-app browser, so
 * this pattern is a trust boundary. The `//evil.com` case is the one worth
 * pinning: it reads as an in-app path to a naive "starts with a slash" check and
 * as a remote host to anything that resolves it.
 */
describe("HREF_PATTERN — what a destination may be", () => {
  it.each([
    "/(app)/(tabs)/menu/infos/chants",
    "/(app)/(tabs)/profil/infos/avantages-carte",
    "/(app)/scanner",
    "https://ent.uphf.fr/",
  ])("accepts %s", (href) => {
    expect(HREF_PATTERN.test(href)).toBe(true);
  });

  it.each(["//evil.com", "javascript:alert(1)", "http://insecure.example", "bdi://deep", ""])(
    "refuses %s",
    (href) => {
      expect(HREF_PATTERN.test(href)).toBe(false);
    },
  );
});

describe("ICON_PATTERN — only the two families the app can draw", () => {
  it.each(["fa6:tags", "ion:card", "fa6:face-grin-hearts"])("accepts %s", (icon) => {
    expect(ICON_PATTERN.test(icon)).toBe(true);
  });

  it.each(["lucide:tags", "fa6:Tags", "fa6:", "tags"])("refuses %s", (icon) => {
    expect(ICON_PATTERN.test(icon)).toBe(false);
  });
});
