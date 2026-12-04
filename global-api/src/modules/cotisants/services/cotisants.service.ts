import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { type AuthenticatedUser } from "@common/auth/types";
import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  ilike,
  inArray,
  isNull,
  lte,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { user } from "@common/auth/entities/user.schema";

/** Aliased twice so one query can name both authors of a row. */
const recorder = alias(user, "recorder");
const editor = alias(user, "editor");
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { cotisants, type Cotisant } from "../entities/cotisant.schema";
import { cotisationUpgrades, type CotisationUpgrade } from "../entities/cotisation-upgrade.schema";
import { students, type Student } from "@modules/students/entities/student.schema";
import { hasLiveIdentitySql } from "@modules/students/entities/student-identity.schema";
import { StudentResolverService } from "@modules/students/services/student-resolver.service";
import {
  TREASURY_COTISATION_ARCHIVED,
  TREASURY_COTISATION_PAID,
  type CotisationArchivedPayload,
  type CotisationPaidPayload,
} from "@common/events/treasury.events";
import { CotisationBatchesService } from "@modules/treasury/transactions/services/cotisation-batches.service";
import { MandateService } from "@common/mandate/mandate.service";
import { toIsoDate, type IsoDate } from "@common/auth/charter-access";
import { canUnwindCotisation, isCotisationTreasuryAuthority } from "./cotisation-unwind";
import { paidAtFor } from "./cotisation-import-commit";
import {
  CotisantPaymentMethod,
  CotisationType,
  CotisantQueryDto,
  CotisantWithStudent,
  CotisationExtraPayment,
  CreateCotisantDto,
  RecordDoublonDto,
  TransferCotisationDto,
  UpdateCotisantDto,
  UpgradeCotisationDto,
} from "../dto/cotisant.dto";
import type { PaginatedResult } from "@common/dto/pagination.dto";

@Injectable()
export class CotisantsService {
  private readonly logger = new Logger(CotisantsService.name);

  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly resolver: StudentResolverService,
    private readonly events: EventEmitter2,
    private readonly batches: CotisationBatchesService,
    // From the @Global MandateModule. The one place the August cutover lives,
    // so the year a cotisation buys cannot drift from the one `/api/me` reports.
    private readonly mandate: MandateService,
  ) {}

  // ───────────────────────────────────────────────────────────
  // Reads
  // ───────────────────────────────────────────────────────────

  async distinctYears(): Promise<string[]> {
    const rows = await this.db
      .selectDistinct({ mandateYear: cotisants.mandateYear })
      .from(cotisants)
      .where(isNull(cotisants.archivedAt))
      .orderBy(desc(cotisants.mandateYear));
    return rows.map((r) => r.mandateYear);
  }

  async list(query: CotisantQueryDto): Promise<PaginatedResult<CotisantWithStudent>> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 50;
    const conditions: SQL[] = [isNull(cotisants.archivedAt)];
    if (query.batchId) conditions.push(eq(cotisants.batchId, query.batchId));
    if (query.paymentMethod) conditions.push(eq(cotisants.paymentMethod, query.paymentMethod));
    // `paidAt` is a timestamptz and the bounds are calendar days, so the upper
    // bound covers the whole day rather than stopping at its midnight.
    if (query.from) conditions.push(gte(cotisants.paidAt, new Date(`${query.from}T00:00:00`)));
    if (query.to) conditions.push(lte(cotisants.paidAt, new Date(`${query.to}T23:59:59.999`)));
    if (query.mandateYear) conditions.push(eq(cotisants.mandateYear, query.mandateYear));
    if (query.search) {
      const term = `%${query.search}%`;
      conditions.push(
        or(
          ilike(students.firstName, term),
          ilike(students.lastName, term),
          ilike(students.schoolEmail, term),
          ilike(students.normalizedFullName, `%${query.search.toLowerCase()}%`),
        )!,
      );
    }
    const where = and(...conditions);
    const [rows, totalRows] = await Promise.all([
      this.db
        .select({
          cotisant: cotisants,
          student: students,
          studentIsClaimed: hasLiveIdentitySql,
          recordedByName: recorder.name,
          updatedByName: editor.name,
          upgrade: cotisationUpgrades,
        })
        .from(cotisants)
        .innerJoin(students, eq(students.id, cotisants.studentId))
        .leftJoin(recorder, eq(recorder.id, cotisants.recordedBy))
        .leftJoin(editor, eq(editor.id, cotisants.updatedBy))
        .leftJoin(cotisationUpgrades, isUpgradeOf(cotisants.id))
        .where(where)
        .orderBy(desc(cotisants.createdAt))
        .limit(limit)
        .offset((page - 1) * limit),
      this.db
        .select({ count: sql<number>`count(*)::int` })
        .from(cotisants)
        .innerJoin(students, eq(students.id, cotisants.studentId))
        .where(where),
    ]);
    const total = totalRows[0]?.count ?? 0;
    const doublons = await this.doublonsOf(rows.map((r) => r.cotisant.id));
    const settled = await this.batches.settledBatchIds(
      rows
        .flatMap((r) => [
          r.cotisant.batchId,
          r.upgrade?.batchId ?? null,
          ...(doublons.get(r.cotisant.id) ?? []).map((d) => d.batchId),
        ])
        .filter((id): id is string => id !== null),
    );
    return {
      data: rows.map((r) =>
        toCotisantWithStudent(r.cotisant, r.student, r.studentIsClaimed, settled, {
          ...r,
          doublons: doublons.get(r.cotisant.id) ?? [],
        }),
      ),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 1,
    };
  }

  async findById(id: string): Promise<CotisantWithStudent> {
    const [row] = await this.db
      .select({
        cotisant: cotisants,
        student: students,
        studentIsClaimed: hasLiveIdentitySql,
        recordedByName: recorder.name,
        updatedByName: editor.name,
        upgrade: cotisationUpgrades,
      })
      .from(cotisants)
      .innerJoin(students, eq(students.id, cotisants.studentId))
      .leftJoin(recorder, eq(recorder.id, cotisants.recordedBy))
      .leftJoin(editor, eq(editor.id, cotisants.updatedBy))
      .leftJoin(cotisationUpgrades, isUpgradeOf(cotisants.id))
      .where(eq(cotisants.id, id))
      .limit(1);
    if (!row) throw new NotFoundException("Cotisation introuvable.");
    const doublons = (await this.doublonsOf([id])).get(id) ?? [];
    const settled = await this.batches.settledBatchIds(
      [
        row.cotisant.batchId,
        row.upgrade?.batchId ?? null,
        ...doublons.map((d) => d.batchId),
      ].filter((b): b is string => b !== null),
    );
    return toCotisantWithStudent(row.cotisant, row.student, row.studentIsClaimed, settled, {
      ...row,
      doublons,
    });
  }

  /**
   * The double payments of these cotisations, oldest first, by cotisation.
   * Read apart from the list query, whose join to `cotisation_upgrades` is one
   * to one and would repeat a cotisation once per double payment.
   */
  private async doublonsOf(cotisantIds: string[]): Promise<Map<string, CotisationUpgrade[]>> {
    const byCotisant = new Map<string, CotisationUpgrade[]>();
    if (cotisantIds.length === 0) return byCotisant;
    const rows = await this.db
      .select()
      .from(cotisationUpgrades)
      .where(
        and(
          inArray(cotisationUpgrades.cotisantId, cotisantIds),
          eq(cotisationUpgrades.kind, "DOUBLON"),
        ),
      )
      .orderBy(asc(cotisationUpgrades.paidAt));
    for (const r of rows)
      byCotisant.set(r.cotisantId, [...(byCotisant.get(r.cotisantId) ?? []), r]);
    return byCotisant;
  }

  /**
   * The live row behind a mutation, or 404.
   *
   * `findById` deliberately does not filter archived rows: `GET :id` should
   * still resolve one. Every write path must, though. Without this an archive
   * of an already-archived cotisation succeeded and re-emitted
   * TREASURY_COTISATION_ARCHIVED, bumping `archivedAt` to the new date and
   * re-running the batch recompute for a row that had already left it.
   *
   * This does not close the concurrent case (two simultaneous DELETEs both pass
   * the read), and does not need to: the compensating expense is idempotent
   * through `transactions_source_uniq` and a repeated open-batch recompute is
   * just a re-SUM.
   */
  private async findActiveById(id: string): Promise<CotisantWithStudent> {
    const row = await this.findById(id);
    if (row.archivedAt) {
      throw new NotFoundException("Cotisation introuvable ou déjà supprimée.");
    }
    return row;
  }

  /**
   * Used internally and by the rosters cotisation-status join: was the
   * student a paying member for the given BDE mandate?
   */
  async findByStudentAndMandate(studentId: string, mandateYear: string): Promise<Cotisant | null> {
    const [row] = await this.db
      .select()
      .from(cotisants)
      .where(
        and(
          eq(cotisants.studentId, studentId),
          eq(cotisants.mandateYear, mandateYear),
          isNull(cotisants.archivedAt),
        ),
      )
      .limit(1);
    return row ?? null;
  }

  /**
   * Cotisation status for the mobile BDE card, and the one entitlement check
   * behind partner offers, cotisants-only events and the door scan. The row is
   * looked up on the 1 Sept → 31 Aug calendar (the exercice window, which is
   * also Article 60's full cotisation), then held to its own end date, so a
   * lapsed demi stops counting the day after it ends.
   */
  async cardStatus(
    studentId: string,
    now: Date = new Date(),
  ): Promise<{ isCotisant: boolean; expiresAt: string | null }> {
    const row = await this.findByStudentAndMandate(studentId, this.mandate.exerciceYearOn(now));
    const validUntil = row ? cotisationValidUntil(row) : null;
    return validUntil && toIsoDate(now) <= validUntil
      ? { isCotisant: true, expiresAt: validUntil }
      : { isCotisant: false, expiresAt: null };
  }

  // ───────────────────────────────────────────────────────────
  // Writes
  // ───────────────────────────────────────────────────────────

  async create(dto: CreateCotisantDto, actor: AuthenticatedUser): Promise<CotisantWithStudent> {
    const recordedBy = actor.sub;
    const studentId = await this.resolveStudentForCreate(dto, actor);
    // Snapshotted at creation, never joined at read time, so a later price
    // change cannot restate this payment or the ledger line built from it.
    const amount = await this.batches.priceFor(dto.cotisationType ?? null);
    const { paidAt, mandateYear } = await this.paymentPeriod(dto, studentId, actor);
    try {
      const [row] = await this.db
        .insert(cotisants)
        .values({
          studentId,
          mandateYear,
          paidAt,
          paymentMethod: dto.paymentMethod,
          cotisationType: dto.cotisationType ?? null,
          amount,
          notes: dto.notes ?? null,
          recordedBy,
        })
        .returning();
      await this.emitPaid(row);
      return this.findById(row.id);
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new ConflictException(
          `Cette personne a déjà une cotisation pour le mandat ${mandateYear}. Enregistre plutôt un 2e paiement.`,
        );
      }
      throw err;
    }
  }

  /**
   * When the money was handed over, and therefore which mandate it buys.
   *
   * The year is DERIVED here and asked for nowhere, because it is not an
   * independent fact: a cotisation buys the mandate that was running on the day
   * it was paid. It used to be a free-text field next to the payment, which
   * could disagree with it, and `mandateYear` is the entitlement column
   * `cardStatus` reads, so a wrong one hands out a valid BDE card for a year
   * nobody paid for.
   *
   * Three sources, in order of authority:
   *
   * - A correction inherits BOTH from the row it replaces. Deriving the year
   *   afresh would be almost always identical and silently wrong for the rows
   *   created while the year was still typed by hand, and a correction must
   *   land on the same entitlement by definition.
   * - The treasurer may state the day. That is `treasury` WRITE, not the stand:
   *   the day chooses the compta batch, the date on the ledger line and now the
   *   entitlement, which is why the public create route was deliberately unable
   *   to back-date at all until this.
   * - Otherwise it is now, the counter flow.
   *
   * `currentBdeMandate` and not `mandateYearOn`: this is the entitlement
   * question ("whose mandate does this card belong to?"), which rolls over in
   * August, not the accounting-period question. See the doc block on
   * `MandateService.mandateYearOn` for why those two differ Feb to Aug.
   */
  private async paymentPeriod(
    dto: CreateCotisantDto,
    studentId: string,
    actor: AuthenticatedUser,
  ): Promise<{ paidAt: Date; mandateYear: string }> {
    if (dto.correctsId) return this.correctedPeriod(dto.correctsId, studentId);
    const paidAt = this.paymentDay(dto.paidOn, actor);
    return { paidAt, mandateYear: this.mandate.currentBdeMandate(paidAt) };
  }

  /**
   * Now at the stand, or the day the treasurer states. Shared by `create`,
   * `upgrade` and `recordDoublon`, so none is a way for the stand to back-date
   * a payment.
   */
  private paymentDay(paidOn: string | undefined, actor: AuthenticatedUser): Date {
    if (paidOn === undefined) return new Date();
    if (!isCotisationTreasuryAuthority(actor)) {
      throw new ForbiddenException(
        "Seul le trésorier peut enregistrer une cotisation à une autre date qu'aujourd'hui.",
      );
    }
    return this.parsePaymentDay(paidOn);
  }

  /**
   * A payment day from a request, as an instant. Shared by the create form and
   * `updatePaidDate` so the two cannot disagree about what a usable date is.
   *
   * Noon UTC (`paidAtFor`) rather than midnight, so the Paris calendar day the
   * batch is keyed on is the day that was typed, whatever the offset.
   */
  private parsePaymentDay(paidOn: string): Date {
    const paidAt = paidAtFor(paidOn);
    if (Number.isNaN(paidAt.getTime())) throw new BadRequestException("Date invalide.");
    if (paidAt.getTime() > Date.now()) {
      throw new BadRequestException("La date de paiement ne peut pas être dans le futur.");
    }
    return paidAt;
  }

  /**
   * Payment date and mandate year for a correction: the archived original's, so
   * the re-recorded payment lands in that day's batch instead of today's and
   * buys exactly the entitlement it replaces.
   *
   * This is not the caller-supplied date `createForImport` warns about: the
   * date is read from a real payment, never taken from the request. It is
   * bounded further to the same person and to the re-record that immediately
   * follows the archive (any row for them recorded since means it was already
   * corrected), so an old archived row cannot be replayed into extra back-dated
   * payments. Keyed on `createdAt`, not the date, because `updatePaidDate` can
   * move the replacement's date afterwards.
   */
  private async correctedPeriod(
    correctsId: string,
    studentId: string,
  ): Promise<{ paidAt: Date; mandateYear: string }> {
    const [original] = await this.db
      .select()
      .from(cotisants)
      .where(eq(cotisants.id, correctsId))
      .limit(1);
    if (!original?.archivedAt || original.studentId !== studentId) {
      throw new BadRequestException("Cotisation à corriger introuvable ou pas encore archivée.");
    }
    const [corrected] = await this.db
      .select({ id: cotisants.id })
      .from(cotisants)
      .where(and(eq(cotisants.studentId, studentId), gt(cotisants.createdAt, original.archivedAt)))
      .limit(1);
    if (corrected) throw new ConflictException("Cette cotisation a déjà été corrigée.");
    return { paidAt: original.paidAt, mandateYear: original.mandateYear };
  }

  /**
   * Record a cotisation that was collected on paper, on the day it was collected.
   *
   * The rentrée sheet spans several permanence days, and the date is not a
   * formality: `claimBatch` groups by (payment date, method), so it chooses the
   * treasury batch, the date on the compta détaillée line, and the day the
   * caisse is credited for a cash payment. Importing everything as "today" would
   * post a week of takings to one arbitrary date.
   *
   * `paidAt` deliberately lives HERE and not on `CreateCotisantDto`. The public
   * create route is open to every BDE account for the permanence stand, and a
   * caller-supplied date there would let anyone back-date a payment into an
   * accounting period that is already closed. This method is reachable only from
   * the BDI-only import.
   *
   * The student is already resolved: the import decided who this is, with a human
   * confirming anything that was not unambiguous, so there is no find-or-create
   * here at all.
   */
  async createForImport(input: {
    studentId: string;
    mandateYear: string;
    paidAt: Date;
    paymentMethod: CotisantPaymentMethod;
    cotisationType: CotisationType | null;
    notes?: string | null;
    recordedBy: string;
  }): Promise<Cotisant> {
    // Same snapshot rule as the stand: the price is stamped at creation from
    // app_settings and never joined at read time, so a later price change cannot
    // restate this payment or the ledger line built from it.
    const amount = await this.batches.priceFor(input.cotisationType);
    const [row] = await this.db
      .insert(cotisants)
      .values({
        studentId: input.studentId,
        mandateYear: input.mandateYear,
        paidAt: input.paidAt,
        paymentMethod: input.paymentMethod,
        cotisationType: input.cotisationType,
        amount,
        notes: input.notes ?? null,
        recordedBy: input.recordedBy,
      })
      .returning();
    await this.emitPaid(row);
    return row;
  }

  /**
   * Annotate a recorded cotisation. `notes` ONLY, deliberately.
   *
   * The three fields that used to live here are gone because none of them can
   * be corrected in place without lying to the ledger:
   *
   * - `cotisationType` would have to re-stamp `amount`, and `priceFor` reads
   *   TODAY's app_settings. There is no price history, so correcting a
   *   September row in February restates it at February's tariff and the
   *   recompute rewrites September's ledger line with it. The `amount` snapshot
   *   exists precisely to stop that.
   * - `paymentMethod` would have to move the row between batches. Detaching and
   *   re-claiming can orphan the payment from every ledger line (the emitter
   *   swallows listener failures), double-count it if a verify lands in the gap,
   *   or fork a second line when the target day's batch is itself locked.
   * - `mandateYear` is the entitlement field, not a money field: `cardStatus`
   *   reads it, so rolling a row forward hands out a valid BDE card for a year
   *   nobody paid for, with no treasury signal at all. It also hits the partial
   *   unique index, which this method does not translate to a 409.
   *
   * The correct primitive for "this payment was wrong" already exists and is
   * the one the UI now uses: archive, then record it again. That shrinks an open
   * batch or posts a compensating expense on a settled one, and re-records it on
   * the original payment day (`correctsId`) at today's price. Do not re-add these fields here.
   */
  async update(id: string, dto: UpdateCotisantDto, actorId: string): Promise<CotisantWithStudent> {
    await this.findActiveById(id);
    if (dto.notes === undefined) return this.findById(id);
    await this.db
      .update(cotisants)
      .set({ notes: dto.notes || null, updatedAt: new Date(), updatedBy: actorId })
      .where(eq(cotisants.id, id));
    return this.findById(id);
  }

  /**
   * Move a cotisation to the day it was really paid, in place.
   *
   * The date is half of the batch key (day, method), so this is a move between
   * compta lines, not a column edit: the row joins the target day's open batch
   * and both lines are recomputed from their live members, exactly as the
   * paid/archive listeners do. Amount, method, type and year are untouched.
   *
   * Refused once the current batch is settled. Leaving a verified line has to
   * post a compensating expense, and those are keyed one per cotisation
   * (`transactions_source_uniq`), so a row that left two settled lines in its
   * life would have its second reversal silently deduplicated away. Archive
   * then re-record handles a settled batch correctly.
   *
   * Treasurer only, by the route's `@RequireGrant("treasury", WRITE)`.
   */
  async updatePaidDate(id: string, paidOn: string): Promise<CotisantWithStudent> {
    const existing = await this.findActiveById(id);
    const paidAt = this.parsePaymentDay(paidOn);
    if (await this.batches.isBatchSettled(existing.batchId)) {
      throw new ConflictException(
        "La ligne de compta de cette cotisation est déjà validée. Archive-la puis ressaisis-la.",
      );
    }

    const target = await this.batches.claimBatch({
      cotisantId: id,
      paidAt,
      paymentMethod: existing.paymentMethod,
      amount: existing.amount,
    });
    // Linked BEFORE the recomputes, which sum by `batch_id`.
    await this.db
      .update(cotisants)
      .set({
        paidAt,
        batchId: target?.batchId ?? null,
        paidViaTransactionId: target?.transactionId ?? null,
      })
      .where(eq(cotisants.id, id));
    if (existing.batchId && existing.batchId !== target?.batchId) {
      await this.batches.recompute(existing.batchId);
    }
    if (target) await this.batches.recompute(target.batchId);
    return this.findById(id);
  }

  /**
   * Top a demi cotisation up to full (GENERAL-96). The student pays a second
   * demi and the cotisation counts as full from then on, 1 Sept to 31 Aug
   * (`cotisationValidUntil`), which is how a semestre impair demi is renewed.
   *
   * That second demi is a payment of its own day and method, so it joins that
   * day's batch the way a new cotisation would, while the first stays in the
   * line it was counted in, settled or not. Neither line is restated.
   *
   * The price is the demi price of the day, NOT full minus demi: the bureau's
   * rule (2026-10-02) is that going full costs another demi, so two demis can
   * add up to more than one full. Snapshotted at the counter like `create`.
   */
  async upgrade(
    id: string,
    dto: UpgradeCotisationDto,
    actor: AuthenticatedUser,
  ): Promise<CotisantWithStudent> {
    const existing = await this.findActiveById(id);
    if (existing.cotisationType !== CotisationType.DEMI) {
      throw new ConflictException("Cette cotisation est déjà complète.");
    }
    const paidAt = this.paymentDay(dto.paidOn, actor);
    if (toIsoDate(paidAt) < toIsoDate(existing.paidAt)) {
      throw new BadRequestException(
        "Le complément ne peut pas être payé avant la demi-cotisation elle-même.",
      );
    }
    const amount = await this.batches.priceFor(CotisationType.DEMI);

    let upgrade: CotisationUpgrade;
    try {
      upgrade = await this.db.transaction(async (tx) => {
        const [row] = await tx
          .insert(cotisationUpgrades)
          .values({
            cotisantId: id,
            kind: "UPGRADE",
            paidAt,
            paymentMethod: dto.paymentMethod,
            amount,
            recordedBy: actor.sub,
          })
          .returning();
        await tx
          .update(cotisants)
          .set({ cotisationType: CotisationType.FULL, updatedAt: new Date(), updatedBy: actor.sub })
          .where(eq(cotisants.id, id));
        return row;
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new ConflictException("Cette cotisation a déjà été complétée.");
      }
      throw err;
    }

    await this.fileExtraPayment(upgrade);
    return this.findById(id);
  }

  /**
   * Somebody paid again for a cotisation they already hold (GENERAL-141). The
   * bureau keeps the money (Mikael, 2026-10-12), so this is income like any
   * other: it joins its own day's compta line, exactly as a top-up does. Unlike
   * a top-up it changes nothing about the cotisation itself, and there can be
   * several.
   *
   * Before this, the register's one-cotisation-per-person rule left no place
   * for the money but a ghost fiche named "NON DEFINI n".
   *
   * Same day rule as create and the top-up: today at the stand, a stated day
   * for the treasurer. No ordering against the first payment: either may be the
   * one recorded first.
   */
  async recordDoublon(
    id: string,
    dto: RecordDoublonDto,
    actor: AuthenticatedUser,
  ): Promise<CotisantWithStudent> {
    const existing = await this.findActiveById(id);
    const paidAt = this.paymentDay(dto.paidOn, actor);
    // Snapshotted at the counter like every other payment here.
    const amount = await this.batches.priceFor(dto.cotisationType ?? existing.cotisationType);
    const [doublon] = await this.db
      .insert(cotisationUpgrades)
      .values({
        cotisantId: id,
        kind: "DOUBLON",
        paidAt,
        paymentMethod: dto.paymentMethod,
        amount,
        recordedBy: actor.sub,
      })
      .returning();
    await this.fileExtraPayment(doublon);
    return this.findById(id);
  }

  /**
   * Move this cotisation's payment onto another person's cotisation as a double
   * payment, and archive this one (GENERAL-141).
   *
   * For the "NON DEFINI n" fiches: a second payment parked on a placeholder
   * person because the register could not take two from one. The payment keeps
   * its day, method, amount, author and `batch_id`, so its compta line keeps its
   * total and its "N x" count, verified or not. The archive event is
   * deliberately NOT emitted: it would shrink the line or post a dépense
   * d'annulation for money that was kept. Both writes are one transaction, so
   * the line is never one payment short in between (and `recompute` would retire
   * it if it were the only member).
   *
   * Treasurer only, by the route's grant: it reattributes money in lines that
   * may already be signed off. The ghost fiche itself is left to the BDI
   * duplicates queue, like any other.
   */
  async transferAsDoublon(id: string, dto: TransferCotisationDto): Promise<CotisantWithStudent> {
    const source = await this.findActiveById(id);
    const target = await this.findActiveById(dto.targetCotisantId);
    if (target.id === source.id) {
      throw new BadRequestException("Choisis la cotisation d'une autre personne.");
    }
    if (target.mandateYear !== source.mandateYear) {
      throw new BadRequestException(
        `Cette cotisation est pour le mandat ${source.mandateYear}, celle choisie pour ${target.mandateYear}.`,
      );
    }
    if (source.upgrade || source.doublons.length > 0) {
      throw new ConflictException(
        "Cette cotisation porte déjà un complément ou un 2e paiement, elle ne peut pas être rattachée.",
      );
    }
    const { amount, paymentMethod } = source;
    if (!amount || !paymentMethod) {
      throw new ConflictException(
        "Cette cotisation n'a pas de montant ou de moyen de paiement enregistré, elle ne peut pas être rattachée.",
      );
    }

    await this.db.transaction(async (tx) => {
      const [archived] = await tx
        .update(cotisants)
        .set({ archivedAt: new Date() })
        .where(and(eq(cotisants.id, id), isNull(cotisants.archivedAt)))
        .returning({ id: cotisants.id });
      if (!archived) throw new NotFoundException("Cotisation introuvable ou déjà supprimée.");
      await tx.insert(cotisationUpgrades).values({
        cotisantId: target.id,
        kind: "DOUBLON",
        paidAt: source.paidAt,
        paymentMethod,
        amount,
        batchId: source.batchId,
        recordedBy: source.recordedBy,
      });
    });
    return this.findById(target.id);
  }

  /**
   * File a payment beyond the cotisation's own one into its day's compta line:
   * claim the batch, link it BEFORE the recompute, which sums by `batch_id`.
   */
  private async fileExtraPayment(payment: CotisationUpgrade): Promise<void> {
    const batch = await this.batches.claimBatch({
      cotisantId: payment.id,
      paidAt: payment.paidAt,
      paymentMethod: payment.paymentMethod,
      amount: payment.amount,
    });
    if (!batch) return;
    await this.db
      .update(cotisationUpgrades)
      .set({ batchId: batch.batchId })
      .where(eq(cotisationUpgrades.id, payment.id));
    await this.batches.recompute(batch.batchId);
  }

  /**
   * Archive a cotisation, reversing it in the ledger.
   *
   * Open batch: any BDE account, because the stand has to be able to undo its
   * own typos. Settled batch: the bureau tier or the treasurer, because the
   * reversal lands as a compensating expense in accounts already signed off.
   * See `canUnwindCotisation`.
   */
  async archive(id: string, actor: AuthenticatedUser): Promise<CotisantWithStudent> {
    const existing = await this.findActiveById(id);
    // The top-up and any double payment leave with their cotisation.
    const extra = [...(existing.upgrade ? [existing.upgrade] : []), ...existing.doublons];

    // Any payment's line being settled makes this a reversal in signed-off
    // accounts.
    const settled = (
      await Promise.all(
        [existing.batchId, ...extra.map((p) => p.batchId)].map((b) =>
          this.batches.isBatchSettled(b),
        ),
      )
    ).some(Boolean);
    if (!canUnwindCotisation(actor, settled)) {
      throw new ForbiddenException(
        "Cette cotisation a déjà été validée en comptabilité. Demande au trésorier ou au BDI de l'annuler.",
      );
    }
    const [row] = await this.db
      .update(cotisants)
      .set({ archivedAt: new Date() })
      .where(eq(cotisants.id, id))
      .returning();

    const claimantLabel =
      `${existing.student?.firstName ?? ""} ${existing.student?.lastName ?? ""}`.trim();
    await this.emitTreasury(TREASURY_COTISATION_ARCHIVED, {
      cotisantId: id,
      batchId: row.batchId,
      amount: row.amount,
      claimantLabel,
    } satisfies CotisationArchivedPayload);
    for (const payment of extra) {
      // Each further payment leaves its own day's line the same way. Its id, not
      // the cotisation's, keys the compensating expense, so a cotisation whose
      // lines are all settled gets one reversal each rather than one deduplicated.
      await this.emitTreasury(TREASURY_COTISATION_ARCHIVED, {
        cotisantId: payment.id,
        batchId: payment.batchId,
        amount: payment.amount,
        claimantLabel,
      } satisfies CotisationArchivedPayload);
    }

    return this.findById(id);
  }

  /** Write back the batch link once the treasury has placed the payment. */
  async attachBatch(cotisantId: string, batchId: string, transactionId: string): Promise<void> {
    await this.db
      .update(cotisants)
      .set({ batchId, paidViaTransactionId: transactionId })
      .where(eq(cotisants.id, cotisantId));
  }

  private async emitPaid(row: typeof cotisants.$inferSelect): Promise<void> {
    await this.emitTreasury(TREASURY_COTISATION_PAID, {
      cotisantId: row.id,
      studentId: row.studentId,
      mandateYear: row.mandateYear,
      paidAt: row.paidAt,
      amount: row.amount,
      paymentMethod: row.paymentMethod,
      cotisationType: row.cotisationType,
      transactionId: null,
    } satisfies CotisationPaidPayload);
  }

  /**
   * `emitAsync` rather than `emit`, and awaited.
   *
   * The other treasury emitters are fire-and-forget, which means a throwing
   * listener becomes an unhandled rejection: the cotisation saves, no ledger
   * line appears, and nothing surfaces or retries. Awaiting surfaces the failure
   * in the logs; the catch keeps a treasury problem from failing the payment
   * itself, which is the more important record.
   */
  private async emitTreasury(event: string, payload: object): Promise<void> {
    try {
      await this.events.emitAsync(event, payload);
    } catch (err) {
      this.logger.error(
        `Cotisation treasury sync failed for ${event}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * Either trust the `studentId` picked from the search endpoint, or run the
   * resolver to find/create one. Returns the resolved id or throws 409 on
   * ambiguity.
   *
   * The identity-fields branch is the stand's "pas encore de compte": it creates
   * a ghost fiche (`COTISATION`), the same kind the paper import leaves, which
   * the BDI duplicates queue pairs with the account once its owner signs up.
   * Open to every BDE account because that is who holds the stand, and bounded
   * so it can ONLY create:
   *
   * - `allowNameMatch: false`, so a name never lands the payment on someone
   *   else's record, and no 409 ever hands candidate rows (phone, birth date)
   *   back to a stand login. The staffer already searched before choosing this.
   * - no email, so nothing is written to the resolver's `school_email` key (see
   *   the DTO). With no email and no matricule the resolver can only insert.
   * - a ghost cannot be taken over by a sign-in: the auto-claim also runs with
   *   `allowNameMatch: false` (the pre-prod audit's blocker was exactly a
   *   cash-desk ghost claimed by name), so only a BDI merge absorbs it.
   */
  private async resolveStudentForCreate(
    dto: CreateCotisantDto,
    actor: AuthenticatedUser,
  ): Promise<string> {
    if (dto.studentId) {
      // Checked rather than trusted: an unknown id used to surface as a foreign
      // key 500. Now that any BDE account can post here, it is a 404 the toast
      // can actually show.
      const [student] = await this.db
        .select({ id: students.id })
        .from(students)
        .where(and(eq(students.id, dto.studentId), isNull(students.archivedAt)))
        .limit(1);
      if (!student) {
        throw new NotFoundException("Étudiant introuvable. Sélectionne-le dans la liste.");
      }
      return student.id;
    }

    const firstName = dto.firstName?.trim();
    const lastName = dto.lastName?.trim();
    if (!firstName || !lastName) {
      throw new BadRequestException(
        "Choisis un étudiant existant, ou renseigne au moins le prénom et le nom.",
      );
    }
    const outcome = await this.resolver.resolveOrCreate({
      firstName,
      lastName,
      phone: dto.phone?.trim() || null,
      filiereId: dto.filiereId ?? null,
      promotion: dto.promotion ?? null,
      allowNameMatch: false,
      createdVia: "COTISATION",
      createdBy: actor.sub,
    });
    // Unreachable with no email, no matricule and no name match, and never
    // worth answering with the candidate rows to a stand login if it ever is.
    if (outcome.kind !== "created" && outcome.kind !== "matched") {
      throw new ConflictException("Impossible de créer la fiche, préviens le BDI.");
    }
    return outcome.student.id;
  }
}

function toCotisantWithStudent(
  c: Cotisant,
  s: Student,
  isClaimed: boolean,
  settledBatchIds: Set<string>,
  names: {
    recordedByName: string | null;
    updatedByName: string | null;
    upgrade: CotisationUpgrade | null;
    doublons: CotisationUpgrade[];
  } = {
    recordedByName: null,
    updatedByName: null,
    upgrade: null,
    doublons: [],
  },
): CotisantWithStudent {
  const payment = (p: CotisationUpgrade): CotisationExtraPayment => ({
    id: p.id,
    paidAt: p.paidAt,
    paymentMethod: p.paymentMethod as CotisantPaymentMethod,
    amount: p.amount,
    batchId: p.batchId,
    batchLocked: p.batchId !== null && settledBatchIds.has(p.batchId),
  });
  return {
    id: c.id,
    mandateYear: c.mandateYear,
    paidAt: c.paidAt,
    paymentMethod: c.paymentMethod as CotisantPaymentMethod | null,
    cotisationType: c.cotisationType as CotisationType | null,
    amount: c.amount,
    batchId: c.batchId,
    batchLocked: c.batchId !== null && settledBatchIds.has(c.batchId),
    paidViaTransactionId: c.paidViaTransactionId,
    recordedBy: c.recordedBy,
    recordedByName: names.recordedByName,
    updatedAt: c.updatedAt,
    updatedBy: c.updatedBy,
    updatedByName: names.updatedByName,
    notes: c.notes,
    createdAt: c.createdAt,
    archivedAt: c.archivedAt,
    upgrade: names.upgrade ? payment(names.upgrade) : null,
    doublons: names.doublons.map(payment),
    student: {
      id: s.id,
      firstName: s.firstName,
      lastName: s.lastName,
      schoolEmail: s.schoolEmail,
      personalEmail: s.personalEmail,
      bdeEmail: s.bdeEmail,
      filiereId: s.filiereId,
      promotion: s.promotion,
      isClaimed,
    },
  };
}

/**
 * The one-to-one join to a cotisation's top-up. Double payments share the table
 * and are many per cotisation, so they must never reach this join: they would
 * repeat the cotisation once each. See `doublonsOf`.
 */
function isUpgradeOf(cotisantId: typeof cotisants.id): SQL {
  return and(
    eq(cotisationUpgrades.cotisantId, cotisantId),
    eq(cotisationUpgrades.kind, "UPGRADE"),
  )!;
}

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: string }).code === "23505"
  );
}

/**
 * The last day a cotisation is valid, per Article 60 of the statuts:
 *
 * - full: 1 Sept → 31 Aug;
 * - demi, semestre impair: 1 Sept → 1 March;
 * - demi, semestre pair: 31 Dec → 31 Aug.
 *
 * A NULL type predates the column and is priced as full by `priceFor`, so it
 * is valid as full here too.
 */
function cotisationValidUntil(
  row: Pick<Cotisant, "mandateYear" | "paidAt" | "cotisationType">,
): IsoDate {
  const start = Number(row.mandateYear.slice(0, 4));
  if (row.cotisationType !== "DEMI") return `${start + 1}-08-31`;
  // ponytail: no column records which semester a demi buys, so it is read off the
  // payment day. A demi pre-paid for the even semester before 31 Dec reads as odd;
  // add a semester column if the stand ever sells those.
  return toIsoDate(row.paidAt) < `${start}-12-31` ? `${start + 1}-03-01` : `${start + 1}-08-31`;
}
