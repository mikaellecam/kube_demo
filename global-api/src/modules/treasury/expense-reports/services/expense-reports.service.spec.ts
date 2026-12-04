import { describe, expect, it } from "vitest";
import { BadRequestException, ForbiddenException } from "@nestjs/common";
import { ExpenseReportsService, NDF_BLOCKED_DEFAULT_MESSAGE } from "./expense-reports.service";
import type { AppSettingsService } from "@modules/settings/services/app-settings.service";
import type { NdfSettingsDto } from "@modules/settings/dto/app-settings.dto";
import type { Database } from "@common/database/database.module";
import type { CreateExpenseReportDto } from "../dto/expense-report.dto";
import { AuthGroup, type AuthenticatedUser } from "@common/auth/types";

const UMBRELLA_ID = "11111111-1111-4111-8111-111111111111";
const ENTITY_ID = "22222222-2222-4222-8222-222222222222";

/**
 * The submission kill-switch and the justificatif rule. Both must reject
 * BEFORE anything is written, so the only thing this `db` can do is answer the
 * one lookup that now precedes them: reading the spending entity's parent org,
 * which is what tells the switch whose queue it is guarding. Every other
 * access, an insert above all, throws.
 *
 * It used to touch the database not at all. That stopped being possible when
 * the charged org moved onto the entity: an NDF can no longer be routed
 * without looking at the line it names. "Nothing is written" is the property
 * that mattered and it still holds.
 */
const db = new Proxy(
  {
    select: () => ({
      from: () => ({
        where: () =>
          new Proxy(
            { limit: () => Promise.resolve([{ parentOrgId: UMBRELLA_ID }]) },
            {
              get(target: Record<string, unknown>, prop: string) {
                if (prop in target) return target[prop];
                throw new Error("database reached");
              },
            },
          ),
      }),
    }),
  },
  {
    get(target: Record<string, unknown>, prop: string) {
      if (prop in target) return target[prop];
      throw new Error("database reached");
    },
  },
) as unknown as Database;

const serviceWith = (ndf: NdfSettingsDto) =>
  new ExpenseReportsService(
    db,
    // Every collaborator below is unreachable while submission is closed; the
    // open-submission case proves that by dying on the inert `db` instead.
    ...(Array(7).fill(undefined) as [never, never, never, never, never, never, never]),
    { getNdfSettings: () => Promise.resolve(ndf) } as unknown as AppSettingsService,
    // organizations: reached only to learn whose queue the switch guards.
    { umbrellaOrgId: () => Promise.resolve(UMBRELLA_ID) } as never,
    // spendingEntities: only the picker endpoint reaches it.
    undefined as never,
    // acAccess: this user is BDE staff, so their one chargeable org is the
    // umbrella and the A&C lookup comes back empty.
    { orgsFor: () => Promise.resolve([]) } as never,
    undefined as never, // students: only the on-behalf path reaches it
  );

const DTO = {
  title: "Achats fournitures",
  amount: 42.5,
  claimantFirstName: "A",
  claimantLastName: "B",
  address: "1 rue X",
  postalCode: "59300",
  city: "Valenciennes",
  iban: "FR7630006000011234567890189",
  spendingEntityId: ENTITY_ID,
} as CreateExpenseReportDto;

// BDE staff, so `chargeableOrgIds` resolves to the umbrella without touching
// ac_access, which is what lets the entity above pass the ownership check.
const USER = {
  sub: "user-1",
  group: AuthGroup.BDE_STAFF,
  groups: ["bde"],
  isRoleAccount: false,
} as AuthenticatedUser;

const FILE = { originalname: "ticket.pdf" } as Express.Multer.File;

const create = (ndf: NdfSettingsDto, attachments: Express.Multer.File[] = [FILE]) =>
  serviceWith(ndf).create(DTO, attachments, USER);

describe("ExpenseReportsService — submission kill-switch", () => {
  it("refuses a create while submission is closed, before writing anything", async () => {
    await expect(create({ blocked: true, message: null, url: null })).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it("falls back to the default notice when the BDE wrote none", async () => {
    await expect(create({ blocked: true, message: null, url: null })).rejects.toThrow(
      NDF_BLOCKED_DEFAULT_MESSAGE,
    );
  });

  it("returns the BDE's own notice and link as the API error", async () => {
    // The dashboard renders the same two strings, so a caller hitting the API
    // directly is told exactly where to go instead.
    await expect(
      create({
        blocked: true,
        message: "Passe par le formulaire Google pour la rentrée.",
        url: "https://xyz.com/ndf",
      }),
    ).rejects.toThrow("Passe par le formulaire Google pour la rentrée. https://xyz.com/ndf");
  });

  it("lets a create through when submission is open", async () => {
    // Reaching the inert db proves the guard did not fire: a passing gate is
    // otherwise indistinguishable from a missing one.
    await expect(create({ blocked: false, message: "ignoré", url: null })).rejects.toThrow(
      /database reached/,
    );
  });

  it("refuses a create with no justificatif, and does so before writing", async () => {
    // Without a receipt there is nothing for the treasurer to check the amount
    // against, so this is a submission rule and not a UI nicety.
    await expect(create({ blocked: false, message: null, url: null }, [])).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it("refuses a create carrying more than five justificatifs", async () => {
    await expect(
      create(
        { blocked: false, message: null, url: null },
        Array(6).fill(FILE) as Express.Multer.File[],
      ),
    ).rejects.toThrow(/Maximum 5/);
  });
});

/**
 * The "mémoriser ces coordonnées" checkbox.
 *
 * Writing someone's IBAN into their profile because they filed an NDF is the
 * kind of default that is only defensible while it is refusable, so the refusal
 * is worth a test of its own: an omitted flag must still save (clients that
 * predate the field), and an explicit `false` must not.
 */
const writableDb = {
  select: () => ({
    from: () => ({
      where: () => ({
        // resolveTargetOrg
        limit: () => Promise.resolve([{ parentOrgId: UMBRELLA_ID }]),
        // nextNumber: no NDF yet, so this one starts at NDF-0001
        orderBy: () => ({ limit: () => Promise.resolve([]) }),
      }),
    }),
  }),
  insert: () => ({
    // The NDF row awaits `.returning()`, the attachment rows await the values()
    // call itself, so this has to be both.
    values: () =>
      Object.assign(Promise.resolve(undefined), {
        returning: () => Promise.resolve([{ id: "ndf-1", iban: "enc:FR76" }]),
      }),
  }),
} as unknown as Database;

const createSaving = async (dto: CreateExpenseReportDto, user: AuthenticatedUser = USER) => {
  const upserts: unknown[] = [];
  const service = new ExpenseReportsService(
    writableDb,
    {
      saveFile: () =>
        Promise.resolve({
          originalName: "t.pdf",
          mimeType: "application/pdf",
          relativePath: "ndf/1/t.pdf",
        }),
    } as never,
    undefined as never, // pdf
    undefined as never, // events
    undefined as never, // transactions
    undefined as never, // bdeInfo
    {
      encrypt: (v: string) => `enc:${v}`,
      decrypt: (v: string) => v.replace("enc:", ""),
      maskIban: (v: string) => v,
    } as never,
    {
      upsert: (userId: string, input: unknown) => (
        upserts.push({ userId, input }),
        Promise.resolve()
      ),
    } as never,
    {
      getNdfSettings: () => Promise.resolve({ blocked: false, message: null, url: null }),
    } as never,
    { umbrellaOrgId: () => Promise.resolve(UMBRELLA_ID) } as never,
    undefined as never, // spendingEntities
    { orgsFor: () => Promise.resolve([]) } as never,
    undefined as never, // students: only the on-behalf path reaches it
  );
  await service.create(dto, [FILE], user);
  return upserts;
};

describe("ExpenseReportsService — remembering reimbursement details", () => {
  it("saves the details when the flag is absent", async () => {
    expect(await createSaving(DTO)).toHaveLength(1);
  });

  it("saves the details when the box is ticked", async () => {
    expect(await createSaving({ ...DTO, saveProfile: true })).toHaveLength(1);
  });

  it("does not touch the profile when the box is unticked", async () => {
    expect(await createSaving({ ...DTO, saveProfile: false })).toHaveLength(0);
  });

  it("never saves a profile for an A&C service account, ticked or not", async () => {
    // A role account submits for many different people, so there is no "their
    // own" IBAN to remember.
    const acUser = {
      ...USER,
      group: AuthGroup.AC_ACCOUNT,
      isRoleAccount: true,
      orgId: UMBRELLA_ID,
    } as AuthenticatedUser;
    expect(await createSaving({ ...DTO, saveProfile: true }, acUser)).toHaveLength(0);
  });

  it("saves the details of a person acting for an A&C", async () => {
    // Acting for an A&C swaps the session's group to AC_ACCOUNT, but the person
    // is still filing for themselves, so the box has to work for them.
    const acting = {
      ...USER,
      group: AuthGroup.AC_ACCOUNT,
      isRoleAccount: false,
      orgId: UMBRELLA_ID,
    } as AuthenticatedUser;
    expect(await createSaving({ ...DTO, saveProfile: true }, acting)).toHaveLength(1);
  });
});

describe("ExpenseReportsService — archiving", () => {
  // `db` only answers the archive write; findById is stubbed to the row under test.
  const archiving = (row: { status: string; reimbursed: boolean }) => {
    let written: unknown;
    const writeDb = {
      update: () => ({
        set: (values: unknown) => {
          written = values;
          return { where: () => ({ returning: () => Promise.resolve([{ iban: null }]) }) };
        },
      }),
    } as unknown as Database;
    // No collaborator is reached: the guard needs only the row, the write only `db`.
    const Service = ExpenseReportsService as unknown as new (db: Database) => ExpenseReportsService;
    const service = new Service(writeDb);
    (service as unknown as { findById: () => Promise<unknown> }).findById = () =>
      Promise.resolve(row);
    return { service, written: () => written };
  };

  it.each([
    ["awaiting a decision", { status: "SUBMITTED", reimbursed: false }],
    ["approved but still owed", { status: "APPROVED", reimbursed: false }],
  ])("refuses to archive an NDF %s, before writing", async (_, row) => {
    const { service, written } = archiving(row);
    await expect(service.setArchived("id", true, USER)).rejects.toBeInstanceOf(BadRequestException);
    expect(written()).toBeUndefined();
  });

  it.each([
    ["refused", { status: "REJECTED", reimbursed: false }],
    ["paid", { status: "APPROVED", reimbursed: true }],
  ])("archives an NDF that is %s", async (_, row) => {
    const { service, written } = archiving(row);
    await service.setArchived("id", true, USER);
    expect((written() as { archivedAt: unknown }).archivedAt).toBeInstanceOf(Date);
  });

  it("unarchives whatever the status", async () => {
    const { service, written } = archiving({ status: "SUBMITTED", reimbursed: false });
    await service.setArchived("id", false, USER);
    expect((written() as { archivedAt: unknown }).archivedAt).toBeNull();
  });
});

/**
 * The treasurer filing for someone else (GENERAL-119). Submission is CLOSED in
 * every case here: transcribing the claims collected elsewhere is what this
 * path is for, so the switch must not stop it.
 */
describe("ExpenseReportsService — filing for someone else", () => {
  const STAFF_LOGIN = { userId: "login-staff", kind: "STAFF" };
  const STUDENT_LOGIN = { userId: "login-student", kind: "STUDENT" };

  const fileFor = async (logins: { userId: string; kind: string }[], orgType = "BDE") => {
    const inserted: Record<string, unknown>[] = [];
    const upserts: unknown[] = [];
    const db = {
      select: () => ({
        from: () => ({
          where: () => ({
            // entityParentOrg, then booksForOrg's org-type read
            limit: () => Promise.resolve([{ parentOrgId: "org-1", type: orgType }]),
            orderBy: () => ({ limit: () => Promise.resolve([]) }),
          }),
        }),
      }),
      insert: () => ({
        values: (v: Record<string, unknown>) => (
          inserted.push(v),
          Object.assign(Promise.resolve(undefined), {
            returning: () => Promise.resolve([{ id: "ndf-1", iban: "enc:FR76" }]),
          })
        ),
      }),
    } as unknown as Database;
    const service = new ExpenseReportsService(
      db,
      {
        saveFile: () =>
          Promise.resolve({
            originalName: "t.pdf",
            mimeType: "application/pdf",
            relativePath: "x",
          }),
      } as never,
      undefined as never, // pdf
      undefined as never, // events
      undefined as never, // transactions
      undefined as never, // bdeInfo
      {
        encrypt: (v: string) => `enc:${v}`,
        decrypt: (v: string) => v.replace("enc:", ""),
        maskIban: (v: string) => v,
      } as never,
      { upsert: (...a: unknown[]) => (upserts.push(a), Promise.resolve()) } as never,
      {
        getNdfSettings: () => Promise.resolve({ blocked: true, message: null, url: null }),
      } as never,
      { umbrellaOrgId: () => Promise.resolve(UMBRELLA_ID) } as never,
      undefined as never, // spendingEntities
      undefined as never, // acAccess
      { identitiesOf: () => Promise.resolve(logins) } as never,
    );
    const { saveProfile: _, ...dto } = DTO;
    void _;
    await service.createOnBehalf({ ...dto, beneficiaryStudentId: "student-1" }, [FILE]);
    return { ndf: inserted[0], upserts };
  };

  it("files under the beneficiary's dashboard login, through a closed switch", async () => {
    const { ndf } = await fileFor([STUDENT_LOGIN, STAFF_LOGIN]);
    expect(ndf.submittedBy).toBe("login-staff");
    expect(ndf.submittedForOrgId).toBe("org-1");
  });

  it("falls back to their most recent login when none is STAFF", async () => {
    const { ndf } = await fileFor([{ userId: "old", kind: "STUDENT" }, STUDENT_LOGIN]);
    expect(ndf.submittedBy).toBe("login-student");
  });

  it("never writes the coordinates into anybody's profile", async () => {
    expect((await fileFor([STAFF_LOGIN])).upserts).toHaveLength(0);
  });

  it("refuses a person nobody can sign in as", async () => {
    await expect(fileFor([])).rejects.toThrow(/pas de compte/);
  });

  it("refuses a line an association pays out of its own books", async () => {
    await expect(fileFor([STAFF_LOGIN], "ASSOCIATION")).rejects.toThrow(/association/);
  });
});
