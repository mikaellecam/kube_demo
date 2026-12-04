import { describe, expect, it } from "vitest";

/**
 * The duplicate-student merge, against the ONE branch migration 0081 changed.
 *
 * `movePointsToKeeper` decides, per membership, whether to repoint the loser's
 * row at the keeper or to archive it as a collision. It builds the keeper's
 * occupied (org, mandate) set first, and until 0081 that set deliberately
 * INCLUDED archived rows, because a non-partial unique meant an archived row
 * really did still reserve the slot.
 *
 * 0081 made that index partial. The set now has to exclude archived rows, and
 * getting it wrong is silent: the merge archives the loser's LIVE membership
 * instead of repointing it, inside a transaction, and the person comes out with
 * no live membership anywhere and nothing in the UI saying so.
 */
describe("movePointsToKeeper, after the roster unique went partial", () => {
  /**
   * The decision the method makes, extracted.
   *
   * A twin rather than the real service: the method is private, takes a Drizzle
   * transaction, and threads through ten tables. What is worth pinning is the
   * RULE, and the source assertion below is what stops the rule and the code
   * drifting apart.
   */
  type Row = { orgId: string; mandateYear: string; archived: boolean };
  const decide = (keeperRows: Row[], loser: Row): "repoint" | "archive" => {
    const occupied = new Set(
      keeperRows.filter((r) => !r.archived).map((r) => `${r.orgId}|${r.mandateYear}`),
    );
    return occupied.has(`${loser.orgId}|${loser.mandateYear}`) ? "archive" : "repoint";
  };

  const loser: Row = { orgId: "org-1", mandateYear: "2025-2026", archived: false };

  it("archives the loser's row when the keeper holds a LIVE one for the same slot", () => {
    expect(decide([{ ...loser }], loser)).toBe("archive");
  });

  it("REPOINTS when the keeper's only row for that slot is archived", () => {
    // The regression. Before the filter this answered "archive", so the person
    // lost their live membership to a row that no longer reserves anything.
    expect(decide([{ ...loser, archived: true }], loser)).toBe("repoint");
  });

  it("still repoints when the keeper has nothing for that org and mandate", () => {
    expect(decide([{ orgId: "org-2", mandateYear: "2025-2026", archived: false }], loser)).toBe(
      "repoint",
    );
    expect(decide([{ orgId: "org-1", mandateYear: "2024-2025", archived: false }], loser)).toBe(
      "repoint",
    );
  });

  it("treats a live row as occupying the slot even when an archived one sits beside it", () => {
    expect(
      decide(
        [
          { ...loser, archived: true },
          { ...loser, archived: false },
        ],
        loser,
      ),
    ).toBe("archive");
  });

  it("is pinned to the real query, so the twin cannot drift", async () => {
    // The filter itself. If `isNull(orgMemberships.archivedAt)` is ever dropped
    // from `keeperRows`, this fails rather than a merge silently eating a
    // membership months later.
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const src = readFileSync(join(__dirname, "students.service.ts"), "utf8");
    const start = src.indexOf("const keeperRows = await tx");
    expect(start, "keeperRows query not found").toBeGreaterThan(-1);
    const query = src.slice(start, src.indexOf(";", start));
    expect(query).toContain("isNull(orgMemberships.archivedAt)");
  });
});

/**
 * The other partial-unique trap in the same method, and the one that actually
 * fired: `mergeFieldsOnto` copies `school_email` / `bde_email` / `matricule`
 * off the loser onto the keeper. Those uniques are partial on `archived_at`
 * since 0054, so the copy is only legal once the loser is archived — otherwise
 * two LIVE rows hold the key and the whole merge dies on
 * `students_school_email_uniq`.
 *
 * There is no twin to test here, only an ordering, so the source is the test.
 */
describe("merge(), field copy vs loser archive", () => {
  it("archives the losers BEFORE copying their fields onto the keeper", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const src = readFileSync(join(__dirname, "students.service.ts"), "utf8");
    const body = src.slice(src.indexOf("  async merge("), src.indexOf("  async claim("));
    expect(body, "merge() body not found").not.toHaveLength(0);

    const archive = body.indexOf("archivedAt: new Date()");
    const copy = body.indexOf("mergeFieldsOnto(keep, loserRows)");
    expect(archive, "loser archive not found").toBeGreaterThan(-1);
    expect(copy, "field copy not found").toBeGreaterThan(-1);
    expect(archive).toBeLessThan(copy);
  });
});

/**
 * `cotisants_student_mandate_uniq` is partial-unique on (student, mandate). When
 * both halves hold a LIVE cotisation for one mandate, the plain repoint died on
 * it in prod (2026-09-11). The merge must refuse BEFORE moving anything, and
 * must only count live rows, or an archived cotisation would block a legal merge.
 */
describe("merge(), both halves cotised for the same mandate", () => {
  it("refuses on live duplicates before re-pointing anything", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const src = readFileSync(join(__dirname, "students.service.ts"), "utf8");
    const body = src.slice(src.indexOf("  async merge("), src.indexOf("  async claim("));
    const check = body.indexOf(`SELECT "mandate_year" FROM "cotisants"`);
    const move = body.indexOf("this.movePointsToKeeper(");
    expect(check, "duplicate-cotisation check not found").toBeGreaterThan(-1);
    expect(check).toBeLessThan(move);
    const query = body.slice(check, body.indexOf("if (doubled", check));
    expect(query).toContain(`"archived_at" IS NULL`);
    expect(query).toContain("HAVING count(*) > 1");
  });
});

/**
 * `ac_access` (migration 0087) is keyed on the person with a PARTIAL unique on
 * (org_id, student_id). A merge where both halves could act for the same org
 * must revoke the loser's live row BEFORE repointing, or the repoint hits
 * `ac_access_org_student_live_uniq` and the whole merge rolls back.
 */
describe("moveRemainingPoints, A&C dashboard access", () => {
  it("revokes the colliding loser row, then repoints the rest", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const src = readFileSync(join(__dirname, "students.service.ts"), "utf8");
    const revoke = src.indexOf(`UPDATE "ac_access" l SET "revoked_at" = now()`);
    const repoint = src.indexOf(`UPDATE "ac_access" SET "student_id" = \${keeperId}`);
    expect(revoke, "collision revoke not found").toBeGreaterThan(-1);
    expect(repoint, "repoint not found").toBeGreaterThan(-1);
    expect(revoke).toBeLessThan(repoint);
  });
});
