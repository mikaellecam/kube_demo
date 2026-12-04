import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BadRequestException } from "@nestjs/common";
import { TreasuryRequestsService } from "./treasury-requests.service";

/**
 * GENERAL-106: an association's approved income declaration was booked on the
 * BDE's ledger. Income declarations are for clubs only, refused for an org with
 * its own books at submission and again at approval.
 */
const guard = (type: string | null) => {
  const db = {
    select: () => db,
    from: () => db,
    where: () => db,
    limit: () => Promise.resolve(type ? [{ type }] : []),
  };
  return (
    TreasuryRequestsService.prototype as unknown as {
      assertOnBdeBooks: (orgId: string, message: string) => Promise<void>;
    }
  ).assertOnBdeBooks.call({ db }, "org-1", "refusé");
};

describe("TreasuryRequestsService.assertOnBdeBooks", () => {
  it("refuses an association, whose income belongs in its own books", async () => {
    await expect(guard("ASSOCIATION")).rejects.toBeInstanceOf(BadRequestException);
  });

  it("lets a club through, whose money is the BDE's", async () => {
    await expect(guard("CLUB")).resolves.toBeUndefined();
  });

  it("is checked at submission and at approval, so an old pending one cannot slip through", () => {
    const src = readFileSync(join(__dirname, "treasury-requests.service.ts"), "utf8");
    const body = (name: string) =>
      src.slice(
        src.indexOf(`async ${name}(`),
        src.indexOf("\n  }\n", src.indexOf(`async ${name}(`)),
      );
    expect(body("create")).toContain("this.assertOnBdeBooks(");
    expect(body("approve")).toContain("this.assertOnBdeBooks(");
  });
});
