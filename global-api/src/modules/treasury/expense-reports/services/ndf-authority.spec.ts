import { describe, expect, it } from "vitest";
import { ForbiddenException, NotFoundException } from "@nestjs/common";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { ExpenseReportsService } from "./expense-reports.service";
import { AuthGroup, GrantLevel, type AuthenticatedUser } from "@common/auth/types";
import type { AcAccessService } from "@modules/ac-access/services/ac-access.service";
import type { OrganizationsService } from "@modules/organizations/services/organizations.service";

/**
 * Who decides an NDF, and who may see the claimant's IBAN.
 *
 * Both rules moved in the NDF fork, and both are reachable only through private
 * methods, so this drives them through the public surface the way a request
 * does. The IBAN one is the reason this file exists: it opens a PII path that
 * was deliberately closed, and the comment justifying the old closure was
 * rewritten in the same commit. A test is the only thing that will notice if
 * the clauses drift apart again.
 */

const UMBRELLA = "00000000-0000-4000-8000-00000000bde0";
const ASSO = "00000000-0000-4000-8000-0000000000a1";
const CLUB = "00000000-0000-4000-8000-0000000000c1";
const ENTITY = "00000000-0000-4000-8000-0000000000e1";

/** The NDF row, as `findById` would have returned it. */
function ndf(over: Partial<Record<string, unknown>> = {}) {
  return {
    id: "ndf-1",
    number: "NDF-0001",
    status: "SUBMITTED",
    reimbursed: false,
    submittedBy: "someone-else",
    submittedForOrgId: ASSO,
    ownerOrgId: ASSO,
    attachments: [],
    iban: null,
    ...over,
  };
}

function build(
  row: Record<string, unknown>,
  opts: { treasuryAccess?: boolean; books?: string; entityOrg?: string; acOrgs?: string[] } = {},
) {
  const service = Object.create(ExpenseReportsService.prototype) as ExpenseReportsService;
  Object.assign(service, {
    organizations: { umbrellaOrgId: () => Promise.resolve(UMBRELLA) } as OrganizationsService,
    acAccess: {
      canAccessTreasury: () => Promise.resolve(opts.treasuryAccess ?? true),
      orgsFor: () => Promise.resolve((opts.acOrgs ?? []).map((id) => ({ id }))),
    } as unknown as AcAccessService,
    // Answers exactly one query, the only one `create`/`update` make before the
    // rules under test: which org owns the spending entity the caller named.
    // Anything else throws, so a test that wanders into the database fails
    // instead of quietly reading this row as if it were its own.
    db: {
      select: (fields: Record<string, unknown>) => ({
        from: () => ({
          where: () => ({
            limit: () => {
              if (!("parentOrgId" in fields)) throw new Error("database reached");
              return Promise.resolve(opts.entityOrg ? [{ parentOrgId: opts.entityOrg }] : []);
            },
          }),
        }),
      }),
    },
    // Every decision path reads the row through findById first.
    findById: () => Promise.resolve(row),
    // Whose books a re-charge would land on. Real one needs the org catalogue;
    // an own property shadows the prototype method the same way a stub would.
    booksForOrg: () => Promise.resolve(opts.books ?? row.ownerOrgId),
  });
  return service;
}

const acting = (orgId: string, over: Partial<AuthenticatedUser> = {}): AuthenticatedUser =>
  ({
    sub: "person-1",
    group: AuthGroup.AC_ACCOUNT,
    orgId,
    isRoleAccount: false,
    fullAccess: false,
    grants: [],
    ...over,
  }) as AuthenticatedUser;

const treasurer = (): AuthenticatedUser =>
  ({
    sub: "bde-1",
    group: AuthGroup.BDE_STAFF,
    orgId: null,
    isRoleAccount: false,
    fullAccess: false,
    grants: [{ module: "treasury", level: GrantLevel.WRITE }],
  }) as AuthenticatedUser;

describe("who decides an NDF follows who pays it", () => {
  it("lets the association's treasurer decide an NDF it reimburses", async () => {
    const service = build(ndf());
    // Reaches the status check, which means the authority check passed. It
    // cannot go further without a database.
    await expect(service.approve("ndf-1", acting(ASSO))).rejects.not.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it("refuses the BDE treasurer an NDF the association pays itself", async () => {
    // Not merely an overstep: approving posts the expense into the BDE's ledger
    // for money the BDE never pays, which is a wrong number in the BDE's books.
    const service = build(ndf());
    await expect(service.approve("ndf-1", treasurer())).rejects.toThrow(ForbiddenException);
  });

  it("refuses a club its own NDFs, which the BDE reimburses", async () => {
    // A club's money is on the BDE's books, so the BDE decides. This is the
    // case the route-level pin was added for, restated where the rule now lives.
    const service = build(ndf({ submittedForOrgId: CLUB, ownerOrgId: UMBRELLA }));
    await expect(service.approve("ndf-1", acting(CLUB))).rejects.toThrow(ForbiddenException);
  });

  it("refuses an association without the treasury toggle", async () => {
    const service = build(ndf(), { treasuryAccess: false });
    await expect(service.approve("ndf-1", acting(ASSO))).rejects.toThrow(ForbiddenException);
  });

  it("refuses one association reaching into another's", async () => {
    const service = build(ndf());
    await expect(service.approve("ndf-1", acting(CLUB))).rejects.toThrow(ForbiddenException);
  });
});

describe("who may see the claimant's IBAN", () => {
  const withIban = (over = {}) => ndf({ iban: "encrypted", ...over });

  it("opens it to the treasurer of the association that pays", async () => {
    const service = build(withIban());
    // Past the gate: it fails later, decrypting a fake ciphertext with no
    // CryptoService, which is exactly as far as a unit test can carry it.
    await expect(service.revealIban("ndf-1", acting(ASSO))).rejects.not.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it("keeps it from a club, which never pays anybody", async () => {
    // The BDE reimburses a club's members, so nobody at the club is the payer
    // and nobody there needs a claimant's bank details.
    const service = build(withIban({ submittedForOrgId: CLUB, ownerOrgId: UMBRELLA }));
    await expect(service.revealIban("ndf-1", acting(CLUB))).rejects.toThrow(ForbiddenException);
  });

  it("keeps it from an association member without the treasury toggle", async () => {
    const service = build(withIban(), { treasuryAccess: false });
    await expect(service.revealIban("ndf-1", acting(ASSO))).rejects.toThrow(ForbiddenException);
  });

  it("keeps it from the legacy shared a&c-account login", async () => {
    // The load-bearing clause. The old comment closed this path because a
    // shared bureau credential made an IBAN "effectively published to a
    // rotating group"; that login still exists, and without `!isRoleAccount` it
    // walks straight back in through the new arm.
    const service = build(withIban());
    await expect(
      service.revealIban("ndf-1", acting(ASSO, { isRoleAccount: true })),
    ).rejects.toThrow(ForbiddenException);
  });
});

/**
 * Editing an NDF before it is paid. It is a decision path, not a read one: it
 * rewrites the amount and the beneficiary's IBAN, so it answers to
 * `assertMayDecide` exactly as approving does, and stops at APPROVED because
 * the ODR PDF and the mirrored expense are already rendered from those values.
 */
describe("correcting an NDF before paying it", () => {
  it("lets the association's treasurer edit an NDF it reimburses", async () => {
    const service = build(ndf());
    // Past the authority and status gates, into the database it has no access to.
    await expect(
      service.update("ndf-1", { title: "Corrigé" }, acting(ASSO)),
    ).rejects.not.toBeInstanceOf(ForbiddenException);
  });

  it("refuses the BDE treasurer an NDF the association pays itself", async () => {
    const service = build(ndf());
    await expect(service.update("ndf-1", { title: "Corrigé" }, treasurer())).rejects.toThrow(
      ForbiddenException,
    );
  });

  it("refuses the claimant their own submitted NDF", async () => {
    // The whole point of submitting is that the amount stops being yours to move.
    // `assertCanSee` lets the author read it; deciding is a different question.
    const service = build(ndf({ submittedBy: "author-1", ownerOrgId: UMBRELLA }));
    const author = { ...treasurer(), sub: "author-1", grants: [] } as AuthenticatedUser;
    await expect(service.update("ndf-1", { amount: 999 }, author)).rejects.toThrow(
      ForbiddenException,
    );
  });

  it("refuses an NDF already approved", async () => {
    const service = build(ndf({ status: "APPROVED" }));
    await expect(service.update("ndf-1", { amount: 10 }, acting(ASSO))).rejects.toThrow(/en revue/);
  });

  it("refuses a re-charge that would move it onto another entity's books", async () => {
    // `number` is a per-owner sequence, so an owner change collides with a
    // number over there or leaves a hole here.
    const service = build(ndf({ submittedForOrgId: CLUB, ownerOrgId: UMBRELLA }), {
      books: ASSO,
      entityOrg: ASSO,
    });
    await expect(
      service.update("ndf-1", { spendingEntityId: ENTITY }, treasurer()),
    ).rejects.toThrow(/mêmes comptes/);
  });

  it("allows a re-charge that stays on the same books", async () => {
    const service = build(ndf({ submittedForOrgId: CLUB, ownerOrgId: UMBRELLA }), {
      books: UMBRELLA,
      entityOrg: UMBRELLA,
    });
    await expect(
      service.update("ndf-1", { spendingEntityId: ENTITY }, treasurer()),
    ).rejects.not.toBeInstanceOf(ForbiddenException);
  });

  it("lets the treasurer re-impute onto a line of an org they are not in", async () => {
    // "The wrong club was charged" is exactly the correction the field exists
    // for, so update() deliberately skips the chargeable-orgs check that
    // create() applies. assertMayDecide is the gate here.
    const service = build(ndf({ submittedForOrgId: UMBRELLA, ownerOrgId: UMBRELLA }), {
      books: UMBRELLA,
      entityOrg: CLUB,
      acOrgs: [],
    });
    await expect(
      service.update("ndf-1", { spendingEntityId: ENTITY }, treasurer()),
    ).rejects.not.toBeInstanceOf(ForbiddenException);
  });
});

describe("NDF submission — which lines a person may charge", () => {
  const submitter = (over: Partial<AuthenticatedUser> = {}): AuthenticatedUser =>
    ({
      sub: "person-1",
      group: AuthGroup.AC_ACCOUNT,
      orgId: CLUB,
      groups: [],
      isRoleAccount: false,
      fullAccess: false,
      grants: [],
      ...over,
    }) as AuthenticatedUser;

  const dto = { spendingEntityId: ENTITY } as never;

  it("refuses a line belonging to an org the person has no access to", async () => {
    const service = build(ndf(), { entityOrg: ASSO, acOrgs: [CLUB] });
    await expect(service.create(dto, [], submitter())).rejects.toThrow(/imputer/);
  });

  it("accepts a line of a second club the person also belongs to", async () => {
    // The point of the change: the acting space decides what you SEE, not what
    // you may be reimbursed for. Sitting in CLUB, charging ASSO's line.
    const service = build(ndf(), { entityOrg: ASSO, acOrgs: [CLUB, ASSO] });
    await expect(service.create(dto, [], submitter())).rejects.not.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it("gives BDE staff the umbrella's lines even while acting for a club", async () => {
    // SessionGuard has rewritten group to AC_ACCOUNT and zeroed grants, so only
    // the raw Authentik groups still say this person is BDE staff.
    const service = build(ndf(), { entityOrg: UMBRELLA, acOrgs: [CLUB] });
    await expect(
      service.create(dto, [], submitter({ groups: ["bde"] })),
    ).rejects.not.toBeInstanceOf(ForbiddenException);
  });

  it("refuses the umbrella's lines to a club member who is not BDE staff", async () => {
    const service = build(ndf(), { entityOrg: UMBRELLA, acOrgs: [CLUB] });
    await expect(service.create(dto, [], submitter())).rejects.toThrow(/imputer/);
  });
});

/**
 * Who sees which NDFs.
 *
 * A PERSON acting for an A&C carries the AC_ACCOUNT group the legacy shared
 * login has, and used to inherit its view: every NDF charged to the org, home
 * addresses included, on the personal "Mes NDF" page too. The org's NDFs open
 * with the treasury toggle now, never with dashboard access alone.
 */
const dialect = new PgDialect();

/** Records each compiled `where`; the NDF row answers the one lookup on `expense_reports`. */
function seeing(row: Record<string, unknown>, treasuryAccess: boolean) {
  const wheres: string[] = [];
  let last = "";
  const chain: unknown = new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === "then") {
          return (resolve: (v: unknown) => unknown) =>
            resolve(last.includes('"expense_reports"."id" = ') ? [row] : []);
        }
        return (...args: unknown[]) => {
          if (prop === "where" && args[0]) {
            last = dialect.sqlToQuery(args[0] as SQL).sql;
            wheres.push(last);
          }
          return chain;
        };
      },
    },
  );
  const service = build(row, { treasuryAccess });
  Object.assign(service, { db: chain });
  return { service, wheres };
}

const listed = async (user: AuthenticatedUser, scope?: "mine", treasuryAccess = false) => {
  const { service, wheres } = seeing(ndf(), treasuryAccess);
  await service.list({ scope } as never, user);
  return wheres[0];
};

describe("who sees an A&C's NDFs", () => {
  it("shows a member without the treasury toggle only what they filed", async () => {
    const where = await listed(acting(CLUB));
    expect(where).toContain('"submitted_by"');
    expect(where).not.toContain('"submitted_for_org_id"');
  });

  it("shows the org's treasury every NDF charged to the org", async () => {
    expect(await listed(acting(CLUB), undefined, true)).toContain('"submitted_for_org_id"');
  });

  it('keeps "Mes NDF" personal even for the org\'s treasury', async () => {
    const where = await listed(acting(CLUB), "mine", true);
    expect(where).toContain('"submitted_by"');
    expect(where).not.toContain('"submitted_for_org_id"');
  });

  const club = ndf({ submittedForOrgId: CLUB, ownerOrgId: UMBRELLA });
  const PAST_GATE = new NotFoundException("Justificatif introuvable");
  // Past the gate means reaching the attachment lookup, which the double
  // answers with nothing. Matched on its own message, so the NDF lookup
  // failing cannot pass for it.
  const open = (user: AuthenticatedUser, row = club, treasuryAccess = false) =>
    seeing(row, treasuryAccess).service.attachmentForDownload("ndf-1", "att-1", user);

  it("refuses another member's NDF to a member without the treasury toggle", async () => {
    await expect(open(acting(CLUB))).rejects.toThrow(ForbiddenException);
  });

  it("opens another member's NDF to the org's treasury", async () => {
    await expect(open(acting(CLUB), club, true)).rejects.toThrow(PAST_GATE);
  });

  it("always opens your own NDF", async () => {
    await expect(open(acting(CLUB), ndf({ ...club, submittedBy: "person-1" }))).rejects.toThrow(
      PAST_GATE,
    );
  });

  it("opens the org's NDFs to the legacy shared login, which is the org", async () => {
    await expect(open(acting(CLUB, { isRoleAccount: true }))).rejects.toThrow(PAST_GATE);
  });
});

describe("who may see the claimant's home address on the detail", () => {
  const withAddress = (over = {}) =>
    ndf({ address: "12 rue des Glycines", postalCode: "59300", city: "Valenciennes", ...over });
  const clubNdf = withAddress({ submittedForOrgId: CLUB, ownerOrgId: UMBRELLA });
  const addressFor = async (row: Record<string, unknown>, user: AuthenticatedUser) =>
    (await build(row).findForViewer("ndf-1", user)).address;

  it("hides it from a club's treasury, which never pays anybody", async () => {
    const view = await build(clubNdf).findForViewer("ndf-1", acting(CLUB));
    expect([view.address, view.postalCode, view.city]).toEqual([null, null, null]);
  });

  it("shows it to the person who filed the NDF", async () => {
    expect(await addressFor({ ...clubNdf, submittedBy: "person-1" }, acting(CLUB))).toBe(
      "12 rue des Glycines",
    );
  });

  it("shows it to the treasurer of the association that pays", async () => {
    expect(await addressFor(withAddress(), acting(ASSO))).toBe("12 rue des Glycines");
  });

  it("shows it to the BDE treasurer, who pays a club's members", async () => {
    expect(await addressFor(clubNdf, treasurer())).toBe("12 rue des Glycines");
  });
});
