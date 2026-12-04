import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BadRequestException, ConflictException } from "@nestjs/common";
import type { Database } from "@common/database/database.module";
import { AcStructureService, DEFAULT_AC_ROLES } from "./ac-structure.service";

/**
 * The seeded catalogue is the only place the model's meaning is written down as
 * data, and three of its properties are enforced by database constraints that
 * cannot be exercised from here. Pinning them in a unit test is what turns a
 * bad edit into a red build rather than a migration that fails on 15 orgs at
 * once.
 */
describe("the default A&C role catalogue", () => {
  it("declares exactly one président and one trésorier", () => {
    // Matches ac_roles_org_officer_uniq, the partial unique that keeps the
    // officer sync deterministic. A second PRESIDENT here would make the
    // migration's seed INSERT fail for every organization.
    const kinds = DEFAULT_AC_ROLES.map((r) => r.officerKind).filter(Boolean);
    expect(kinds.filter((k) => k === "PRESIDENT")).toHaveLength(1);
    expect(kinds.filter((k) => k === "TREASURER")).toHaveLength(1);
  });

  it("gives the officer kinds to Président and Trésorier, not to their vices", () => {
    const byName = new Map(DEFAULT_AC_ROLES.map((r) => [r.name, r]));
    expect(byName.get("Président")?.officerKind).toBe("PRESIDENT");
    expect(byName.get("Trésorier")?.officerKind).toBe("TREASURER");
    expect(byName.get("Vice Président")?.officerKind).toBeNull();
    expect(byName.get("Vice Trésorier")?.officerKind).toBeNull();
  });

  it("puts the whole bureau on the CA, and only the Responsable from a pôle", () => {
    // "The bureau and the responsables constitute the CA." Derived from this
    // flag at read time and never stored, so getting it wrong here is the one
    // way to report a false CA.
    for (const role of DEFAULT_AC_ROLES.filter((r) => r.scope === "BUREAU")) {
      expect(role.inCa, `${role.name} should be on the CA`).toBe(true);
    }
    const pole = new Map(
      DEFAULT_AC_ROLES.filter((r) => r.scope === "POLE").map((r) => [r.name, r.inCa]),
    );
    expect(pole.get("Responsable")).toBe(true);
    expect(pole.get("Vice Responsable")).toBe(false);
    expect(pole.get("Membre")).toBe(false);
  });

  it("has no two roles sharing a name within a scope, case-insensitively", () => {
    // ac_roles_org_scope_name_uniq is on (org_id, scope, lower(name)).
    for (const scope of ["BUREAU", "POLE"] as const) {
      const names = DEFAULT_AC_ROLES.filter((r) => r.scope === scope).map((r) =>
        r.name.toLowerCase(),
      );
      expect(new Set(names).size).toBe(names.length);
    }
  });

  it("ships the eight bureau seats the owner named, and three pôle seats", () => {
    expect(DEFAULT_AC_ROLES.filter((r) => r.scope === "BUREAU")).toHaveLength(8);
    expect(DEFAULT_AC_ROLES.filter((r) => r.scope === "POLE")).toHaveLength(3);
  });
});

/**
 * The archive guards.
 *
 * These are the ONLY thing standing between an org and BDE defects 1 and 2.
 * Both tables are soft-deleted, so the database-level NO ACTION and CASCADE
 * never fire: "delete" is an UPDATE, and an unguarded one leaves live
 * assignments pointing at a dead rôle or pôle.
 */
describe("AcStructureService, archiving something people still hold", () => {
  /**
   * Shaped for exactly the two queries the archive path issues: `requireRole` /
   * `requirePole` (select → from → where → limit) and `countHolders`
   * (select → from → where, awaited). Anything else throws, which is what
   * caught the batching change on the charter guard.
   */
  const db = (row: unknown, holders: number): Database => {
    let step = 0;
    const chain: Record<string, unknown> = {
      select: () => chain,
      from: () => chain,
      where: () => {
        step += 1;
        // The first `where` in a call belongs to requireRole/requirePole and is
        // followed by `.limit()`; the second is countHolders and is awaited.
        return step === 1 ? chain : Promise.resolve([{ total: holders }]);
      },
      limit: () => Promise.resolve(row === null ? [] : [row]),
    };
    return chain as unknown as Database;
  };

  const build = (row: unknown, holders: number) => new AcStructureService(db(row, holders));

  const role = (over: Record<string, unknown> = {}) => ({
    id: "role-1",
    orgId: "org-1",
    name: "Secrétaire",
    scope: "BUREAU",
    officerKind: null,
    inCa: true,
    deletedAt: null,
    ...over,
  });

  it("refuses to archive a rôle somebody holds, and names the count", async () => {
    await expect(build(role(), 3).archiveRole("org-1", "role-1")).rejects.toThrow(
      ConflictException,
    );
    await expect(build(role(), 3).archiveRole("org-1", "role-1")).rejects.toThrow(
      /3 personnes occupent encore le rôle "Secrétaire"/,
    );
  });

  it("gets the singular right, because the message is the whole guard", async () => {
    await expect(build(role(), 1).archiveRole("org-1", "role-1")).rejects.toThrow(
      /1 personne occupe encore.*Retirez-le-lui/s,
    );
  });

  it("never lets an officer rôle be deleted, whether or not anybody holds it", async () => {
    // `ac_mandates` structurally needs somewhere to point. Renaming is allowed;
    // this is why `officerKind` is absent from the update DTO.
    for (const holders of [0, 5]) {
      await expect(
        build(role({ officerKind: "PRESIDENT", name: "Président" }), holders).archiveRole(
          "org-1",
          "role-1",
        ),
      ).rejects.toThrow(BadRequestException);
    }
  });

  it("says the officer rôle can be renamed, since that is the way out", async () => {
    await expect(
      build(role({ officerKind: "TREASURER", name: "Trésorier" }), 0).archiveRole(
        "org-1",
        "role-1",
      ),
    ).rejects.toThrow(/renommer/);
  });

  it("refuses to archive a pôle that still has members, unless told to release them", async () => {
    const pole = { id: "pole-1", orgId: "org-1", name: "Pôle Événements", deletedAt: null };
    await expect(build(pole, 2).archivePole("org-1", "pole-1")).rejects.toThrow(
      /2 personnes font encore partie du pôle "Pôle Événements"/,
    );
  });
});

/**
 * A TypeScript twin of migration 0081's accent fold.
 *
 * The SQL version cannot be reached from vitest, and it is the whole backfill:
 * it is what decides that a roster row reading "VICE-  PRÉSIDENT" becomes the
 * structured Vice Président rôle rather than staying an orphan note. This pins
 * the INTENT, and the assertion below pins that the migration still contains the
 * expression this mirrors, so the two cannot drift silently.
 */
describe("the 0081 rôle-name fold", () => {
  const FROM = "ÀÁÂÃÄÅàáâãäåÈÉÊËèéêëÌÍÎÏìíîïÒÓÔÕÖòóôõöÙÚÛÜùúûüÝýÿÇçÑñ";
  const TO = "AAAAAAaaaaaaEEEEeeeeIIIIiiiiOOOOOoooooUUUUuuuuYyyCcNn";

  /** Character-for-character what `translate(...)` then `regexp_replace(...)` does. */
  const fold = (value: string | null): string => {
    const translated = [...(value ?? "")]
      .map((ch) => {
        const at = FROM.indexOf(ch);
        return at === -1 ? ch : TO[at];
      })
      .join("");
    // The SQL is lower(translate(...)) then regexp_replace on [^a-z0-9]+, so the
    // case fold happens BEFORE the class, which is why the class is lowercase.
    return translated
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
  };

  it("keeps the two character maps the same length, or translate() silently drops", () => {
    // Postgres `translate` deletes any FROM character with no TO counterpart, so
    // a mismatch here would quietly erase accents instead of folding them.
    expect([...FROM]).toHaveLength([...TO].length);
  });

  it.each([
    ["président", "president"],
    ["Président", "president"],
    ["PRÉSIDENT", "president"],
    ["VICE-PRESIDENT", "vice president"],
    ["Vice  Président", "vice president"],
    ["vice-président", "vice president"],
    ["Secretaire", "secretaire"],
    ["Secrétaire", "secretaire"],
    ["  Trésorier  ", "tresorier"],
  ])("folds %j onto %j", (input, expected) => {
    expect(fold(input)).toBe(expected);
  });

  it("matches the pairs the backfill has to match", () => {
    // Each pair is (what the catalogue is seeded with, what a live roster row
    // actually contains). Both sides go through the same expression in the SQL.
    for (const [seeded, freeText] of [
      ["Président", "président"],
      ["Vice Président", "VICE-PRESIDENT"],
      ["Secrétaire", "Secretaire"],
      ["Trésorier", "trésorier"],
    ]) {
      expect(fold(seeded)).toBe(fold(freeText));
    }
  });

  it("does NOT collapse two rôles that are genuinely different", () => {
    expect(fold("Vice Président")).not.toBe(fold("Vice Président Interne"));
    expect(fold("Trésorier")).not.toBe(fold("Vice Trésorier"));
  });

  it("survives a null or blank column without matching anything", () => {
    expect(fold(null)).toBe("");
    expect(fold("   ")).toBe("");
  });

  it("still mirrors the expression actually shipped in the migration", () => {
    // If the SQL fold is edited, this fails and the twin above gets updated with
    // it. Without this the twin would drift into a comforting fiction.
    const sql = readFileSync(join(__dirname, "../../../../drizzle/0081_ac_structure.sql"), "utf8");
    expect(sql).toContain(FROM);
    expect(sql).toContain(TO);
    expect(sql).toContain("'[^a-z0-9]+', ' ', 'g'");
  });
});

/**
 * The CA rule, now that nothing can edit it.
 *
 * `inCa` used to be a checkbox on /mes-roles. It is not a preference: the
 * conseil d'administration IS the bureau plus the pôle responsables, so the flag
 * is stamped by the service and absent from both write DTOs. With the toggle
 * gone these assertions are the only thing keeping the rule true for rôles an
 * organization invents itself.
 */
describe("the CA rule for a custom rôle", () => {
  const captured: Record<string, unknown>[] = [];
  const db = {
    select: () => db,
    from: () => db,
    where: () => Promise.resolve([{ maxOrder: 7 }]),
    insert: () => db,
    values: (v: Record<string, unknown>) => {
      captured.push(v);
      return db;
    },
    returning: () => Promise.resolve([{ ...captured.at(-1), id: "new-role" }]),
  } as unknown as Database;

  const service = new AcStructureService(db);

  it("puts a custom BUREAU rôle on the CA", async () => {
    await service.createRole("org-1", { name: "Responsable partenariats", scope: "BUREAU" });
    expect(captured.at(-1)?.inCa).toBe(true);
  });

  it("keeps a custom PÔLE rôle off it", async () => {
    await service.createRole("org-1", { name: "Chargé de com", scope: "POLE" });
    expect(captured.at(-1)?.inCa).toBe(false);
  });

  it("offers no way to say otherwise: neither write DTO carries inCa", () => {
    // The checkbox is gone; a DTO field would let it back in through the API
    // even with no UI, and a custom rôle could then quietly join the CA.
    const dto = readFileSync(join(__dirname, "../dto/ac-structure.dto.ts"), "utf8");
    const create = dto.slice(
      dto.indexOf("export class CreateAcRoleDto"),
      dto.indexOf("export class UpdateAcRoleDto"),
    );
    const update = dto.slice(
      dto.indexOf("export class UpdateAcRoleDto"),
      dto.indexOf("export class CreateAcPoleDto"),
    );
    expect(create).not.toContain("inCa?");
    expect(update).not.toContain("inCa?");
  });

  it("never updates the flag, whatever the caller sends", () => {
    const src = readFileSync(join(__dirname, "ac-structure.service.ts"), "utf8");
    const updateRole = src.slice(
      src.indexOf("async updateRole("),
      src.indexOf("async archiveRole("),
    );
    expect(updateRole).not.toContain("patch.inCa");
  });
});
