import { describe, expect, it, vi } from "vitest";
import { BadRequestException, ForbiddenException } from "@nestjs/common";
import type { Database } from "@common/database/database.module";
import type { StudentsService } from "@modules/students/services/students.service";
import { CotisationClaimService, MAX_CLAIM_ATTEMPTS } from "./cotisation-claim.service";

/**
 * Drizzle double scripted by SELECT order: the service issues exactly three,
 * in this order — the caller's own student row, the "already claimed" check,
 * then the candidate ghosts. The candidate query has no `limit()`, so the chain
 * is thenable as well as chainable.
 */
function dbDouble(results: unknown[][]) {
  let call = 0;
  const updates: Record<string, unknown>[] = [];
  const db = {
    select: () => {
      const rows = results[call++] ?? [];
      const chain = {
        from: () => chain,
        innerJoin: () => chain,
        where: () => chain,
        limit: () => Promise.resolve(rows),
        then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) =>
          Promise.resolve(rows).then(res, rej),
      };
      return chain;
    },
    update: () => ({
      set: (patch: Record<string, unknown>) => {
        updates.push(patch);
        return { where: () => Promise.resolve(undefined) };
      },
    }),
  } as unknown as Database;
  return { db, updates };
}

const ME = [{ id: "me-1", normalizedFullName: "nils|peteil", promotion: "5A" }];
const GHOST = (over: Record<string, unknown> = {}) => [
  { rowId: "row-1", ghostId: "ghost-1", phone: "0783771577", claimAttempts: 0, ...over },
];

function build(results: unknown[][]) {
  const { db, updates } = dbDouble(results);
  const merge = vi.fn().mockResolvedValue({ kept: { id: "me-1" }, mergedIds: ["ghost-1"] });
  const service = new CotisationClaimService(db, {
    merge,
  } as unknown as StudentsService);
  return { service, merge, updates };
}

describe("CotisationClaimService", () => {
  it("attaches the ghost when the number matches, keeping the signed-in record", async () => {
    const { service, merge, updates } = build([ME, [], GHOST()]);

    await expect(service.claim("user-1", "07 83 77 15 77")).resolves.toEqual({ claimed: true });

    // Keeper first: the caller's row holds the login, and the ghost is absorbed
    // into it along with its cotisation.
    expect(merge).toHaveBeenCalledWith("me-1", ["ghost-1"], "user-1");
    expect(updates.at(-1)).toMatchObject({ claimedByUserId: "user-1" });
  });

  it("accepts the number however the student writes it", async () => {
    // The sheet lost the leading zero to Excel; the student types theirs with
    // spaces. Both normalise to the same nine digits.
    const { service, merge } = build([ME, [], GHOST({ phone: "783771577" })]);
    await expect(service.claim("user-1", "+33 7 83 77 15 77")).resolves.toEqual({ claimed: true });
    expect(merge).toHaveBeenCalled();
  });

  it("refuses a wrong number and counts the attempt", async () => {
    const { service, merge, updates } = build([ME, [], GHOST()]);

    await expect(service.claim("user-1", "0600000000")).rejects.toThrow(BadRequestException);
    expect(merge).not.toHaveBeenCalled();
    expect(updates.at(-1)).toMatchObject({ claimAttempts: 1 });
  });

  /**
   * The oracle test, and the reason this service exists in the shape it does.
   *
   * If "no cotisation exists for your name" read differently from "wrong
   * number", anybody who can type a name at enrolment could ask the API who
   * cotised. Both must be the same sentence.
   */
  it("says exactly the same thing whether or not a candidate exists", async () => {
    const withCandidate = build([ME, [], GHOST()]);
    const withNone = build([ME, [], []]);

    const a = await withCandidate.service.claim("user-1", "0600000000").catch((e: Error) => e);
    const b = await withNone.service.claim("user-1", "0600000000").catch((e: Error) => e);

    expect((a as Error).message).toBe((b as Error).message);
    expect((a as Error).message).not.toMatch(/PETEIL|nils|cotisation enregistrée le|\d+ ?€/i);
  });

  it("gives the same answer again once the tries are used up", async () => {
    const exhausted = build([ME, [], GHOST({ claimAttempts: MAX_CLAIM_ATTEMPTS })]);
    const none = build([ME, [], []]);

    // Even with the CORRECT number: a spent row stops answering, and it stops
    // answering indistinguishably from a row that was never there.
    const a = await exhausted.service.claim("user-1", "0783771577").catch((e: Error) => e);
    const b = await none.service.claim("user-1", "0783771577").catch((e: Error) => e);

    expect((a as Error).message).toBe((b as Error).message);
    expect(exhausted.merge).not.toHaveBeenCalled();
  });

  it("allows only one claim per account", async () => {
    const { service, merge } = build([ME, [{ id: "row-9" }], GHOST()]);
    await expect(service.claim("user-1", "0783771577")).rejects.toThrow(ForbiddenException);
    expect(merge).not.toHaveBeenCalled();
  });

  it("tells a caller with no student profile what to do, since that is not a secret", async () => {
    const { service, merge } = build([[], [], []]);
    await expect(service.claim("user-1", "0783771577")).rejects.toThrow(/Aucun profil étudiant/);
    expect(merge).not.toHaveBeenCalled();
  });

  it("never merges a ghost whose recorded number is missing", async () => {
    // A row the desk left blank must not be claimable by anybody: there is no
    // secret to prove, so every number would be as good as the right one.
    const { service, merge } = build([ME, [], GHOST({ phone: null })]);
    await expect(service.claim("user-1", "0783771577")).rejects.toThrow(BadRequestException);
    expect(merge).not.toHaveBeenCalled();
  });
});
