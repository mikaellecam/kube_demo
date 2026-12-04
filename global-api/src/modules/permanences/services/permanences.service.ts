import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { and, asc, desc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import type { AuthenticatedUser } from "@common/auth/types";
import { events } from "@modules/events/entities/event.schema";
import {
  permanenceParticipants,
  permanencePayments,
  permanenceSessions,
  type PermanenceSession,
} from "../entities/permanence.schema";
import { canReopenPermanenceSession, isStale, staleAt } from "./permanence-session";
import {
  mapParticipantRows,
  participantKey,
  suggestParticipantMapping,
  type ParsedParticipant,
  type ParticipantColumnMapping,
  type SkippedRow,
} from "./permanence-import-parse";
import { parseWorkbook, type FullNameOrder, type ParsedSheet } from "@common/spreadsheet/workbook";

/** Written into `closed_by` when the lazy auto-close stamped the session. */
export const SYSTEM_ACTOR = "system:permanence";

const ACCEPTED_EXTENSIONS = [".xlsx", ".xls", ".csv", ".tsv", ".txt"];

export interface ImportPreview {
  sheets: { name: string; headers: string[]; rowCount: number }[];
  mapping: ParticipantColumnMapping;
  rows: (ParsedParticipant & { alreadyImported: boolean })[];
  skipped: SkippedRow[];
  counts: { total: number; toCreate: number; duplicates: number; skipped: number };
}

export interface ImportResultSummary {
  created: number;
  duplicates: number;
  skipped: number;
  total: number;
}

/**
 * Drop keys whose value is undefined, so a partial mapping from the form
 * overlays the suggestion instead of blanking the fields it does not mention.
 */
function stripUndefined<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}

export interface EventSummaryRow {
  eventId: string;
  title: string;
  startsAt: Date;
  moderationStatus: string;
  spendingEntityId: string | null;
  participantCount: number;
  paidCount: number;
  collected: string;
  expected: string;
}

export interface SessionRow {
  id: string;
  eventId: string;
  eventTitle: string;
  openedAt: Date;
  openedBy: string;
  closedAt: Date | null;
  closedBy: string | null;
  importedAt: Date | null;
  paymentCount: number;
  total: string;
  spendingEntityId: string | null;
}

export interface ParticipantRow {
  id: string;
  studentId: string | null;
  firstName: string;
  lastName: string;
  promotion: string | null;
  status: string;
  expectedAmount: string | null;
  notes: string | null;
  paymentId: string | null;
  paidAmount: string | null;
  paymentMethod: string | null;
  paidAt: Date | null;
  recordedBy: string | null;
  paymentNotes: string | null;
  paymentSessionId: string | null;
}

/**
 * Owns `permanence_participants`, `permanence_sessions` and
 * `permanence_payments`: the stand side of an event permanence.
 *
 * Deliberately grant-less at the controller, gated by group alone, for the same
 * reason the cotisant register is. What bounds it lives here instead: every
 * payment stamps `recordedBy`, a participant can only be paid once, and nothing
 * reaches compta détaillée until a `treasury` WRITE holder imports the session.
 *
 * This service never writes `transactions`, `cash_movements` or
 * `permanence_batches`. The treasury module owns those and calls back into
 * `markImported` / `clearImported`, the same way `CotisationPaidListener` calls
 * `CotisantsService.attachBatch`.
 */
@Injectable()
export class PermanencesService {
  constructor(@Inject(DATABASE_CONNECTION) private readonly db: Database) {}

  // ── Events ───────────────────────────────────────────────────────────────

  /**
   * Every event that has a permanence, newest first.
   *
   * An event qualifies by having participants, so the zone needs no enabled flag
   * and `events` needs no new column: importing the list is what creates it.
   */
  async listEvents(): Promise<EventSummaryRow[]> {
    await this.settleStale();
    return this.db
      .select({
        eventId: events.id,
        title: events.title,
        startsAt: events.startsAt,
        moderationStatus: events.moderationStatus,
        spendingEntityId: events.spendingEntityId,
        participantCount: sql<number>`count(distinct ${permanenceParticipants.id})::int`,
        paidCount: sql<number>`count(distinct ${permanencePayments.id})::int`,
        collected: sql<string>`coalesce(sum(${permanencePayments.amount}::numeric), 0)::text`,
        expected: sql<string>`coalesce(sum(${permanenceParticipants.expectedAmount}::numeric), 0)::text`,
      })
      .from(permanenceParticipants)
      .innerJoin(events, eq(events.id, permanenceParticipants.eventId))
      .leftJoin(
        permanencePayments,
        and(
          eq(permanencePayments.participantId, permanenceParticipants.id),
          isNull(permanencePayments.deletedAt),
        ),
      )
      .where(and(isNull(permanenceParticipants.deletedAt), isNull(events.deletedAt)))
      .groupBy(events.id)
      .orderBy(desc(events.startsAt));
  }

  /**
   * The owning event's identity, for the page header. Separate from
   * `listEvents` because an event with no participants yet has no row there,
   * and that is exactly the state somebody lands in before the first import.
   */
  async eventHeader(
    eventId: string,
  ): Promise<{ id: string; title: string; startsAt: Date; spendingEntityId: string | null }> {
    const [row] = await this.db
      .select({
        id: events.id,
        title: events.title,
        startsAt: events.startsAt,
        spendingEntityId: events.spendingEntityId,
      })
      .from(events)
      .where(and(eq(events.id, eventId), isNull(events.deletedAt)))
      .limit(1);
    if (!row) throw new NotFoundException("Événement introuvable.");
    return row;
  }

  // ── Excel import of the accepted list ────────────────────────────────────

  private read(file: Express.Multer.File | undefined): ParsedSheet[] {
    if (!file) throw new BadRequestException("Aucun fichier reçu.");
    const name = (file.originalname || "").toLowerCase();
    if (!ACCEPTED_EXTENSIONS.some((ext) => name.endsWith(ext))) {
      throw new BadRequestException("Format non géré. Envoie un fichier .xlsx, .xls ou .csv.");
    }
    let sheets: ParsedSheet[];
    try {
      sheets = parseWorkbook(file.buffer);
    } catch {
      // The parser sees whatever was handed over. A corrupt file is a bad
      // request, not a 500 that pages someone.
      throw new BadRequestException("Fichier illisible. Vérifie qu'il s'ouvre bien dans Excel.");
    }
    if (sheets.length === 0) {
      // The reader takes the first row with at least two filled cells as the
      // header, so a sheet that is one bare column of names reads as empty. Say
      // that, rather than leaving somebody staring at a file that looks fine.
      throw new BadRequestException(
        "Aucune ligne exploitable. Vérifie que le fichier a une ligne d'en-tête et au moins deux colonnes.",
      );
    }
    return sheets;
  }

  /**
   * Inspect an upload: sheets, headers, a suggested mapping and, once a mapping
   * is chosen, the rows that would be created. Stores nothing.
   *
   * The file is posted here and then posted again to commit, rather than the
   * parsed rows travelling back up as JSON. Several hundred rows would blow the
   * body limit, and this keeps the server free of temporary upload state between
   * the two steps. Same call as the cotisation and TD imports.
   */
  async previewImport(
    eventId: string,
    file: Express.Multer.File | undefined,
    mapping: Partial<ParticipantColumnMapping>,
  ): Promise<ImportPreview> {
    const sheets = this.read(file);
    const sheet = mapping.sheetName
      ? (sheets.find((s) => s.name === mapping.sheetName) ?? sheets[0])
      : sheets[0];

    const suggested = suggestParticipantMapping(sheet);
    const effective: ParticipantColumnMapping = {
      ...suggested,
      ...stripUndefined(mapping),
      sheetName: sheet.name,
    };

    const { rows, skipped } = mapParticipantRows(sheet, effective);

    // Check against what is already there, so a re-run of the same file reports
    // "already in the list" instead of quietly doubling it. The name-only rows
    // this import creates are not covered by any unique index, so this is the
    // only thing standing between the crew and two of everybody.
    const existing = await this.existingKeys(eventId);
    let duplicates = 0;
    const preview = rows.map((r) => {
      const alreadyImported = existing.has(participantKey(r.firstName, r.lastName, r.promotion));
      if (alreadyImported) duplicates += 1;
      return { ...r, alreadyImported };
    });

    return {
      sheets: sheets.map((s) => ({ name: s.name, headers: s.headers, rowCount: s.rows.length })),
      mapping: effective,
      rows: preview,
      skipped,
      counts: {
        total: rows.length,
        toCreate: rows.length - duplicates,
        duplicates,
        skipped: skipped.length,
      },
    };
  }

  /**
   * Create the participants. Idempotent by (normalized name, promotion) against
   * what the event already has, so re-running the same sheet is a no-op rather
   * than a second copy of the list.
   *
   * Creates NO students, ever. An imported line is a name, a surname and a promo.
   * That is what keeps this route at BDE-staff level rather than `@BdiOnly()`,
   * and `grant-coverage.spec.ts` walks the module to pin it.
   */
  async commitImport(
    eventId: string,
    file: Express.Multer.File | undefined,
    dto: {
      status?: string;
      expectedAmount?: number;
      sheetName?: string;
      nameMode?: "SPLIT" | "FULL";
      firstNameColumn?: string;
      lastNameColumn?: string;
      fullNameColumn?: string;
      nameOrder?: FullNameOrder;
      promotionColumn?: string;
    },
    user: AuthenticatedUser,
  ): Promise<ImportResultSummary> {
    const sheets = this.read(file);
    const sheet = dto.sheetName
      ? (sheets.find((s) => s.name === dto.sheetName) ?? sheets[0])
      : sheets[0];
    const mapping: ParticipantColumnMapping = {
      ...suggestParticipantMapping(sheet),
      ...stripUndefined({
        nameMode: dto.nameMode,
        firstNameColumn: dto.firstNameColumn,
        lastNameColumn: dto.lastNameColumn,
        fullNameColumn: dto.fullNameColumn,
        nameOrder: dto.nameOrder,
        promotionColumn: dto.promotionColumn,
      }),
      sheetName: sheet.name,
    };

    const { rows, skipped } = mapParticipantRows(sheet, mapping);
    if (rows.length === 0) {
      throw new BadRequestException("Aucune ligne exploitable avec ce paramétrage.");
    }

    const existing = await this.existingKeys(eventId);
    const expectedAmount =
      dto.expectedAmount != null && dto.expectedAmount > 0 ? dto.expectedAmount.toFixed(2) : null;
    const status = (dto.status ?? "ACCEPTED") as never;

    const toInsert: (typeof permanenceParticipants.$inferInsert)[] = [];
    let duplicates = 0;
    for (const r of rows) {
      const key = participantKey(r.firstName, r.lastName, r.promotion);
      if (existing.has(key)) {
        duplicates += 1;
        continue;
      }
      // Added to the seen set as we go, so a name repeated inside the FILE is
      // inserted once rather than relying on a constraint that does not cover
      // name-only rows.
      existing.add(key);
      toInsert.push({
        eventId,
        firstName: r.firstName,
        lastName: r.lastName,
        promotion: r.promotion,
        status,
        expectedAmount,
        createdBy: user.sub,
      });
    }

    if (toInsert.length > 0) {
      await this.db.insert(permanenceParticipants).values(toInsert);
    }

    return {
      created: toInsert.length,
      duplicates,
      skipped: skipped.length,
      total: rows.length,
    };
  }

  /** Normalized keys of everyone already on this event's list. */
  private async existingKeys(eventId: string): Promise<Set<string>> {
    const rows = await this.db
      .select({
        firstName: permanenceParticipants.firstName,
        lastName: permanenceParticipants.lastName,
        promotion: permanenceParticipants.promotion,
      })
      .from(permanenceParticipants)
      .where(
        and(eq(permanenceParticipants.eventId, eventId), isNull(permanenceParticipants.deletedAt)),
      );
    return new Set(rows.map((r) => participantKey(r.firstName, r.lastName, r.promotion)));
  }

  // ── Sessions ─────────────────────────────────────────────────────────────

  /**
   * Close every open session that has gone quiet, stamping the close at the
   * instant the table actually went quiet rather than now.
   *
   * Lazy by necessity: there is no scheduler in this API. Call it from any read
   * that must tell the truth about what is open, and above all from the
   * treasurer's queue, because when the crew has gone home that is the only read
   * that still happens. Without that call site a forgotten session stays open
   * forever and never reaches compta.
   *
   * Idempotent, and safe to call from a read: staleness is a pure function of
   * time, so it never flips back.
   */
  async settleStale(eventId?: string): Promise<number> {
    const open = await this.db
      .select({
        id: permanenceSessions.id,
        openedAt: permanenceSessions.openedAt,
        lastPaymentAt: sql<Date | null>`max(${permanencePayments.paidAt})`,
      })
      .from(permanenceSessions)
      .leftJoin(
        permanencePayments,
        and(
          eq(permanencePayments.sessionId, permanenceSessions.id),
          isNull(permanencePayments.deletedAt),
        ),
      )
      .where(
        and(
          isNull(permanenceSessions.closedAt),
          isNull(permanenceSessions.deletedAt),
          eventId ? eq(permanenceSessions.eventId, eventId) : undefined,
        ),
      )
      .groupBy(permanenceSessions.id, permanenceSessions.openedAt);

    const now = new Date();
    let closed = 0;
    for (const row of open) {
      // `max()` comes back as a Date or a string depending on the driver path,
      // so it is normalised rather than trusted.
      const lastPaymentAt = row.lastPaymentAt ? new Date(row.lastPaymentAt) : null;
      const timing = { openedAt: new Date(row.openedAt), lastPaymentAt };
      if (!isStale(now, timing)) continue;
      const [updated] = await this.db
        .update(permanenceSessions)
        .set({ closedAt: staleAt(timing), closedBy: SYSTEM_ACTOR, updatedAt: now })
        // Re-checked in the WHERE: another request may have closed it since the
        // select above, and that close carries a real login we must not clobber.
        .where(and(eq(permanenceSessions.id, row.id), isNull(permanenceSessions.closedAt)))
        .returning({ id: permanenceSessions.id });
      if (updated) closed += 1;
    }
    return closed;
  }

  /**
   * Find or open the session a payment belongs to. Races are settled by
   * `permanence_sessions_open_uniq`: the loser catches 23505 and re-reads the
   * winner's row.
   *
   * Opening implicitly is the point. Asking the crew to press "start" before
   * taking money would mean the first payment of every shift lands nowhere, and
   * the whole premise here is that the crew forgets.
   */
  private async claimSession(eventId: string, userId: string): Promise<PermanenceSession> {
    // Settle first, so a payment arriving after a long lull starts a fresh
    // session instead of attaching to one whose close time has already passed.
    await this.settleStale(eventId);

    const existing = await this.findOpenSession(eventId);
    if (existing) return existing;

    try {
      const [opened] = await this.db
        .insert(permanenceSessions)
        .values({ eventId, openedBy: userId })
        .returning();
      return opened;
    } catch (err) {
      if (isUniqueViolation(err)) {
        const winner = await this.findOpenSession(eventId);
        if (winner) return winner;
      }
      throw err;
    }
  }

  private async findOpenSession(eventId: string): Promise<PermanenceSession | null> {
    const [row] = await this.db
      .select()
      .from(permanenceSessions)
      .where(
        and(
          eq(permanenceSessions.eventId, eventId),
          isNull(permanenceSessions.closedAt),
          isNull(permanenceSessions.deletedAt),
        ),
      )
      .limit(1);
    return row ?? null;
  }

  /** Close the open session by hand, before the auto-close would. */
  async closeSession(sessionId: string, user: AuthenticatedUser): Promise<PermanenceSession> {
    const session = await this.requireSession(sessionId);
    if (session.closedAt) {
      throw new BadRequestException("Cette permanence est déjà fermée.");
    }
    const [row] = await this.db
      .update(permanenceSessions)
      .set({ closedAt: new Date(), closedBy: user.sub, updatedAt: new Date() })
      .where(and(eq(permanenceSessions.id, sessionId), isNull(permanenceSessions.closedAt)))
      .returning();
    return row ?? session;
  }

  /**
   * Reopen a closed session so a payment inside it can be corrected.
   *
   * The ledger draws the line, not the group: see `canReopenPermanenceSession`.
   * An imported session cannot be reopened here at all, because its money is
   * already in the accounts; the treasurer unwinds the import first.
   */
  async reopenSession(sessionId: string, actor: AuthenticatedUser): Promise<PermanenceSession> {
    const session = await this.requireSession(sessionId);
    if (!session.closedAt) return session;
    if (!canReopenPermanenceSession(actor, session.importedAt !== null)) {
      throw new ForbiddenException(
        "Cette permanence est déjà passée en comptabilité. Demande au trésorier ou au BDI de l'annuler.",
      );
    }
    if (session.importedAt) {
      throw new BadRequestException(
        "Annule d'abord l'import en comptabilité, puis rouvre la permanence.",
      );
    }
    // Another session may have been opened for this event since; the partial
    // unique index refuses the second open one rather than silently forking.
    try {
      const [row] = await this.db
        .update(permanenceSessions)
        .set({ closedAt: null, closedBy: null, updatedAt: new Date() })
        .where(eq(permanenceSessions.id, sessionId))
        .returning();
      return row;
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new BadRequestException(
          "Une autre permanence est déjà ouverte pour cet événement, ferme-la d'abord.",
        );
      }
      throw err;
    }
  }

  /** Sessions for an event, most recent first, with their totals. */
  async listSessions(eventId: string): Promise<SessionRow[]> {
    await this.settleStale(eventId);
    return this.sessionRows(eq(permanenceSessions.eventId, eventId));
  }

  /**
   * The treasurer's queue: closed sessions that have not reached compta yet.
   * Settles stale sessions first, which is what makes the auto-close real.
   */
  async listPendingImport(): Promise<SessionRow[]> {
    await this.settleStale();
    return this.sessionRows(
      and(isNotNull(permanenceSessions.closedAt), isNull(permanenceSessions.importedAt)),
    );
  }

  private async sessionRows(where: ReturnType<typeof and>): Promise<SessionRow[]> {
    return this.db
      .select({
        id: permanenceSessions.id,
        eventId: permanenceSessions.eventId,
        // Joined in because the treasurer's queue spans every event: a session
        // identified only by a uuid is unreviewable.
        eventTitle: events.title,
        openedAt: permanenceSessions.openedAt,
        openedBy: permanenceSessions.openedBy,
        closedAt: permanenceSessions.closedAt,
        closedBy: permanenceSessions.closedBy,
        importedAt: permanenceSessions.importedAt,
        paymentCount: sql<number>`count(${permanencePayments.id})::int`,
        // Summed in SQL: adding decimal strings in JS would drift, and this is money.
        total: sql<string>`coalesce(sum(${permanencePayments.amount}::numeric), 0)::text`,
        // Carried so the treasurer's import dialog can default to the event's
        // entity when it has one, and ask when it does not.
        spendingEntityId: events.spendingEntityId,
      })
      .from(permanenceSessions)
      .innerJoin(events, eq(events.id, permanenceSessions.eventId))
      .leftJoin(
        permanencePayments,
        and(
          eq(permanencePayments.sessionId, permanenceSessions.id),
          isNull(permanencePayments.deletedAt),
        ),
      )
      .where(and(isNull(permanenceSessions.deletedAt), where))
      .groupBy(permanenceSessions.id, events.title, events.spendingEntityId)
      .orderBy(desc(permanenceSessions.openedAt));
  }

  // ── Payments ─────────────────────────────────────────────────────────────

  /**
   * Record one student handing over money.
   *
   * The amount is not free: it defaults to what the import stamped on the
   * participant, and a recorder who deviates has to say why. That note is what
   * the treasurer reads before the session reaches the ledger, and it is the
   * compensating control for an amount field on a route open to every BDE
   * account.
   */
  async recordPayment(
    eventId: string,
    input: {
      participantId: string;
      amount?: number;
      paymentMethod: string;
      notes?: string;
    },
    user: AuthenticatedUser,
  ): Promise<{ id: string; sessionId: string; amount: string }> {
    const participant = await this.requireParticipant(eventId, input.participantId);

    const expected = participant.expectedAmount;
    const amount = input.amount != null ? input.amount.toFixed(2) : expected;
    if (!amount) {
      throw new BadRequestException(
        "Aucun montant attendu pour cette personne, saisis le montant encaissé.",
      );
    }
    if (Number(amount) <= 0) {
      throw new BadRequestException("Le montant doit être supérieur à 0.");
    }
    if (expected && amount !== expected && !input.notes?.trim()) {
      throw new BadRequestException(
        `Le montant encaissé (${amount} EUR) ne correspond pas au montant attendu (${expected} EUR), explique pourquoi dans la note.`,
      );
    }

    const session = await this.claimSession(eventId, user.sub);
    try {
      const [row] = await this.db
        .insert(permanencePayments)
        .values({
          sessionId: session.id,
          participantId: participant.id,
          amount,
          paymentMethod: input.paymentMethod as never,
          recordedBy: user.sub,
          notes: input.notes?.trim() || null,
        })
        .returning({ id: permanencePayments.id, amount: permanencePayments.amount });
      return { id: row.id, sessionId: session.id, amount: row.amount };
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new BadRequestException(
          `${participant.firstName} ${participant.lastName} a déjà payé. Annule le paiement existant avant d'en saisir un autre.`,
        );
      }
      throw err;
    }
  }

  /**
   * Void a payment, which frees the participant to pay again. This is the typo
   * fix, so it stays open to the stand while the money is still theirs; once the
   * session is in compta the treasurer unwinds the import instead.
   */
  async voidPayment(paymentId: string, actor: AuthenticatedUser): Promise<void> {
    const [row] = await this.db
      .select({
        id: permanencePayments.id,
        sessionId: permanencePayments.sessionId,
        importedAt: permanenceSessions.importedAt,
      })
      .from(permanencePayments)
      .innerJoin(permanenceSessions, eq(permanenceSessions.id, permanencePayments.sessionId))
      .where(and(eq(permanencePayments.id, paymentId), isNull(permanencePayments.deletedAt)))
      .limit(1);
    if (!row) throw new NotFoundException("Paiement introuvable.");

    if (!canReopenPermanenceSession(actor, row.importedAt !== null)) {
      throw new ForbiddenException(
        "Cette permanence est déjà passée en comptabilité. Demande au trésorier ou au BDI de l'annuler.",
      );
    }
    if (row.importedAt) {
      throw new BadRequestException(
        "Annule d'abord l'import en comptabilité, puis corrige le paiement.",
      );
    }

    await this.db
      .update(permanencePayments)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(eq(permanencePayments.id, paymentId));
  }

  // ── Participants ─────────────────────────────────────────────────────────

  /** The stand's working list: everyone entitled to pay, with their payment if any. */
  async listParticipants(eventId: string): Promise<ParticipantRow[]> {
    return (
      this.db
        .select({
          id: permanenceParticipants.id,
          studentId: permanenceParticipants.studentId,
          firstName: permanenceParticipants.firstName,
          lastName: permanenceParticipants.lastName,
          promotion: permanenceParticipants.promotion,
          status: permanenceParticipants.status,
          expectedAmount: permanenceParticipants.expectedAmount,
          notes: permanenceParticipants.notes,
          paymentId: permanencePayments.id,
          paidAmount: permanencePayments.amount,
          paymentMethod: permanencePayments.paymentMethod,
          paidAt: permanencePayments.paidAt,
          recordedBy: permanencePayments.recordedBy,
          paymentNotes: permanencePayments.notes,
          paymentSessionId: permanencePayments.sessionId,
        })
        .from(permanenceParticipants)
        // The soft-delete predicate belongs in the ON clause, not the WHERE: in
        // the WHERE it would drop every participant who has not paid yet, which is
        // exactly the list the stand is working from.
        .leftJoin(
          permanencePayments,
          and(
            eq(permanencePayments.participantId, permanenceParticipants.id),
            isNull(permanencePayments.deletedAt),
          ),
        )
        .where(
          and(
            eq(permanenceParticipants.eventId, eventId),
            isNull(permanenceParticipants.deletedAt),
          ),
        )
        .orderBy(asc(permanenceParticipants.lastName), asc(permanenceParticipants.firstName))
    );
  }

  /**
   * Add somebody who was not on the imported sheet. A real table always has one:
   * a name spelled differently, a late swap, somebody the organisers waved in.
   */
  async addParticipant(
    eventId: string,
    input: {
      firstName: string;
      lastName: string;
      promotion?: string;
      status?: string;
      expectedAmount?: number;
    },
    user: AuthenticatedUser,
  ): Promise<{ id: string }> {
    const [row] = await this.db
      .insert(permanenceParticipants)
      .values({
        eventId,
        firstName: input.firstName.trim(),
        lastName: input.lastName.trim(),
        promotion: input.promotion?.trim() || null,
        status: (input.status ?? "ACCEPTED") as never,
        expectedAmount: input.expectedAmount != null ? input.expectedAmount.toFixed(2) : null,
        createdBy: user.sub,
      })
      .returning({ id: permanenceParticipants.id });
    return { id: row.id };
  }

  /**
   * Correct a line: attach it to a student record, move it between accepted and
   * waitlist, or fix what it owes. Refused once the person has paid, because the
   * expected amount is what the treasurer reconciles the payment against and
   * moving it afterwards would rewrite that comparison.
   */
  async updateParticipant(
    eventId: string,
    participantId: string,
    input: {
      studentId?: string;
      status?: string;
      expectedAmount?: number;
      notes?: string;
    },
  ): Promise<{ id: string }> {
    await this.requireParticipant(eventId, participantId);

    if (input.expectedAmount != null) {
      const [paid] = await this.db
        .select({ id: permanencePayments.id })
        .from(permanencePayments)
        .where(
          and(
            eq(permanencePayments.participantId, participantId),
            isNull(permanencePayments.deletedAt),
          ),
        )
        .limit(1);
      if (paid) {
        throw new BadRequestException(
          "Cette personne a déjà payé, le montant attendu ne peut plus être modifié. Annule le paiement d'abord.",
        );
      }
    }

    try {
      const [row] = await this.db
        .update(permanenceParticipants)
        .set({
          ...(input.studentId !== undefined ? { studentId: input.studentId } : {}),
          ...(input.status !== undefined ? { status: input.status as never } : {}),
          ...(input.expectedAmount !== undefined
            ? { expectedAmount: input.expectedAmount.toFixed(2) }
            : {}),
          ...(input.notes !== undefined ? { notes: input.notes.trim() || null } : {}),
          updatedAt: new Date(),
        })
        .where(eq(permanenceParticipants.id, participantId))
        .returning({ id: permanenceParticipants.id });
      return { id: row.id };
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new BadRequestException("Cette personne est déjà dans la liste pour cet événement.");
      }
      throw err;
    }
  }

  private async requireParticipant(eventId: string, participantId: string) {
    const [row] = await this.db
      .select()
      .from(permanenceParticipants)
      .where(
        and(
          eq(permanenceParticipants.id, participantId),
          eq(permanenceParticipants.eventId, eventId),
          isNull(permanenceParticipants.deletedAt),
        ),
      )
      .limit(1);
    if (!row) throw new NotFoundException("Participant introuvable pour cet événement.");
    return row;
  }

  private async requireSession(sessionId: string): Promise<PermanenceSession> {
    const [row] = await this.db
      .select()
      .from(permanenceSessions)
      .where(and(eq(permanenceSessions.id, sessionId), isNull(permanenceSessions.deletedAt)))
      .limit(1);
    if (!row) throw new NotFoundException("Permanence introuvable.");
    return row;
  }

  // ── Called by the treasury module ────────────────────────────────────────

  /**
   * Every live payment in a session, for the treasurer's import. Read-only:
   * grouping these into ledger lines is the transactions module's job.
   */
  async paymentsForImport(
    sessionId: string,
  ): Promise<{ id: string; amount: string; paymentMethod: string }[]> {
    return this.db
      .select({
        id: permanencePayments.id,
        amount: permanencePayments.amount,
        paymentMethod: permanencePayments.paymentMethod,
      })
      .from(permanencePayments)
      .where(
        and(eq(permanencePayments.sessionId, sessionId), isNull(permanencePayments.deletedAt)),
      );
  }

  /** The session plus the owning event's title and spending entity, for labelling a ledger line. */
  async sessionForImport(sessionId: string) {
    const [row] = await this.db
      .select({
        id: permanenceSessions.id,
        eventId: permanenceSessions.eventId,
        eventTitle: events.title,
        spendingEntityId: events.spendingEntityId,
        openedAt: permanenceSessions.openedAt,
        closedAt: permanenceSessions.closedAt,
        importedAt: permanenceSessions.importedAt,
      })
      .from(permanenceSessions)
      .innerJoin(events, eq(events.id, permanenceSessions.eventId))
      .where(and(eq(permanenceSessions.id, sessionId), isNull(permanenceSessions.deletedAt)))
      .limit(1);
    if (!row) throw new NotFoundException("Permanence introuvable.");
    return row;
  }

  /** Stamped by the treasury module once the session's lines are in the ledger. */
  async markImported(sessionId: string, userId: string): Promise<void> {
    await this.db
      .update(permanenceSessions)
      .set({ importedAt: new Date(), importedBy: userId, updatedAt: new Date() })
      .where(eq(permanenceSessions.id, sessionId));
  }

  /** Cleared when the treasurer unwinds the import, putting the session back in the queue. */
  async clearImported(sessionId: string): Promise<void> {
    await this.db
      .update(permanenceSessions)
      .set({ importedAt: null, importedBy: null, updatedAt: new Date() })
      .where(eq(permanenceSessions.id, sessionId));
  }
}

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code: string }).code === "23505"
  );
}
