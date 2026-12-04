import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const SRC = join(__dirname, "../../..");

/**
 * The A&C ledger must expose the same route table as the BDE's, under its own
 * prefix.
 *
 * This is not tidiness. The dashboard serves both sides from ONE page
 * (`features/treasury-ledger/`) that builds `${base}/transactions`,
 * `${base}/bank-entries`, `${base}/cash`, so the route names are a
 * contract between two repositories that no compiler checks.
 *
 * It was written after that contract was broken on the first day of use: the
 * org controller was hand-written from a mental model of the pages and called
 * its routes `operations` / `bank` / `mouvements`, which read well in French and
 * 404'd every request. Several endpoints the shared page calls (`summary`,
 * `:id/verified`, attachments, movement edits) simply did not exist.
 *
 * `cash` is the agreed leaf since the caisse collapsed to one per set of books
 * (migration 0108): the BDE serves it at `treasury/cash`, so the A&C side is
 * `my-org/treasury/cash/...` and it is no longer a rename.
 *
 * WHEN THIS FAILS: the two sides have drifted. Either add the route to the A&C
 * controller under the same name, or pin it below as BDE-only and say why.
 */

/** Routes that exist on the BDE side and must NOT be mirrored. */
const BDE_ONLY: Record<string, string[]> = {
  transactions: [
    // The cotisation stand is the BDE's: a batch is a day's takings, and the
    // drawer that reads it is passed as a slot only by the BDE page.
    "Get :id/cotisations",
    "Get cotisation-settings",
    "Put cotisation-settings",
    // Permanence imports are BDE-side too, for the same reason.
    "Get permanence-sessions",
    "Post permanence-sessions/:id/import",
    "Delete permanence-sessions/:id/import",
    // The shared table exports client-side from `useAllTransactions`, so the
    // server-side export endpoints have no caller on either side of the page.
    "Get export.csv",
    "Get export.xlsx",
  ],
  "bank-entries": [
    // The LCL statement import is BDE-side only. It is not a capability an
    // association is missing so much as one nobody has asked for yet: an
    // association banks its own money and has its own `bank_account_config`
    // row, so the day one of them exports a statement this becomes four
    // delegating routes on `my-org-ledger.controller.ts` and nothing else.
    // The services are already scoped by `books`.
    "Get import/batches",
    "Post import/preview",
    "Post import",
    "Post import/:id/undo",
  ],
  cash: [],
};

function routesOf(relPath: string, prefix: string): Set<string> {
  const src = readFileSync(join(SRC, relPath), "utf8");
  const out = new Set<string>();
  for (const [, verb, path] of src.matchAll(
    /@(Get|Post|Patch|Put|Delete)\(\s*(?:"([^"]*)")?\s*\)/g,
  )) {
    // Param NAMES differ between the two controllers (`:reconciliationId` vs
    // `:id` in places); only the shape matters to a URL.
    const normalised = (path ?? "").replace(/:[A-Za-z]+/g, ":id").replace(/^\/|\/$/g, "");
    const stripped = prefix ? normalised.replace(new RegExp(`^${prefix}/?`), "") : normalised;
    out.add(`${verb} ${stripped}`.trim());
  }
  return out;
}

const PAIRS = [
  {
    leaf: "transactions",
    bde: "modules/treasury/transactions/controllers/transactions.controller.ts",
  },
  {
    leaf: "bank-entries",
    bde: "modules/treasury/bank-entries/controllers/bank-entries.controller.ts",
  },
  {
    leaf: "cash",
    bde: "modules/treasury/cash/controllers/cash.controller.ts",
  },
];

const ORG = "modules/treasury/my-org/controllers/my-org-ledger.controller.ts";

describe("the A&C ledger mirrors the BDE's route table", () => {
  it.each(PAIRS)("serves every $leaf route the BDE does", ({ leaf, bde }) => {
    const bdeRoutes = routesOf(bde, "");
    const orgRoutes = routesOf(ORG, leaf);
    const exempt = new Set(BDE_ONLY[leaf]);

    const missing = [...bdeRoutes].filter((r) => !exempt.has(r) && !orgRoutes.has(r)).sort();
    expect(missing, `${leaf}: the A&C side is missing these`).toEqual([]);
  });

  it("does not invent route names the dashboard will not call", () => {
    // The reverse direction: an A&C-only route is fine (spending-entities is
    // one), but a route that merely RENAMES a BDE one is the original bug.
    const org = readFileSync(join(SRC, ORG), "utf8");
    for (const bad of ["operations", '"bank"', '"lines"']) {
      expect(org, `route named ${bad} will not be called by the shared page`).not.toContain(
        `@Get("${bad.replace(/"/g, "")}")`,
      );
    }
  });
});
