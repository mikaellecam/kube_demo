import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { and, asc, desc, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { FilesService } from "@common/files/files.service";
import { effectiveOrgId, hasFullAccess, type AuthenticatedUser } from "@common/auth/types";
import { AcAccessService } from "@modules/ac-access/services/ac-access.service";
import {
  TREASURY_REQUEST_APPROVED,
  TREASURY_REQUEST_REJECTED,
  TREASURY_REQUEST_SUBMITTED,
  type TreasuryRequestEventPayload,
} from "@common/events/treasury.events";
import { organizations } from "@modules/organizations/entities/organization.schema";
import { spendingEntities } from "@modules/organizations/entities/spending-entity.schema";
import { ownBooks } from "@modules/treasury/scope";
import { treasuryRequests, type TreasuryRequest } from "../entities/treasury-request.schema";
import {
  treasuryRequestAttachments,
  type TreasuryRequestAttachment,
} from "../entities/treasury-request-attachment.schema";
import {
  TreasuryRequestKind,
  TreasuryRequestStatus,
  type ApproveTreasuryRequestDto,
  type CreateTreasuryRequestDto,
  type TreasuryRequestAttachmentRow,
  type TreasuryRequestQueryDto,
  type TreasuryRequestRow,
} from "../dto/treasury-request.dto";

/** Same ceiling as an NDF — five documents is plenty to justify one line. */
export const MAX_REQUEST_ATTACHMENTS = 5;

/**
 * A&C treasury requests: an org declaring money it received.
 *
 * Approving one becomes a ledger transaction, and that lives in the event
 * listeners rather than here. The table also holds legacy SPEND_REQUEST rows
 * from when an A&C asked permission before spending; that flow is gone (they
 * pay and claim it back through an NDF), so nothing creates one any more.
 *
 * Authorization split: the A&C-facing methods take the org from the session and
 * never from the client (`effectiveOrgId`), while review is grant-gated on the
 * controller. Same shape as the NDF module — a club can ask, only the treasurer
 * can decide.
 */
/** Treasury-request pressure on one org, for the A&C overview. */
export interface TreasuryRequestOrgSummary {
  /** Requests waiting on the treasurer. */
  pending: number;
}

@Injectable()
export class TreasuryRequestsService {
  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly files: FilesService,
    private readonly events: EventEmitter2,
    private readonly acAccess: AcAccessService,
  ) {}

  // ── Reads ────────────────────────────────────────────────────────────

  private baseSelect() {
    return this.db
      .select({
        id: treasuryRequests.id,
        kind: treasuryRequests.kind,
        status: treasuryRequests.status,
        orgId: treasuryRequests.orgId,
        orgName: organizations.name,
        spendingEntityId: treasuryRequests.spendingEntityId,
        spendingEntityName: spendingEntities.name,
        label: treasuryRequests.label,
        description: treasuryRequests.description,
        amount: treasuryRequests.amount,
        occurredOn: treasuryRequests.occurredOn,
        paymentMethod: treasuryRequests.paymentMethod,
        submittedBy: treasuryRequests.submittedBy,
        reviewedBy: treasuryRequests.reviewedBy,
        reviewedAt: treasuryRequests.reviewedAt,
        rejectionReason: treasuryRequests.rejectionReason,
        transactionId: treasuryRequests.transactionId,
        createdAt: treasuryRequests.createdAt,
        updatedAt: treasuryRequests.updatedAt,
      })
      .from(treasuryRequests)
      .leftJoin(organizations, eq(organizations.id, treasuryRequests.orgId))
      .leftJoin(spendingEntities, eq(spendingEntities.id, treasuryRequests.spendingEntityId));
  }

  private toRow(
    r: Awaited<ReturnType<typeof this.baseSelect>>[number],
    attachments: TreasuryRequestAttachmentRow[] = [],
  ): TreasuryRequestRow {
    return {
      ...r,
      kind: r.kind as TreasuryRequestKind,
      status: r.status as TreasuryRequestStatus,
      reviewedAt: r.reviewedAt ? r.reviewedAt.toISOString() : null,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
      attachments,
    };
  }

  /**
   * Load every listed request's attachments in ONE query and index them by
   * request — a per-row lookup would turn a 40-request queue into 41 queries.
   */
  private async withAttachments(
    rows: Awaited<ReturnType<typeof this.baseSelect>>,
  ): Promise<TreasuryRequestRow[]> {
    if (rows.length === 0) return [];
    const files = await this.db
      .select({
        id: treasuryRequestAttachments.id,
        treasuryRequestId: treasuryRequestAttachments.treasuryRequestId,
        slot: treasuryRequestAttachments.slot,
        filename: treasuryRequestAttachments.filename,
        mimeType: treasuryRequestAttachments.mimeType,
      })
      .from(treasuryRequestAttachments)
      .where(
        inArray(
          treasuryRequestAttachments.treasuryRequestId,
          rows.map((r) => r.id),
        ),
      )
      .orderBy(asc(treasuryRequestAttachments.slot));

    const byRequest = new Map<string, TreasuryRequestAttachmentRow[]>();
    for (const f of files) {
      const list = byRequest.get(f.treasuryRequestId) ?? [];
      list.push({ id: f.id, slot: f.slot, filename: f.filename, mimeType: f.mimeType });
      byRequest.set(f.treasuryRequestId, list);
    }
    return rows.map((r) => this.toRow(r, byRequest.get(r.id) ?? []));
  }

  private filters(query: TreasuryRequestQueryDto): SQL[] {
    const conditions: SQL[] = [isNull(treasuryRequests.deletedAt)];
    if (query.kind) conditions.push(eq(treasuryRequests.kind, query.kind));
    if (query.status) conditions.push(eq(treasuryRequests.status, query.status));
    return conditions;
  }

  /** The treasurer's queue, across every org. */
  async listAll(query: TreasuryRequestQueryDto): Promise<TreasuryRequestRow[]> {
    const conditions = this.filters(query);
    if (query.orgId) conditions.push(eq(treasuryRequests.orgId, query.orgId));
    const rows = await this.baseSelect()
      .where(and(...conditions))
      .orderBy(desc(treasuryRequests.createdAt));
    return this.withAttachments(rows);
  }

  /** One org's own requests. `orgId` comes from the session, never the query. */
  async listForCaller(
    user: AuthenticatedUser,
    query: TreasuryRequestQueryDto,
  ): Promise<TreasuryRequestRow[]> {
    const orgId = await this.callerTreasuryOrg(user);
    const rows = await this.baseSelect()
      .where(and(...this.filters(query), eq(treasuryRequests.orgId, orgId)))
      .orderBy(desc(treasuryRequests.createdAt));
    return this.withAttachments(rows);
  }

  /** Pending count per org, batched — the A&C overview's "to review" column. */
  async summaryByOrg(orgIds: string[]): Promise<Map<string, TreasuryRequestOrgSummary>> {
    const map = new Map<string, TreasuryRequestOrgSummary>();
    if (orgIds.length === 0) return map;
    const rows = await this.db
      .select({
        orgId: treasuryRequests.orgId,
        pending: sql<number>`count(*) filter (
          where ${treasuryRequests.status} = ${TreasuryRequestStatus.Submitted}
        )::int`,
      })
      .from(treasuryRequests)
      .where(and(isNull(treasuryRequests.deletedAt), inArray(treasuryRequests.orgId, orgIds)))
      .groupBy(treasuryRequests.orgId);
    for (const row of rows) map.set(row.orgId, { pending: row.pending });
    return map;
  }

  // ── Writes ───────────────────────────────────────────────────────────

  async create(
    dto: CreateTreasuryRequestDto,
    attachments: Express.Multer.File[],
    user: AuthenticatedUser,
  ): Promise<TreasuryRequestRow> {
    const orgId = await this.callerTreasuryOrg(user);
    await this.assertOnBdeBooks(
      orgId,
      "Ton association tient ses propres comptes : enregistre cette recette dans tes Opérations.",
    );
    if (attachments.length > MAX_REQUEST_ATTACHMENTS) {
      throw new BadRequestException(`${MAX_REQUEST_ATTACHMENTS} justificatifs maximum`);
    }

    if (dto.spendingEntityId) await this.assertEntityBelongsTo(dto.spendingEntityId, orgId);

    const [created] = await this.db
      .insert(treasuryRequests)
      .values({
        // Stamped, not accepted: an income declaration is the only kind an A&C
        // can still file.
        kind: TreasuryRequestKind.IncomeDeclaration,
        orgId,
        spendingEntityId: dto.spendingEntityId ?? null,
        label: dto.label,
        description: dto.description ?? null,
        amount: dto.amount.toFixed(2),
        occurredOn: dto.occurredOn,
        paymentMethod: dto.paymentMethod ?? null,
        submittedBy: user.sub,
      })
      .returning();

    // Stored under uploads/treasury-requests/<id>/, mirroring the NDF layout.
    if (attachments.length > 0) {
      const stored = await Promise.all(
        attachments.map((f) =>
          this.files.saveFile(`treasury-requests/${created.id}`, f, "document"),
        ),
      );
      await this.db.insert(treasuryRequestAttachments).values(
        stored.map((file, i) => ({
          treasuryRequestId: created.id,
          slot: i + 1,
          filename: file.originalName,
          mimeType: file.mimeType,
          filePath: file.relativePath,
        })),
      );
    }

    await this.emit(TREASURY_REQUEST_SUBMITTED, created, user.sub);
    return this.byId(created.id);
  }

  /** The author withdrawing their own pending request. */
  async cancel(id: string, user: AuthenticatedUser): Promise<TreasuryRequestRow> {
    const orgId = await this.callerTreasuryOrg(user);
    const row = await this.load(id);
    if (row.orgId !== orgId) throw new NotFoundException("Demande introuvable");
    this.assertPending(row);

    await this.settle(id, { status: TreasuryRequestStatus.Cancelled, updatedAt: new Date() });
    return this.byId(id);
  }

  /**
   * Approve, optionally correcting the declaration first.
   *
   * The corrections ride along in the same conditional UPDATE as the status, so
   * a treasurer fixing a typo'd amount cannot lose the race described on
   * `settle` and write it onto a row somebody else already refused. The event is
   * emitted from the reloaded row, which is why the ledger line carries the
   * corrected values and not the submitted ones.
   */
  async approve(
    id: string,
    user: AuthenticatedUser,
    patch: ApproveTreasuryRequestDto = {},
  ): Promise<TreasuryRequestRow> {
    const row = await this.load(id);
    this.assertPending(row);
    // A declaration filed before associations were refused at submission.
    await this.assertOnBdeBooks(
      row.orgId,
      "Cette association tient ses propres comptes, la recette n'a pas sa place sur ceux du BDE. Refuse la demande, elle l'enregistrera dans ses Opérations.",
    );
    // Against the REQUEST's org, not the treasurer's: the entity belongs to the
    // club that declared the money.
    if (patch.spendingEntityId) await this.assertEntityBelongsTo(patch.spendingEntityId, row.orgId);

    await this.settle(id, {
      ...this.corrections(patch),
      status: TreasuryRequestStatus.Approved,
      reviewedBy: user.sub,
      reviewedAt: new Date(),
      updatedAt: new Date(),
    });

    // The ledger row for an approved income declaration is created by a listener
    // in TransactionsModule — this module doesn't own `transactions`.
    await this.emit(TREASURY_REQUEST_APPROVED, await this.load(id), user.sub);
    return this.byId(id);
  }

  async reject(id: string, reason: string, user: AuthenticatedUser): Promise<TreasuryRequestRow> {
    const row = await this.load(id);
    this.assertPending(row);

    await this.settle(id, {
      status: TreasuryRequestStatus.Rejected,
      rejectionReason: reason,
      reviewedBy: user.sub,
      reviewedAt: new Date(),
      updatedAt: new Date(),
    });

    await this.emit(TREASURY_REQUEST_REJECTED, await this.load(id), user.sub, reason);
    return this.byId(id);
  }

  /**
   * Resolve one attachment for download.
   *
   * `restrictToOrgId` is what separates the two callers: the A&C route passes
   * its session org so a club can only ever open its own paperwork, while the
   * treasurer's route omits it (their grant is the authorization). The
   * attachment is matched against its parent request rather than looked up
   * directly, so a guessed attachment id from another org's request 404s.
   */
  /**
   * The A&C side of the download, behind the same money toggle as the list it
   * is reached from. The BDE side keeps `attachmentForDownload`, unrestricted,
   * because the treasurer reviews every org's paperwork.
   */
  async attachmentForCaller(
    requestId: string,
    attachmentId: string,
    user: AuthenticatedUser,
  ): Promise<TreasuryRequestAttachment> {
    return this.attachmentForDownload(requestId, attachmentId, await this.callerTreasuryOrg(user));
  }

  async attachmentForDownload(
    requestId: string,
    attachmentId: string,
    restrictToOrgId?: string,
  ): Promise<TreasuryRequestAttachment> {
    const request = await this.load(requestId);
    if (restrictToOrgId && request.orgId !== restrictToOrgId) {
      throw new NotFoundException("Demande introuvable");
    }
    const [file] = await this.db
      .select()
      .from(treasuryRequestAttachments)
      .where(
        and(
          eq(treasuryRequestAttachments.id, attachmentId),
          eq(treasuryRequestAttachments.treasuryRequestId, requestId),
        ),
      )
      .limit(1);
    if (!file) throw new NotFoundException("Justificatif introuvable");
    return file;
  }

  /** Open the stored bytes for streaming. */
  openAttachment(file: TreasuryRequestAttachment) {
    return this.files.openStream(file.filePath);
  }

  /** Called by the transactions listener once the ledger row exists. */
  async attachTransaction(id: string, transactionId: string): Promise<void> {
    await this.db
      .update(treasuryRequests)
      .set({ transactionId, updatedAt: new Date() })
      .where(eq(treasuryRequests.id, id));
  }

  // ── Internals ────────────────────────────────────────────────────────

  /** Only the keys the treasurer actually sent, so an absent field is untouched. */
  private corrections(
    patch: ApproveTreasuryRequestDto,
  ): Partial<typeof treasuryRequests.$inferInsert> {
    const set: Partial<typeof treasuryRequests.$inferInsert> = {};
    if (patch.label !== undefined) set.label = patch.label;
    if (patch.description !== undefined) set.description = patch.description || null;
    if (patch.amount !== undefined) set.amount = patch.amount.toFixed(2);
    if (patch.occurredOn !== undefined) set.occurredOn = patch.occurredOn;
    if (patch.spendingEntityId !== undefined) set.spendingEntityId = patch.spendingEntityId;
    if (patch.paymentMethod !== undefined) set.paymentMethod = patch.paymentMethod;
    return set;
  }

  /**
   * Leave SUBMITTED, once, atomically.
   *
   * `assertPending` reads before the write, so two treasurers with the queue
   * open both passed it: one approved, one refused, both UPDATEs landed and both
   * events fired. The row ended REJECTED with an approval's ledger line against
   * it and the club got two contradictory notifications. The status predicate
   * moves the decision into the statement, so exactly one of them wins and the
   * loser is told why.
   */
  private async settle(
    id: string,
    patch: Partial<typeof treasuryRequests.$inferInsert>,
  ): Promise<void> {
    const settled = await this.db
      .update(treasuryRequests)
      .set(patch)
      .where(
        and(
          eq(treasuryRequests.id, id),
          eq(treasuryRequests.status, TreasuryRequestStatus.Submitted),
        ),
      )
      .returning({ id: treasuryRequests.id });
    if (settled.length === 0) {
      throw new ConflictException(
        "Cette demande vient d'être traitée par quelqu'un d'autre. Recharge la page.",
      );
    }
  }

  /**
   * The caller's org, and only if they hold the MONEY toggle for it.
   *
   * Org scoping alone was the gate here, which made this the one A&C treasury
   * surface outside `canAccessTreasury`: anyone with plain dashboard access
   * could read what the org had asked the BDE for, download its justificatifs,
   * commit its budget with a new spend request and cancel the officers' own.
   * The sidebar already hid the section behind the toggle, so the UI and the API
   * disagreed about who this was for.
   *
   * `hasFullAccess` passes without a toggle, exactly as in
   * `MyOrgTreasuryService.resolveTreasuryOrg`: BDI and the bureau tier hold no
   * `ac_access` row at all and reach this space by impersonating.
   */
  private async callerTreasuryOrg(user: AuthenticatedUser): Promise<string> {
    const orgId = this.callerOrg(user);
    if (hasFullAccess(user)) return orgId;
    if (!(await this.acAccess.canAccessTreasury(user))) {
      throw new ForbiddenException({
        code: "ORG_TREASURY_FORBIDDEN",
        message:
          "Seules les personnes autorisées sur la trésorerie de l'organisation peuvent gérer ses demandes.",
      });
    }
    return orgId;
  }

  /**
   * Income declarations are for clubs, whose money is the BDE's (GENERAL-106).
   * The approval listener books the income on the BDE's ledger, which for an
   * association is money the BDE never received, while the association's own
   * balance never sees it. An association records income in its own books.
   *
   * Checked at submission AND at approval, because a declaration filed before
   * the first check existed would otherwise still reach the BDE's ledger.
   */
  private async assertOnBdeBooks(orgId: string, message: string): Promise<void> {
    const [org] = await this.db
      .select({ type: organizations.type })
      .from(organizations)
      .where(eq(organizations.id, orgId))
      .limit(1);
    if (org && ownBooks(org.type)) throw new BadRequestException(message);
  }

  private callerOrg(user: AuthenticatedUser): string {
    const orgId = effectiveOrgId(user);
    if (!orgId) throw new ForbiddenException("Ce compte n'est rattaché à aucune organisation");
    return orgId;
  }

  /**
   * A request may only target one of its own org's lines. Without this an A&C
   * could attribute its income — or its spending — to another club's budget.
   */
  private async assertEntityBelongsTo(spendingEntityId: string, orgId: string): Promise<void> {
    const [entity] = await this.db
      .select({ id: spendingEntities.id })
      .from(spendingEntities)
      .where(
        and(
          eq(spendingEntities.id, spendingEntityId),
          eq(spendingEntities.parentOrgId, orgId),
          isNull(spendingEntities.deletedAt),
        ),
      )
      .limit(1);
    if (!entity) {
      throw new BadRequestException("Cette entité de dépense n'appartient pas à ton organisation");
    }
  }

  private assertPending(row: TreasuryRequest): void {
    // Cast: Drizzle infers the pgEnum as a string union, not our TS enum.
    if ((row.status as TreasuryRequestStatus) !== TreasuryRequestStatus.Submitted) {
      throw new BadRequestException("Cette demande a déjà été traitée");
    }
  }

  private async load(id: string): Promise<TreasuryRequest> {
    const [row] = await this.db
      .select()
      .from(treasuryRequests)
      .where(and(eq(treasuryRequests.id, id), isNull(treasuryRequests.deletedAt)))
      .limit(1);
    if (!row) throw new NotFoundException("Demande introuvable");
    return row;
  }

  private async byId(id: string): Promise<TreasuryRequestRow> {
    const [row] = await this.baseSelect().where(eq(treasuryRequests.id, id)).limit(1);
    if (!row) throw new NotFoundException("Demande introuvable");
    const [hydrated] = await this.withAttachments([row]);
    return hydrated;
  }

  /** Resolve the org name at emit time so notification bodies read naturally. */
  private async emit(
    event: string,
    row: TreasuryRequest,
    actorUserId: string,
    rejectionReason?: string,
  ): Promise<void> {
    const [org] = await this.db
      .select({ name: organizations.name })
      .from(organizations)
      .where(eq(organizations.id, row.orgId))
      .limit(1);

    const payload: TreasuryRequestEventPayload = {
      requestId: row.id,
      kind: row.kind,
      orgId: row.orgId,
      orgName: org?.name ?? null,
      label: row.label,
      amount: Number(row.amount),
      spendingEntityId: row.spendingEntityId,
      occurredOn: row.occurredOn,
      paymentMethod: row.paymentMethod,
      actorUserId,
      rejectionReason: rejectionReason ?? null,
    };
    this.events.emit(event, payload);
  }
}
