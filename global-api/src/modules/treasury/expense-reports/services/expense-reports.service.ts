import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { and, desc, eq, inArray, isNotNull, isNull, sql, type SQL } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import {
  expenseReports,
  expenseReportAttachments,
  reimbursementOrders,
  type ExpenseReport,
  type ExpenseReportAttachment,
  type ReimbursementOrder,
} from "../entities/expense-report.schema";
import { organizations } from "@modules/organizations/entities/organization.schema";
import { spendingEntities } from "@modules/organizations/entities/spending-entity.schema";
import { FilesService } from "@common/files/files.service";
import { PdfService } from "@common/pdf/pdf.service";
import {
  TREASURY_EXPENSE_REPORT_APPROVED,
  TREASURY_EXPENSE_REPORT_REIMBURSED,
  type ExpenseReportApprovedPayload,
  type ExpenseReportReimbursedPayload,
} from "@common/events/treasury.events";
import {
  CreateExpenseReportDto,
  CreateExpenseReportOnBehalfDto,
  ExpenseReportQueryDto,
  ExpenseReportStatus,
  RejectExpenseReportDto,
  UpdateExpenseReportDto,
  UpdateNdfSettingsDto,
} from "../dto/expense-report.dto";
import {
  hasFullAccess,
  isBdeStaffUnderneath,
  AuthGroup,
  GrantLevel,
  userHasGrant,
  type AuthenticatedUser,
} from "@common/auth/types";
import type { PaginatedResult } from "@common/dto/pagination.dto";
import { TransactionsService } from "@modules/treasury/transactions/services/transactions.service";
import { BdeInfoService } from "@modules/organizations/services/bde-info.service";
import { transactions as transactionsTable } from "@modules/treasury/transactions/entities/transaction.schema";
import {
  bankEntries,
  reconciliations,
} from "@modules/treasury/bank-entries/entities/bank-entry.schema";
import { CryptoService } from "@common/crypto/crypto.service";
import { ReimbursementProfilesService } from "@modules/reimbursement-profiles/services/reimbursement-profiles.service";
import { AppSettingsService } from "@modules/settings/services/app-settings.service";
import { OrganizationsService } from "@modules/organizations/services/organizations.service";
import {
  SpendingEntitiesService,
  type SpendingEntityWithParent,
} from "@modules/organizations/services/spending-entities.service";
import { AcAccessService } from "@modules/ac-access/services/ac-access.service";
import { StudentsService } from "@modules/students/services/students.service";
import { bdeScope, orgScope, ownBooks, type TreasuryScope } from "@modules/treasury/scope";
import type { NdfSettingsDto } from "@modules/settings/dto/app-settings.dto";

/**
 * Shown when the BDE closed submission without writing its own notice. Kept
 * server-side so the API error says the same thing the dashboard renders.
 */
export const NDF_BLOCKED_DEFAULT_MESSAGE =
  "La soumission des notes de frais sur le site est temporairement bloquée.";

export interface ExpenseReportLinkedTransaction {
  id: string;
  date: string;
  label: string;
  amount: string;
  verified: boolean;
}

export interface ExpenseReportLinkedBankEntry {
  id: string;
  date: string;
  label: string;
  amount: string;
}

export interface ExpenseReportWithAttachments extends ExpenseReport {
  attachments: ExpenseReportAttachment[];
  reimbursementOrder: ReimbursementOrder | null;
  chargedOrgName: string | null;
  linkedTransaction: ExpenseReportLinkedTransaction | null;
  linkedBankEntries: ExpenseReportLinkedBankEntry[];
}

/** The postal address is null for a viewer who may not see bank details. */
export type ExpenseReportDetailView = Omit<
  ExpenseReportWithAttachments,
  "address" | "postalCode" | "city"
> & { address: string | null; postalCode: string | null; city: string | null };

/**
 * Slim row for the list/queue views. Deliberately omits PII the table never
 * shows (iban, address, postalCode, city) so it never leaves the DB in list
 * responses. Detail (findById) is the only read path that surfaces them.
 */
export type ExpenseReportListItem = Pick<
  ExpenseReport,
  | "id"
  | "number"
  | "title"
  | "amount"
  | "status"
  | "reimbursed"
  | "claimantFirstName"
  | "claimantLastName"
  | "submittedBy"
  | "submittedForOrgId"
  // Who PAYS, as distinct from who is charged. The A&C queue needs it to tell
  // the NDFs it decides from the ones the BDE reimburses, so it can disable the
  // buttons rather than let the click become a 403.
  | "ownerOrgId"
  | "reviewedAt"
  | "reimbursedAt"
  | "archivedAt"
  | "createdAt"
> & {
  /**
   * The imputation, denormalised for the queue. This is the whole reason the
   * treasurer can triage the list at all: "who and how much" without "what for"
   * meant opening every row.
   */
  spendingEntityName: string | null;
  spendingEntityOrgName: string | null;
};

/** NDF pressure on one org, for the A&C overview. */
export interface ExpenseReportOrgCounts {
  pending: number;
  approvedTotal: string;
}

@Injectable()
export class ExpenseReportsService {
  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly files: FilesService,
    private readonly pdf: PdfService,
    private readonly events: EventEmitter2,
    private readonly transactions: TransactionsService,
    private readonly bdeInfo: BdeInfoService,
    private readonly crypto: CryptoService,
    private readonly profiles: ReimbursementProfilesService,
    private readonly settings: AppSettingsService,
    private readonly organizations: OrganizationsService,
    private readonly spendingEntitiesService: SpendingEntitiesService,
    private readonly acAccess: AcAccessService,
    private readonly students: StudentsService,
  ) {}

  /**
   * WHOSE BOOKS reimburse an NDF charged to `orgId`.
   *
   * An association pays its own members out of its own account; everyone else,
   * clubs included, is reimbursed by the BDE. This is the one place that fork
   * is decided, and the result is stamped on the row at submission so it cannot
   * drift later if the org's type were ever corrected.
   */
  private async booksForOrg(orgId: string | null): Promise<TreasuryScope> {
    const umbrellaOrgId = await this.organizations.umbrellaOrgId();
    // The overwhelmingly common case, and worth short-circuiting: the BDE pays.
    if (!orgId || orgId === umbrellaOrgId) return bdeScope(umbrellaOrgId);
    {
      const [org] = await this.db
        .select({ type: organizations.type })
        .from(organizations)
        .where(and(eq(organizations.id, orgId), isNull(organizations.deletedAt)))
        .limit(1);
      if (org && ownBooks(org.type)) return orgScope(orgId);
    }
    return bdeScope(umbrellaOrgId);
  }

  async list(
    query: ExpenseReportQueryDto,
    user: AuthenticatedUser,
  ): Promise<PaginatedResult<ExpenseReportListItem>> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 50;

    const conditions: SQL[] = [isNull(expenseReports.deletedAt)];
    if (query.status) conditions.push(eq(expenseReports.status, query.status));
    if (query.reimbursed !== undefined) {
      conditions.push(eq(expenseReports.reimbursed, query.reimbursed));
    }
    if (query.archived !== undefined) {
      conditions.push(
        query.archived ? isNotNull(expenseReports.archivedAt) : isNull(expenseReports.archivedAt),
      );
    }

    // The all-member view is the treasurer's review queue: treasury-WRITE
    // holders (and BDI via bypass) only. A&C service accounts are always
    // org-scoped, even if they happen to hold a treasury grant.
    const wantAll =
      query.scope === "all" &&
      user.group !== AuthGroup.AC_ACCOUNT &&
      userHasGrant(user, "treasury", GrantLevel.WRITE);

    if (!wantAll) {
      // "mine" is what I filed, whatever space I am acting for: "Mes NDF" is
      // personal. Without a scope, an A&C's treasury sees what is charged to it.
      const orgId = query.scope === "mine" ? null : await this.orgNdfScope(user);
      conditions.push(
        orgId
          ? eq(expenseReports.submittedForOrgId, orgId)
          : eq(expenseReports.submittedBy, user.sub),
      );
    }
    const where = and(...conditions);

    const [rows, totalRows] = await Promise.all([
      this.db
        .select({
          id: expenseReports.id,
          number: expenseReports.number,
          title: expenseReports.title,
          amount: expenseReports.amount,
          status: expenseReports.status,
          reimbursed: expenseReports.reimbursed,
          claimantFirstName: expenseReports.claimantFirstName,
          claimantLastName: expenseReports.claimantLastName,
          submittedBy: expenseReports.submittedBy,
          submittedForOrgId: expenseReports.submittedForOrgId,
          ownerOrgId: expenseReports.ownerOrgId,
          reviewedAt: expenseReports.reviewedAt,
          reimbursedAt: expenseReports.reimbursedAt,
          archivedAt: expenseReports.archivedAt,
          createdAt: expenseReports.createdAt,
          spendingEntityName: spendingEntities.name,
          spendingEntityOrgName: organizations.name,
        })
        .from(expenseReports)
        // No `deleted_at IS NULL` on either join: an archived line must still
        // label the NDF that used it, or last year's queue goes blank the day a
        // club is wound up.
        .leftJoin(spendingEntities, eq(spendingEntities.id, expenseReports.spendingEntityId))
        .leftJoin(organizations, eq(organizations.id, spendingEntities.parentOrgId))
        .where(where)
        .orderBy(desc(expenseReports.createdAt))
        .limit(limit)
        .offset((page - 1) * limit),
      this.db
        .select({ count: sql<number>`count(*)::int` })
        .from(expenseReports)
        .where(where),
    ]);

    const total = totalRows[0]?.count ?? 0;
    return {
      data: rows,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 1,
    };
  }

  /**
   * Who may see one NDF, and therefore its attachments and ODR:
   *  - treasury-WRITE holders (and BDI via bypass) see every NDF — they need the
   *    full detail (incl. address/IBAN) to process reimbursements;
   *  - an A&C account sees only NDFs charged to its own org;
   *  - the claimant always sees their own.
   * Shared by `findById` and the attachment download so the two can't drift —
   * an attachment must never be reachable by someone who can't see the NDF.
   */
  /**
   * NDFs charged to each org, batched: how many await the treasurer now, and how
   * much was approved inside the mandate window.
   */
  async countsByOrg(
    orgIds: string[],
    window: { from: string; to: string },
  ): Promise<Map<string, ExpenseReportOrgCounts>> {
    const map = new Map<string, ExpenseReportOrgCounts>();
    if (orgIds.length === 0) return map;
    const rows = await this.db
      .select({
        orgId: expenseReports.submittedForOrgId,
        pending: sql<number>`count(*) filter (where ${expenseReports.status} = 'SUBMITTED')::int`,
        approvedTotal: sql<string>`coalesce(sum(${expenseReports.amount}) filter (
          where ${expenseReports.status} = 'APPROVED'
            and ${expenseReports.createdAt} >= ${window.from}::date
            and ${expenseReports.createdAt} < (${window.to}::date + 1)
        ), 0)`,
      })
      .from(expenseReports)
      .where(
        and(isNull(expenseReports.deletedAt), inArray(expenseReports.submittedForOrgId, orgIds)),
      )
      .groupBy(expenseReports.submittedForOrgId);
    for (const row of rows) {
      if (!row.orgId) continue;
      map.set(row.orgId, {
        pending: row.pending,
        approvedTotal: Number(row.approvedTotal).toFixed(2),
      });
    }
    return map;
  }

  /**
   * The A&C whose charged NDFs this caller sees, or null when they see only
   * their own.
   *
   * The legacy shared login IS the org, so it sees them all. A PERSON acting
   * for an A&C carries the same AC_ACCOUNT group but is one member among many,
   * and the org's NDFs carry other members' names, amounts and home addresses.
   * So for a person they open with the treasury toggle (or the officer role
   * that implies it), never with dashboard access alone.
   */
  private async orgNdfScope(user: AuthenticatedUser): Promise<string | null> {
    if (user.group !== AuthGroup.AC_ACCOUNT || !user.orgId) return null;
    if (user.isRoleAccount || hasFullAccess(user)) return user.orgId;
    return (await this.acAccess.canAccessTreasury(user)) ? user.orgId : null;
  }

  private async assertCanSee(
    row: { submittedForOrgId: string | null; submittedBy: string },
    user: AuthenticatedUser,
  ): Promise<void> {
    if (row.submittedBy === user.sub) return;
    if (user.group !== AuthGroup.AC_ACCOUNT && userHasGrant(user, "treasury", GrantLevel.WRITE)) {
      return;
    }
    const orgId = await this.orgNdfScope(user);
    if (orgId !== null && row.submittedForOrgId === orgId) return;
    throw new ForbiddenException();
  }

  /**
   * Who may see the UNMASKED bank details — the decrypted IBAN and the
   * claimant's home address. Strictly narrower than `assertCanSee`, which
   * admits the charged org's treasury so it can review what it is billed: that is right
   * for the list, the masked detail and the justificatifs, and too much for an
   * IBAN. IBAN + full name + address is enough to originate a SEPA debit.
   *
   * Three arms, and the third is new.
   *
   * It used to be two, and the reason given for excluding A&C accounts entirely
   * was that "the credential is shared across a bureau and handed over at every
   * mandate change, so an IBAN reachable through it is effectively published to
   * a rotating group". That premise is gone: `ac_access` replaced the shared
   * login, so a request now carries a named person's `sub` and the audit log
   * records who looked.
   *
   * What replaces it is narrower than the old blanket ban would suggest, and
   * every clause earns its place:
   *
   *   !isRoleAccount   the legacy shared `a&c-account` login still exists and is
   *                    exactly the credential the old comment was written about.
   *                    Without this clause it walks straight back in.
   *   own books        a club never pays anybody: the BDE reimburses, so the
   *                    BDE's treasurer needs the IBAN and the club does not.
   *   same org         the charged org, taken from the session as everywhere.
   *   treasury write   the per-person level its own officers hand out, not
   *                    merely having dashboard access.
   *
   * Applied to BOTH the `/iban` reveal and the ODR PDF, which renders the same
   * IBAN in full — gating one without the other leaves the data one route away.
   * The postal address on the detail view follows the same rule, through
   * `findForViewer`: a club's treasury reviews what it is billed but never pays,
   * so a member's home address is none of its business either.
   */
  private async canSeeBankDetails(
    row: { submittedBy: string; submittedForOrgId: string | null; ownerOrgId: string },
    user: AuthenticatedUser,
  ): Promise<boolean> {
    return (
      (user.group !== AuthGroup.AC_ACCOUNT && userHasGrant(user, "treasury", GrantLevel.WRITE)) ||
      row.submittedBy === user.sub ||
      (await this.isOrgTreasurerFor(row, user))
    );
  }

  private async assertCanSeeBankDetails(
    row: { submittedBy: string; submittedForOrgId: string | null; ownerOrgId: string },
    user: AuthenticatedUser,
  ): Promise<void> {
    if (!(await this.canSeeBankDetails(row, user))) {
      throw new ForbiddenException({
        code: "BANK_DETAILS_FORBIDDEN",
        message:
          "Seul·e la trésorerie ou l'auteur·e de la note de frais peut voir ces informations.",
      });
    }
  }

  /**
   * Resolve one attachment for download, behind the same visibility check as the
   * NDF itself. The attachment is matched against its parent report rather than
   * looked up on its own id, so a valid attachment id from an NDF the caller
   * can't see still 404s instead of leaking a justificatif.
   */
  /**
   * Is this caller the treasurer of the organization that actually pays this
   * NDF? True only for an association: a club's reimbursements come out of the
   * BDE's account, so nobody at the club is the payer.
   */
  private async isOrgTreasurerFor(
    row: { submittedForOrgId: string | null; ownerOrgId: string },
    user: AuthenticatedUser,
  ): Promise<boolean> {
    if (user.group !== AuthGroup.AC_ACCOUNT) return false;
    if (user.isRoleAccount) return false;
    if (!user.orgId || row.submittedForOrgId !== user.orgId) return false;
    // `ownerOrgId` is the org itself exactly when the org keeps its own books.
    if (row.ownerOrgId !== user.orgId) return false;
    if (hasFullAccess(user)) return true;
    // Paying, refusing and the IBAN that goes with them act on the money.
    return this.acAccess.canAccessTreasury(user, GrantLevel.WRITE);
  }

  /**
   * Who may approve, reject or mark an NDF reimbursed.
   *
   * The decision follows the money, not the org chart: whoever's account pays
   * is whoever gets to say yes. So an association's own treasurer decides its
   * internal reimbursements, and the BDE's treasurer decides everything else,
   * a club's NDFs included, because the BDE is the one writing the cheque.
   *
   * Both directions are refused explicitly. A BDE treasurer approving an
   * association's NDF would post the expense into the BDE's ledger for money
   * the BDE never pays, and that is a wrong number in the BDE's own accounts
   * rather than merely an overstep.
   */
  private async assertMayDecide(
    row: { submittedForOrgId: string | null; ownerOrgId: string },
    user: AuthenticatedUser,
  ): Promise<void> {
    const umbrellaOrgId = await this.organizations.umbrellaOrgId();
    const paidByBde = row.ownerOrgId === umbrellaOrgId;

    if (paidByBde) {
      if (user.group !== AuthGroup.AC_ACCOUNT && userHasGrant(user, "treasury", GrantLevel.WRITE)) {
        return;
      }
      throw new ForbiddenException({
        code: "NDF_BDE_DECIDES",
        message: "Cette note de frais est remboursée par le BDE : sa trésorerie la traite.",
      });
    }

    if (await this.isOrgTreasurerFor(row, user)) return;
    throw new ForbiddenException({
      code: "NDF_ORG_DECIDES",
      message: "Cette note de frais est remboursée par l'association : sa trésorerie la traite.",
    });
  }

  async attachmentForDownload(
    reportId: string,
    attachmentId: string,
    user: AuthenticatedUser,
  ): Promise<ExpenseReportAttachment> {
    const [row] = await this.db
      .select({
        submittedForOrgId: expenseReports.submittedForOrgId,
        submittedBy: expenseReports.submittedBy,
      })
      .from(expenseReports)
      .where(and(eq(expenseReports.id, reportId), isNull(expenseReports.deletedAt)))
      .limit(1);
    if (!row) throw new NotFoundException(`NDF ${reportId} not found`);
    await this.assertCanSee(row, user);

    const [file] = await this.db
      .select()
      .from(expenseReportAttachments)
      .where(
        and(
          eq(expenseReportAttachments.id, attachmentId),
          eq(expenseReportAttachments.expenseReportId, reportId),
        ),
      )
      .limit(1);
    if (!file) throw new NotFoundException("Justificatif introuvable");
    return file;
  }

  /** Open the stored bytes for streaming. */
  openAttachment(file: ExpenseReportAttachment) {
    return this.files.openStream(file.filePath);
  }

  /**
   * The detail as a viewer gets it over the API. `findById` stays whole because
   * the decision paths read it; this withholds the claimant's postal address
   * from anyone who may see the NDF but not its bank details.
   */
  async findForViewer(id: string, user: AuthenticatedUser): Promise<ExpenseReportDetailView> {
    const detail = await this.findById(id, user);
    if (await this.canSeeBankDetails(detail, user)) return detail;
    return { ...detail, address: null, postalCode: null, city: null };
  }

  async findById(id: string, user: AuthenticatedUser): Promise<ExpenseReportWithAttachments> {
    const [row] = await this.db
      .select()
      .from(expenseReports)
      .where(and(eq(expenseReports.id, id), isNull(expenseReports.deletedAt)))
      .limit(1);
    if (!row) throw new NotFoundException(`NDF ${id} not found`);

    await this.assertCanSee(row, user);
    // The row states its own books; nothing here has to work them out again.
    const books = row.ownerOrgId as TreasuryScope;

    const [attachments, [orderRow], [orgRow], [linkedTx]] = await Promise.all([
      this.db
        .select()
        .from(expenseReportAttachments)
        .where(eq(expenseReportAttachments.expenseReportId, id)),
      this.db
        .select()
        .from(reimbursementOrders)
        .where(eq(reimbursementOrders.expenseReportId, id))
        .limit(1),
      row.submittedForOrgId
        ? this.db
            .select({ name: organizations.name })
            .from(organizations)
            .where(eq(organizations.id, row.submittedForOrgId))
            .limit(1)
        : Promise.resolve([{ name: null }] as { name: string | null }[]),
      this.db
        .select({
          id: transactionsTable.id,
          date: transactionsTable.date,
          label: transactionsTable.label,
          amount: transactionsTable.amount,
          verified: transactionsTable.verified,
        })
        .from(transactionsTable)
        .where(
          and(
            eq(transactionsTable.ownerOrgId, books),
            eq(transactionsTable.sourceType, "EXPENSE_REPORT"),
            eq(transactionsTable.sourceId, id),
            isNull(transactionsTable.deletedAt),
          ),
        )
        .limit(1),
    ]);

    let linkedBankEntries: ExpenseReportLinkedBankEntry[] = [];
    if (linkedTx) {
      const beRows = await this.db
        .select({
          id: bankEntries.id,
          date: bankEntries.date,
          label: bankEntries.label,
          amount: bankEntries.amount,
        })
        .from(reconciliations)
        .innerJoin(bankEntries, eq(bankEntries.id, reconciliations.bankEntryId))
        .where(
          and(
            eq(reconciliations.transactionId, linkedTx.id),
            eq(reconciliations.ownerOrgId, books),
          ),
        );
      linkedBankEntries = beRows;
    }

    return {
      ...row,
      // Never surface the full IBAN here — masked by default; the full value is
      // available only via the audited reveal endpoint (revealIban).
      iban: row.iban ? this.crypto.maskIban(this.crypto.decrypt(row.iban)) : null,
      attachments,
      reimbursementOrder: orderRow ?? null,
      chargedOrgName: orgRow?.name ?? null,
      linkedTransaction: linkedTx ?? null,
      linkedBankEntries,
    };
  }

  /**
   * The submission kill-switch, read fresh on every create. This is the ONLY
   * path that inserts an `expense_reports` row, so closing it here closes the
   * API too — the dashboard hiding its form is a courtesy, not the gate.
   *
   * Applies to everyone, treasurers included: the point of the switch is that
   * no NDF enters the queue while the BDE collects them elsewhere, and an
   * exemption would leave the queue half-authoritative.
   */
  private async assertSubmissionOpen(books: TreasuryScope): Promise<void> {
    // The switch exists so that no NDF enters THE BDE'S queue while the BDE
    // collects them elsewhere. An association reimbursing its own members out
    // of its own account is not that queue, and stopping it would be the BDE
    // freezing an independent organization's internal paperwork.
    if (books !== (await this.organizations.umbrellaOrgId())) return;
    const settings = await this.settings.getNdfSettings();
    if (!settings.blocked) return;
    const notice = [settings.message?.trim() || NDF_BLOCKED_DEFAULT_MESSAGE, settings.url?.trim()]
      .filter(Boolean)
      .join(" ");
    throw new ForbiddenException(notice);
  }

  getSettings(): Promise<NdfSettingsDto> {
    return this.settings.getNdfSettings();
  }

  updateSettings(dto: UpdateNdfSettingsDto, userSub: string): Promise<NdfSettingsDto> {
    return this.settings.updateNdfSettings(dto, userSub);
  }

  async create(
    dto: CreateExpenseReportDto,
    attachments: Express.Multer.File[],
    user: AuthenticatedUser,
  ): Promise<ExpenseReport> {
    // Order matters and is easy to get wrong back: the target org decides WHOSE
    // queue this is, and the kill-switch only guards the BDE's. Asserting first
    // would block an association out of a switch that was never about it.
    //
    // The org is derived from the spending entity, so this now costs one query
    // before the kill-switch is read. Still ahead of the insert, which is the
    // part that matters.
    const targetOrgId = await this.resolveTargetOrg(dto.spendingEntityId, user);
    const books = await this.booksForOrg(targetOrgId);
    await this.assertSubmissionOpen(books);

    const row = await this.insertWithAttachments(dto, attachments, books, targetOrgId, user.sub);

    // Save the contributor's reimbursement details for reuse next time. Skip
    // role accounts (the legacy shared A&C login): they submit on behalf of many
    // different people, so there is no single "their own" profile to keep. Keyed
    // on isRoleAccount, not on the AC_ACCOUNT group, because a PERSON acting for
    // an A&C carries that group too and is filing for themselves. Skip too when
    // the submitter unticked the box: unticking declines the update, it does
    // not erase a profile saved earlier.
    if (!user.isRoleAccount && dto.saveProfile !== false) {
      await this.profiles.upsert(user.sub, {
        claimantFirstName: dto.claimantFirstName,
        claimantLastName: dto.claimantLastName,
        address: dto.address,
        postalCode: dto.postalCode,
        city: dto.city,
        iban: dto.iban,
      });
    }

    return this.withMaskedIban(row);
  }

  /**
   * The treasurer filing an NDF for someone else (GENERAL-119), typically a
   * claim collected on paper or on the external form while submission was
   * closed. Route-gated to BDE staff with treasury WRITE. Three differences
   * from `create`, each deliberate:
   *
   *  - Filed under the beneficiary's login, so it is theirs everywhere the model
   *    says "the claimant": their "Mes NDF", the IBAN, the ODR. Who typed it is
   *    in the audit log.
   *  - The kill-switch does not apply: transcribing the claims collected
   *    elsewhere is exactly what the treasurer does while it is closed.
   *  - Any line the BDE pays, the same reach as re-imputing in `update`. An
   *    association's own books are its treasurer's to fill, so they are refused.
   *
   * No profile is saved: these coordinates are not the treasurer's.
   */
  async createOnBehalf(
    dto: CreateExpenseReportOnBehalfDto,
    attachments: Express.Multer.File[],
  ): Promise<ExpenseReport> {
    const submittedBy = await this.beneficiaryLogin(dto.beneficiaryStudentId);
    const targetOrgId = await this.entityParentOrg(dto.spendingEntityId);
    const books = await this.booksForOrg(targetOrgId);
    if (books !== (await this.organizations.umbrellaOrgId())) {
      throw new BadRequestException(
        "Cette ligne est remboursée par une association, sa trésorerie dépose ses notes de frais.",
      );
    }
    const row = await this.insertWithAttachments(dto, attachments, books, targetOrgId, submittedBy);
    return this.withMaskedIban(row);
  }

  /**
   * The login an NDF filed for this person goes under. "Mes NDF" lists by
   * login, not by person, so prefer the STAFF one (the dashboard's), else the
   * most recent. None means nobody can sign in as them to see it.
   */
  private async beneficiaryLogin(studentId: string): Promise<string> {
    const logins = await this.students.identitiesOf(studentId);
    const login = logins.find((l) => l.kind === "STAFF") ?? logins[logins.length - 1];
    if (!login) {
      throw new BadRequestException(
        "Cette personne n'a pas de compte, impossible de lui créer une note de frais.",
      );
    }
    return login.userId;
  }

  /** The row and its justificatifs, shared by both ways an NDF gets filed. */
  private async insertWithAttachments(
    dto: Omit<CreateExpenseReportDto, "saveProfile">,
    attachments: Express.Multer.File[],
    books: TreasuryScope,
    targetOrgId: string,
    submittedBy: string,
  ): Promise<ExpenseReport> {
    // A claim with nothing to check it against is not reviewable: the treasurer
    // reimburses against a receipt, not against a number someone typed.
    if (attachments.length === 0) {
      throw new BadRequestException("Au moins un justificatif est requis");
    }
    if (attachments.length > 5) {
      throw new BadRequestException("Maximum 5 justificatifs");
    }

    const row = await this.insertNumbered(books, (number) => ({
      ownerOrgId: books,
      number,
      title: dto.title,
      amount: String(dto.amount),
      claimantFirstName: dto.claimantFirstName,
      claimantLastName: dto.claimantLastName,
      address: dto.address,
      postalCode: dto.postalCode,
      city: dto.city,
      iban: this.crypto.encrypt(dto.iban),
      submittedBy,
      submittedForOrgId: targetOrgId,
      spendingEntityId: dto.spendingEntityId,
    }));

    // Persist attachments under uploads/ndf/<reportId>/. At least one, always:
    // the empty case is refused above.
    const stored = await Promise.all(
      attachments.map((f) => this.files.saveFile(`ndf/${row.id}`, f, "document")),
    );
    await this.db.insert(expenseReportAttachments).values(
      stored.map((s, i) => ({
        expenseReportId: row.id,
        slot: i + 1,
        filename: s.originalName,
        mimeType: s.mimeType,
        filePath: s.relativePath,
      })),
    );
    return row;
  }

  /**
   * The treasurer correcting an NDF before paying it.
   *
   * SUBMITTED only, and that is the whole of the rule: approving renders the
   * ODR PDF from these values and posts the mirrored expense into Compta
   * détaillée, so an edit afterwards would leave the paperwork and the ledger
   * stating something the row no longer says. Once it is approved the answer is
   * to refuse it and have it redeposited.
   *
   * Same authority as deciding it, `assertMayDecide`: whoever's account pays is
   * whoever may change what it pays. Not the claimant, deliberately. An NDF its
   * own author can still rewrite after submission is a draft, not a claim.
   */
  async update(
    id: string,
    dto: UpdateExpenseReportDto,
    user: AuthenticatedUser,
  ): Promise<ExpenseReport> {
    const existing = await this.findById(id, user);
    await this.assertMayDecide(existing, user);
    if ((existing.status as ExpenseReportStatus) !== ExpenseReportStatus.SUBMITTED) {
      throw new BadRequestException("Seule une note de frais en revue peut être modifiée");
    }

    // The treasurer re-imputes by moving the NDF to another spending entity,
    // and the charged org follows it. Not run through chargeableOrgIds: this
    // caller has already passed assertMayDecide, and "the wrong club was
    // charged" is exactly the correction the field exists for, so they must be
    // able to reach a line they are not themselves a member of.
    let targetOrgId = existing.submittedForOrgId;
    if (dto.spendingEntityId !== undefined) {
      targetOrgId = await this.entityParentOrg(dto.spendingEntityId);
    }

    // Re-charging the cost to another org is the point of the field. Moving it
    // onto another entity's BOOKS is not: `number` is a per-owner sequence and
    // this row already holds, say, NDF-0007 in this one, so a change of owner
    // either collides with a number over there or leaves a hole here.
    if (
      targetOrgId !== existing.submittedForOrgId &&
      (await this.booksForOrg(targetOrgId)) !== existing.ownerOrgId
    ) {
      throw new BadRequestException(
        "Cette organisation ne rembourse pas sur les mêmes comptes. Refuse cette note de frais et fais-la redéposer au bon nom.",
      );
    }

    const patch: Partial<typeof expenseReports.$inferInsert> = { updatedAt: new Date() };
    if (dto.title !== undefined) patch.title = dto.title;
    if (dto.amount !== undefined) patch.amount = String(dto.amount);
    if (dto.claimantFirstName !== undefined) patch.claimantFirstName = dto.claimantFirstName;
    if (dto.claimantLastName !== undefined) patch.claimantLastName = dto.claimantLastName;
    if (dto.address !== undefined) patch.address = dto.address;
    if (dto.postalCode !== undefined) patch.postalCode = dto.postalCode;
    if (dto.city !== undefined) patch.city = dto.city;
    if (dto.iban !== undefined) patch.iban = this.crypto.encrypt(dto.iban);
    if (dto.spendingEntityId !== undefined) {
      patch.spendingEntityId = dto.spendingEntityId;
      patch.submittedForOrgId = targetOrgId;
    }

    const [row] = await this.db
      .update(expenseReports)
      .set(patch)
      .where(eq(expenseReports.id, id))
      .returning();
    return this.withMaskedIban(row);
  }

  /**
   * Stamp APPROVED, number and render the ODR, mirror the expense into Compta
   * détaillée.
   *
   * No route of its own any more: approving and paying are one treasurer
   * decision, so this is step one of `markReimbursed`. Still public because the
   * authority tests drive it directly.
   */
  async approve(id: string, user: AuthenticatedUser): Promise<ExpenseReport> {
    const existing = await this.findById(id, user);
    await this.assertMayDecide(existing, user);
    if ((existing.status as ExpenseReportStatus) !== ExpenseReportStatus.SUBMITTED) {
      throw new BadRequestException("Only SUBMITTED NDFs can be approved");
    }

    const [row] = await this.db
      .update(expenseReports)
      .set({
        status: ExpenseReportStatus.APPROVED,
        reviewedBy: user.sub,
        reviewedAt: new Date(),
        rejectionReason: null,
        updatedAt: new Date(),
      })
      .where(eq(expenseReports.id, id))
      .returning();

    // Generate the ODR + persist the row, numbered on the same books that will
    // pay it.
    const books = row.ownerOrgId as TreasuryScope;
    const odrNumber = await this.nextNumber("ODR", books);
    const bdeInfo = await this.bdeInfo.get().catch(() => null);
    const pdfPath = await this.pdf.generateOdr({
      ndfNumber: row.number,
      odrNumber,
      title: row.title,
      amount: Number(row.amount),
      claimant: {
        firstName: row.claimantFirstName,
        lastName: row.claimantLastName,
        address: row.address,
        postalCode: row.postalCode,
        city: row.city,
        iban: row.iban ? this.crypto.decrypt(row.iban) : null,
      },
      chargedOrg: existing.chargedOrgName ?? "BDE INSA HdF",
      approvedAt: row.reviewedAt ?? new Date(),
      attachmentsCount: existing.attachments.length,
      legalHeader: bdeInfo
        ? {
            organizationName: bdeInfo.name,
            address: bdeInfo.legalInfo.address,
            postalCode: bdeInfo.legalInfo.postalCode,
            city: bdeInfo.legalInfo.city,
            siren: bdeInfo.legalInfo.siren,
            siret: bdeInfo.legalInfo.siret,
            rna: bdeInfo.legalInfo.rna,
            formeJuridique: bdeInfo.legalInfo.formeJuridique,
            contactEmail: bdeInfo.legalInfo.contactEmail ?? bdeInfo.contactEmail ?? undefined,
          }
        : null,
    });

    await this.db.insert(reimbursementOrders).values({
      ownerOrgId: books,
      number: odrNumber,
      expenseReportId: row.id,
      pdfPath,
    });

    // Announce the approval so the transactions module can mirror the NDF
    // into Compta détaillée. Listener is registered in TransactionsModule's
    // `ExpenseReportApprovedListener`.
    const payload: ExpenseReportApprovedPayload = {
      ndfId: row.id,
      ndfNumber: row.number,
      amount: Number(row.amount),
      submittedForOrgId: row.submittedForOrgId,
      // The analytic line the mirrored expense inherits. NULL only on NDFs
      // predating migration 0109, where the listener falls back to the charged
      // org's ORG_LINE as it always did.
      spendingEntityId: row.spendingEntityId,
      // Which ledger the mirrored expense belongs on. Distinct from the line it
      // is attributed to, which stays the charged org's.
      ownerOrgId: row.ownerOrgId,
      claimantFullName: `${row.claimantFirstName} ${row.claimantLastName}`.trim(),
      approvedAt: row.reviewedAt ?? new Date(),
      approvedBy: user.sub,
    };
    // emitAsync, not emit: `markReimbursed` completes that mirrored transaction
    // on the next line of the same request, and `emit` would return before the
    // listener's first await had written it.
    await this.events.emitAsync(TREASURY_EXPENSE_REPORT_APPROVED, payload);

    return this.withMaskedIban(row);
  }

  async reject(
    id: string,
    dto: RejectExpenseReportDto,
    user: AuthenticatedUser,
  ): Promise<ExpenseReport> {
    const existing = await this.findById(id, user);
    await this.assertMayDecide(existing, user);
    if ((existing.status as ExpenseReportStatus) !== ExpenseReportStatus.SUBMITTED) {
      throw new BadRequestException("Only SUBMITTED NDFs can be rejected");
    }
    const [row] = await this.db
      .update(expenseReports)
      .set({
        status: ExpenseReportStatus.REJECTED,
        reviewedBy: user.sub,
        reviewedAt: new Date(),
        rejectionReason: dto.reason,
        updatedAt: new Date(),
      })
      .where(eq(expenseReports.id, id))
      .returning();
    return this.withMaskedIban(row);
  }

  /**
   * File a settled NDF away from the treasurer's queue, or bring it back.
   *
   * Settled means nothing is left to decide or pay: refused, or reimbursed. An
   * approved-but-unpaid NDF is money still owed, and hiding it is how it gets
   * forgotten. Unarchiving has no such condition, it only ever shows more.
   *
   * Authority is the route's (BDE staff with treasury WRITE): this decides
   * nothing about the money, so `assertMayDecide` does not apply, and the BDE
   * queue lists association-paid NDFs too.
   */
  async setArchived(
    id: string,
    archived: boolean,
    user: AuthenticatedUser,
  ): Promise<ExpenseReport> {
    const existing = await this.findById(id, user);
    const settled =
      (existing.status as ExpenseReportStatus) === ExpenseReportStatus.REJECTED ||
      existing.reimbursed;
    if (archived && !settled) {
      throw new BadRequestException("Seule une NDF refusée ou remboursée peut être archivée.");
    }
    const [row] = await this.db
      .update(expenseReports)
      .set({ archivedAt: archived ? new Date() : null, updatedAt: new Date() })
      .where(eq(expenseReports.id, id))
      .returning();
    return this.withMaskedIban(row);
  }

  /**
   * Full decrypted IBAN for an NDF. treasury-WRITE / BDI / the claimant only —
   * NOT the charged org's A&C account, unlike the rest of the detail view. See
   * `assertCanSeeBankDetails`. Audited at the controller.
   */
  async revealIban(id: string, user: AuthenticatedUser): Promise<{ iban: string | null }> {
    // findById first: it resolves the row and enforces baseline visibility
    // (throws Forbidden/NotFound), so a caller who cannot see the NDF at all
    // gets the same answer as before.
    const detail = await this.findById(id, user);
    await this.assertCanSeeBankDetails(detail, user);
    const [row] = await this.db
      .select({ iban: expenseReports.iban })
      .from(expenseReports)
      .where(and(eq(expenseReports.id, id), isNull(expenseReports.deletedAt)))
      .limit(1);
    return { iban: row?.iban ? this.crypto.decrypt(row.iban) : null };
  }

  async findOdr(id: string, user: AuthenticatedUser): Promise<ReimbursementOrder> {
    const detail = await this.findById(id, user);
    // The ODR PDF prints the beneficiary's full IBAN and postal address, so it
    // is a bank-details channel and gated as one — otherwise locking `/iban`
    // would just move the disclosure one route over.
    await this.assertCanSeeBankDetails(detail, user);
    if (!detail.reimbursementOrder) {
      throw new NotFoundException("No ODR for this NDF yet");
    }
    return detail.reimbursementOrder;
  }

  /**
   * The treasurer's one and only decision on an NDF: it is paid.
   *
   *   0. If it is still SUBMITTED, approve it first (status, ODR, mirrored
   *      expense). A separate approval step existed until the two were merged:
   *      it only ever produced NDFs stuck half-decided, approved on paper with
   *      nobody paid. NDFs already APPROVED from that era enter here directly.
   *   1. Flip reimbursed=true + stamp reimbursedAt.
   *   2. Complete the auto-EXPENSE transaction (status=COMPLETED, verified).
   *   3. Best-effort: link it to a bank entry. If `bankEntryId` is provided,
   *      use it. Otherwise, search bank_entries for an EXPENSE row with the
   *      same amount within ±5 days of today that has no existing
   *      reconciliation. If exactly one candidate is found, link it.
   *
   * Returns the updated NDF + the linked transaction/bank-entry IDs (or null).
   */
  async markReimbursed(
    id: string,
    user: AuthenticatedUser,
  ): Promise<{
    ndf: ExpenseReport;
    transactionId: string | null;
  }> {
    let existing = await this.findById(id, user);
    await this.assertMayDecide(existing, user);
    const books = existing.ownerOrgId as TreasuryScope;
    if ((existing.status as ExpenseReportStatus) === ExpenseReportStatus.SUBMITTED) {
      await this.approve(id, user);
      // Re-read: approve() stamps the status and the ODR, and the rest of this
      // method reads the row it wrote.
      existing = await this.findById(id, user);
    }
    if ((existing.status as ExpenseReportStatus) !== ExpenseReportStatus.APPROVED) {
      throw new BadRequestException("Une NDF refusée ne peut pas être remboursée");
    }
    if (existing.reimbursed) {
      throw new BadRequestException("Cette NDF est déjà marquée remboursée");
    }

    const now = new Date();
    // Complete the auto-transaction (no-op if it doesn't exist; we surface it
    // via the response below).
    const tx = await this.transactions.completeExpenseReportTransaction(id, now, books);

    // No rapprochement here, by design. Guessing one from "same amount, within
    // five days, only one candidate" is right most of the time and silently
    // wrong the rest, and a wrong link is worse than no link: it reads as
    // verified and nobody looks again. The treasurer pairs this transaction
    // with a bank entry by hand, on the reconciliation screen, like every other
    // line.
    const [updated] = await this.db
      .update(expenseReports)
      .set({
        reimbursed: true,
        reimbursedAt: now,
        reimbursementTransactionId: tx?.id ?? null,
        updatedAt: now,
      })
      .where(eq(expenseReports.id, id))
      .returning();

    const payload: ExpenseReportReimbursedPayload = {
      ndfId: updated.id,
      ndfNumber: updated.number,
      reimbursedAt: now,
    };
    this.events.emit(TREASURY_EXPENSE_REPORT_REIMBURSED, payload);

    void user;
    return {
      ndf: this.withMaskedIban(updated),
      transactionId: tx?.id ?? null,
    };
  }

  /** Replace a row's stored (encrypted) IBAN with its masked form for responses. */
  private withMaskedIban<T extends { iban: string | null }>(row: T): T {
    return {
      ...row,
      iban: row.iban ? this.crypto.maskIban(this.crypto.decrypt(row.iban)) : null,
    };
  }

  /**
   * Every org this PERSON may charge an NDF to.
   *
   * The union of the A&C spaces they hold live `ac_access` for and, when they
   * are BDE staff underneath, the UMBRELLA org. Deliberately wider than the
   * session: a treasurer who is also in a club, or anyone in two clubs, files
   * one NDF from wherever they happen to be sitting and says on the form which
   * line it belongs to. `actingOrgId` decides what they SEE, not what they may
   * be reimbursed for.
   *
   * `isBdeStaffUnderneath` rather than a grant check, because SessionGuard
   * zeroes `grants` and `fullAccess` while a person acts for an A&C; being owed
   * money is not a privilege that should evaporate when you switch spaces.
   */
  private async chargeableOrgIds(user: AuthenticatedUser): Promise<string[]> {
    const ids = new Set<string>();
    // A role account (`a&c-account`, `bdi@`) is a position, not a person, so it
    // has no ac_access rows to resolve; it is bound to one org by the session.
    if (user.isRoleAccount) {
      if (user.orgId) ids.add(user.orgId);
    } else {
      for (const org of await this.acAccess.orgsFor(user.sub)) ids.add(org.id);
    }
    if (isBdeStaffUnderneath(user)) ids.add(await this.organizations.umbrellaOrgId());
    return [...ids];
  }

  /** The spending entities those orgs own, for the submission form's picker. */
  async chargeableEntities(user: AuthenticatedUser): Promise<SpendingEntityWithParent[]> {
    const parentOrgIds = await this.chargeableOrgIds(user);
    if (parentOrgIds.length === 0) return [];
    // One page is the whole answer: this is at most the BDE's lines plus those
    // of the handful of A&Cs one person belongs to.
    const { data } = await this.spendingEntitiesService.list({ parentOrgIds, page: 1, limit: 500 });
    return data;
  }

  /**
   * The org an NDF is charged to, read off the spending entity the submitter
   * picked.
   *
   * This replaces the old "locked to the session's org for A&C, umbrella
   * otherwise" rule. The lock is widened, not lifted: the server still decides
   * the org rather than trusting a `submittedForOrgId` from the body, it just
   * now derives it from an entity whose parent org it has verified the caller
   * may charge.
   */
  private async resolveTargetOrg(
    spendingEntityId: string,
    user: AuthenticatedUser,
  ): Promise<string> {
    const parentOrgId = await this.entityParentOrg(spendingEntityId);
    const allowed = await this.chargeableOrgIds(user);
    if (!allowed.includes(parentOrgId)) {
      throw new ForbiddenException({
        code: "NDF_ENTITY_NOT_YOURS",
        message: "Tu ne peux pas imputer une note de frais à cette organisation.",
      });
    }
    return parentOrgId;
  }

  /** The org a live spending entity belongs to. */
  private async entityParentOrg(spendingEntityId: string): Promise<string> {
    const [entity] = await this.db
      .select({ parentOrgId: spendingEntities.parentOrgId })
      .from(spendingEntities)
      .where(and(eq(spendingEntities.id, spendingEntityId), isNull(spendingEntities.deletedAt)))
      .limit(1);
    if (!entity) {
      throw new NotFoundException("Cette entité de dépense n'existe pas ou a été archivée");
    }
    return entity.parentOrgId;
  }

  /**
   * Insert an NDF, retrying once if its number was taken between the read and
   * the write.
   *
   * `nextNumber` is a read-then-insert with no lock. That was survivable while
   * one treasurer worked one queue; associations filing into their own books
   * concurrently makes the race real, and the unique constraint turns it into a
   * 23505 rather than two NDFs sharing a number. One retry is enough: the
   * second read sees the row that beat us.
   */
  private async insertNumbered(
    books: TreasuryScope,
    build: (number: string) => typeof expenseReports.$inferInsert,
  ): Promise<ExpenseReport> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const number = await this.nextNumber("NDF", books);
      try {
        const [row] = await this.db.insert(expenseReports).values(build(number)).returning();
        return row;
      } catch (err) {
        if (attempt === 0 && isUniqueViolation(err)) continue;
        throw err;
      }
    }
    throw new BadRequestException("Impossible d'attribuer un numéro de note de frais, réessaie.");
  }

  /**
   * The next number on ONE set of books.
   *
   * Still a read-then-insert with no lock, which was safe only because a single
   * treasurer approved a single NDF at a time. Associations approving their own
   * makes that assumption false, so the caller retries once on the unique
   * violation rather than pretending the race is gone. Scoping per owner also
   * keeps each legal entity's sequence continuous, which is what an accountant
   * expects to see.
   */
  private async nextNumber(prefix: "NDF" | "ODR", ownerOrgId: string): Promise<string> {
    const targetTable = prefix === "NDF" ? expenseReports : reimbursementOrders;
    const [latest] = await this.db
      .select({ number: targetTable.number })
      .from(targetTable)
      .where(
        and(
          eq(targetTable.ownerOrgId, ownerOrgId),
          sql`${targetTable.number} LIKE ${`${prefix}-%`}`,
        ),
      )
      .orderBy(desc(targetTable.number))
      .limit(1);
    const lastIdx = latest?.number ? parseInt(latest.number.split("-")[1] ?? "0", 10) || 0 : 0;
    return `${prefix}-${String(lastIdx + 1).padStart(4, "0")}`;
  }
}

/** 23505: the number was taken between the read and the insert. */
function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code: string }).code === "23505"
  );
}
