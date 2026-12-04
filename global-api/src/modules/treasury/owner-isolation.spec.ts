import { describe, expect, it } from "vitest";
import { BadRequestException, NotFoundException } from "@nestjs/common";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import type { Database } from "@common/database/database.module";
import { BilanService } from "./reports/services/bilan.service";
import { AccountStatementService } from "./reports/services/account-statement.service";
import { ReconciliationsService } from "./bank-entries/services/reconciliations.service";
import { bdeScope, orgScope } from "./scope";

/**
 * Cross-books isolation, behaviourally.
 *
 * `owner-scope.spec.ts` walks the source and proves a predicate is WRITTEN.
 * This proves it is USED: the condition each service hands the driver is
 * compiled here with Drizzle's own dialect, and the double then plays the part
 * Postgres would, returning only the fixture rows whose owner the query
 * actually asked for. A service that forgets the predicate binds no owner
 * parameter, the double hands back every row, and these fail.
 *
 * What this does NOT cover is Postgres honouring the SQL, which no unit test in
 * this repo can; there is no e2e suite. The database-side guarantees (the
 * composite foreign keys that make a cross-owner reconciliation a 23503) arrive
 * with migration 0093 and are exercised on staging.
 */

const UMBRELLA = "00000000-0000-4000-8000-00000000bde0";
const ASSO_A = "00000000-0000-4000-8000-0000000000a1";
const ASSO_B = "00000000-0000-4000-8000-0000000000b2";

const dialect = new PgDialect();

interface Captured {
  sql: string;
  params: unknown[];
}

/**
 * A Drizzle double that captures each `where`, compiles it, and resolves rows
 * through `rows()`. Any builder method returns the chain; awaiting it anywhere
 * resolves, which is what lets one double serve `.limit()`, `.groupBy()` and a
 * bare `await` alike.
 */
function capturingDb(
  rows: (q: Captured) => unknown[],
  written?: Record<string, unknown>[],
): Database {
  let last: Captured = { sql: "", params: [] };
  const chain: unknown = new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === "then") {
          return (resolve: (v: unknown) => unknown) => resolve(rows(last));
        }
        return (...args: unknown[]) => {
          if (prop === "where" && args[0]) {
            last = dialect.sqlToQuery(args[0] as SQL);
          }
          if (prop === "values" && args[0]) {
            written?.push(args[0] as Record<string, unknown>);
          }
          return chain;
        };
      },
    },
  );
  return chain as Database;
}

/** Which owner did the query actually ask for? `null` means it forgot to ask. */
function askedOwner(q: Captured, table: string): string | null {
  if (!q.sql.includes(`"${table}"."owner_org_id" = $`)) return null;
  const index = Number(q.sql.split(`"${table}"."owner_org_id" = $`)[1].match(/^\d+/)?.[0]);
  return (q.params[index - 1] as string) ?? null;
}

describe("BilanService is confined to one set of books", () => {
  // Three rows on three different ledgers. Only the BDE's may ever reach the
  // BDE's Bilan: an association banks its own money and the platform promises
  // the BDE cannot read those accounts.
  const LEDGER = [
    {
      owner: UMBRELLA,
      entityName: "Fonctionnement",
      parentOrgId: "bde",
      income: "100",
      expense: "0",
    },
    { owner: ASSO_A, entityName: "Gala", parentOrgId: "a1", income: "3000", expense: "2500" },
    { owner: ASSO_B, entityName: "Sorties", parentOrgId: "b2", income: "80", expense: "20" },
  ];

  function serviceFor(asked: { value: string | null }, idle: unknown[] = []) {
    return new BilanService(
      capturingDb((q) => {
        // The second query lists the books' lines to pad idle ones at zero.
        if (!q.sql.includes('"transactions"')) return idle;
        asked.value = askedOwner(q, "transactions");
        const visible = asked.value ? LEDGER.filter((r) => r.owner === asked.value) : LEDGER;
        return visible.map((r) => ({
          spendingEntityId: `e-${r.parentOrgId}`,
          entityName: r.entityName,
          entityKind: "ORG_LINE",
          parentOrgId: r.parentOrgId,
          parentOrgName: r.parentOrgId,
          income: r.income,
          expense: r.expense,
        }));
      }),
    );
  }

  it("totals the BDE's ledger alone, never an association's", async () => {
    const asked = { value: null as string | null };
    const result = await serviceFor(asked).compute({}, bdeScope(UMBRELLA));

    expect(asked.value).toBe(UMBRELLA);
    expect(result.groups).toHaveLength(1);
    expect(result.totals.income).toBe("100.00");
    // The association's 3 000 € of income is the number that must not appear.
    expect(result.groups.flatMap((g) => g.entities).map((e) => e.entityName)).toEqual([
      "Fonctionnement",
    ]);
  });

  it("lists an idle line at zero, so a quiet month still shows every club", async () => {
    const asked = { value: null as string | null };
    const idle = [
      {
        spendingEntityId: "e-club",
        entityName: "Club calme",
        entityKind: "ORG_LINE",
        parentOrgId: "club",
        parentOrgName: "Club calme",
      },
      // Already carries money: must not appear twice.
      { spendingEntityId: "e-bde", entityName: "Fonctionnement", parentOrgId: "bde" },
    ];
    const result = await serviceFor(asked, idle).compute({}, bdeScope(UMBRELLA));

    const lines = result.groups.flatMap((g) => g.entities);
    expect(lines.map((e) => e.entityName)).toEqual(["Fonctionnement", "Club calme"]);
    expect(lines[1]).toMatchObject({ income: "0.00", expense: "0.00", net: "0.00" });
    expect(result.totals.income).toBe("100.00");
  });

  it("narrows a club's bilan to its own lines on the BDE's books", async () => {
    const CLUB = "00000000-0000-4000-8000-0000000000c1";
    const marker = `"spending_entities"."parent_org_id" = $`;
    const parents: unknown[] = [];
    let owner: string | null = null;
    const service = new BilanService(
      capturingDb((q) => {
        if (q.sql.includes('"transactions"')) owner = askedOwner(q, "transactions");
        const index = Number(q.sql.split(marker)[1]?.match(/^\d+/)?.[0]);
        parents.push(index ? q.params[index - 1] : null);
        return [];
      }),
    );
    await service.compute({}, bdeScope(UMBRELLA), CLUB);

    expect(owner).toBe(UMBRELLA);
    // The totals and the idle padding alike: either one left open lists every club.
    expect(parents).toEqual([CLUB, CLUB]);
  });

  it("shows an association its own ledger and nothing else", async () => {
    const asked = { value: null as string | null };
    const result = await serviceFor(asked).compute({}, orgScope(ASSO_A));

    expect(asked.value).toBe(ASSO_A);
    expect(result.totals.income).toBe("3000.00");
    expect(result.totals.expense).toBe("2500.00");
  });
});

describe("AccountStatementService separates the books from the analytic axis", () => {
  it("totalsByOrg reads only the books it was given", async () => {
    // The BDE-side A&C overview calls this for every club at once. Unscoped it
    // would report each association's private totals on the BDE's own pages.
    let asked: string | null = null;
    const service = new AccountStatementService(
      capturingDb((q) => {
        asked = askedOwner(q, "transactions");
        return asked === UMBRELLA
          ? [{ orgId: "club-1", direction: "INCOME", total: "400", count: 1 }]
          : [{ orgId: "club-1", direction: "INCOME", total: "9999", count: 1 }];
      }),
    );

    const totals = await service.totalsByOrg(
      ["club-1"],
      { from: "2026-02-15", to: "2027-02-14" },
      bdeScope(UMBRELLA),
    );

    expect(asked).toBe(UMBRELLA);
    expect(totals.get("club-1")?.income).toBe("400.00");
  });

  it("asks for the owner's books while grouping on another org's line", async () => {
    // A club's money sits on the BDE's accounts, so the two arguments differ and
    // must not be collapsed into one: books = UMBRELLA, axis = the club.
    const seen: Captured[] = [];
    const service = new AccountStatementService(
      capturingDb((q) => {
        seen.push(q);
        return [{ id: "org-1", name: "Club Robotique" }];
      }),
    );

    await service.compute({ orgId: "club-1" }, bdeScope(UMBRELLA));

    const ledgerQuery = seen.find((q) => q.sql.includes('"transactions"."owner_org_id"'));
    expect(ledgerQuery).toBeDefined();
    expect(askedOwner(ledgerQuery!, "transactions")).toBe(UMBRELLA);
    // The club still drives the spending-entity subquery, as the axis: the
    // context resolved above supplies its id, distinct from the books.
    expect(ledgerQuery!.params).toContain("org-1");
  });

  it("rolls a BDE pôle up from its lines, on the books it was given", async () => {
    const seen: Captured[] = [];
    const service = new AccountStatementService(
      capturingDb((q) => {
        seen.push(q);
        return [{ id: "pole-1", name: "Com" }];
      }),
    );

    const result = await service.compute({ bdePoleId: "pole-1" }, bdeScope(UMBRELLA));

    expect(result.context).toMatchObject({ scope: "BDE_POLE", bdePoleName: "Com" });
    const ledgerQuery = seen.find((q) => q.sql.includes('"transactions"."owner_org_id"'));
    expect(askedOwner(ledgerQuery!, "transactions")).toBe(UMBRELLA);
    expect(ledgerQuery!.sql).toContain('"bde_pole_id"');
    expect(ledgerQuery!.params).toContain("pole-1");
  });
});

describe("cross-books links are refused", () => {
  it("will not reconcile an association's bank line against the BDE's ledger", async () => {
    // One real movement recorded in two sets of accounts is exactly the kind of
    // error that survives into a legal filing, so both endpoints are looked up
    // under the same books and a stray id simply does not resolve.
    const service = new ReconciliationsService(
      capturingDb((q) => {
        if (q.sql.includes('"bank_entries"')) {
          return askedOwner(q, "bank_entries") === ASSO_A ? [{ id: "be-1" }] : [];
        }
        return askedOwner(q, "transactions") === UMBRELLA ? [{ id: "tx-1" }] : [];
      }),
    );

    await expect(
      service.create({ bankEntryId: "be-1", transactionId: "tx-1" }, orgScope(ASSO_A)),
    ).rejects.toThrow(BadRequestException);
  });

  it("stamps the shared owner on the link row it writes", async () => {
    // The composite foreign keys (migration 0093) re-check this value against
    // both parents, so a link row without it cannot be inserted at all. This is
    // what turns the service-level rule into a database one.
    const written: Record<string, unknown>[] = [];
    const service = new ReconciliationsService(
      capturingDb(
        (q) =>
          q.sql.includes('"bank_entries"')
            ? askedOwner(q, "bank_entries") === ASSO_A
              ? [{ id: "be-1" }]
              : []
            : askedOwner(q, "transactions") === ASSO_A
              ? [{ id: "tx-1" }]
              : [],
        written,
      ),
    );

    await service.create({ bankEntryId: "be-1", transactionId: "tx-1" }, orgScope(ASSO_A));

    expect(written).toHaveLength(1);
    expect(written[0].ownerOrgId).toBe(ASSO_A);
  });

  it("will not un-reconcile a link on other books", async () => {
    // This path took a bare id until now: anyone who learned a reconciliation
    // id could unlink somebody else's matched line.
    const service = new ReconciliationsService(
      capturingDb((q) => (askedOwner(q, "reconciliations") === ASSO_A ? [{ id: "rec-1" }] : [])),
    );

    await expect(service.delete("rec-1", bdeScope(UMBRELLA))).rejects.toThrow(NotFoundException);
    await expect(service.delete("rec-1", orgScope(ASSO_A))).resolves.toBeUndefined();
  });

  /*
    There is no cash case here any more, and its absence is the point.

    This used to pin `delete` refusing a movement on other books. The caisse has
    no write surface left at all: create, update and delete went when the page
    became history, and `findById` went with them because nothing else called
    it. `list` is the only cash query a request can still reach, and
    `owner-scope.spec.ts` proves its predicate is written, which is the same
    guarantee one rung lower.

    Put the case back the day a cash write returns.
  */
});
