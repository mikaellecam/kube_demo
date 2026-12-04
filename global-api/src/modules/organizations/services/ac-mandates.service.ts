import { BadRequestException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { and, desc, eq, inArray, isNotNull, isNull, lte, max } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { MandateService } from "@common/mandate/mandate.service";
import { toIsoDate } from "@common/auth/charter-access";
import { orgMemberships } from "@modules/memberships/entities/org-membership.schema";
import { students } from "@modules/students/entities/student.schema";
import { acMandates } from "../entities/ac-mandate.schema";
import { OFFICER_UNNAMED } from "../dto/ac-mandate.dto";
import type { AcMandateDto, CreateAcMandateDto, UpdateAcMandateDto } from "../dto/ac-mandate.dto";

type MandateRow = typeof acMandates.$inferSelect;

/**
 * Terms of office for A&C organizations.
 *
 * Owned here rather than by the Documents module that introduced it: a mandate
 * is an org-lifecycle fact, and the announced A&C rehaul (events timeline, org
 * treasury, member space) will all want to bucket by it.
 *
 * The one piece of real behaviour is `passationRecordedAt`. Everything else is
 * ordinary org-scoped CRUD.
 */
@Injectable()
export class AcMandatesService {
  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly mandate: MandateService,
  ) {}

  async list(orgId: string): Promise<AcMandateDto[]> {
    const rows = await this.db
      .select()
      .from(acMandates)
      .where(and(eq(acMandates.orgId, orgId), isNull(acMandates.deletedAt)))
      .orderBy(desc(acMandates.mandateYear));
    const current = this.pickCurrent(rows);
    const labels = await this.officerLabels(rows);
    return rows.map((row) => this.toDto(row, current?.id === row.id, labels));
  }

  async findOne(id: string, orgScope?: string): Promise<AcMandateDto> {
    const row = await this.requireRow(id, orgScope);
    const rows = await this.db
      .select()
      .from(acMandates)
      .where(and(eq(acMandates.orgId, row.orgId), isNull(acMandates.deletedAt)));
    return this.toDto(row, this.pickCurrent(rows)?.id === row.id, await this.officerLabels([row]));
  }

  async create(orgId: string, dto: CreateAcMandateDto, userId: string): Promise<AcMandateDto> {
    // Validates the AAAA-AAAA shape AND that the years are consecutive, which
    // the DTO's regex alone does not.
    this.mandate.parseMandate(dto.mandateYear);
    this.requireOfficer("président", dto.presidentMembershipId, dto.presidentName);
    this.requireOfficer("trésorier", dto.treasurerMembershipId, dto.treasurerName);

    const [created] = await this.db
      .insert(acMandates)
      .values({
        orgId,
        mandateYear: dto.mandateYear,
        passationDate: dto.passationDate ?? null,
        // Only a handover that has ALREADY happened is news. See `stampFor`.
        passationRecordedAt: this.stampFor(dto.passationDate, null),
        presidentMembershipId: dto.presidentMembershipId ?? null,
        presidentName: dto.presidentName ?? null,
        treasurerMembershipId: dto.treasurerMembershipId ?? null,
        treasurerName: dto.treasurerName ?? null,
        notes: dto.notes ?? null,
        recordedBy: userId,
      })
      .returning()
      .catch((err: unknown) => {
        throw this.translateUniqueViolation(err, dto.mandateYear);
      });
    return this.toDto(created, false, await this.officerLabels([created]));
  }

  async update(
    id: string,
    dto: UpdateAcMandateDto,
    orgScope: string | undefined,
    userId: string,
  ): Promise<AcMandateDto> {
    const existing = await this.requireRow(id, orgScope);
    if (dto.mandateYear) this.mandate.parseMandate(dto.mandateYear);

    const patch: Partial<typeof acMandates.$inferInsert> = {
      updatedAt: new Date(),
      recordedBy: userId,
    };
    if (dto.mandateYear !== undefined) patch.mandateYear = dto.mandateYear;
    if (dto.presidentMembershipId !== undefined)
      patch.presidentMembershipId = dto.presidentMembershipId ?? null;
    if (dto.presidentName !== undefined) patch.presidentName = dto.presidentName ?? null;
    if (dto.treasurerMembershipId !== undefined)
      patch.treasurerMembershipId = dto.treasurerMembershipId ?? null;
    if (dto.treasurerName !== undefined) patch.treasurerName = dto.treasurerName ?? null;

    // An edit may not empty an officer that was set, which would sidestep the
    // requirement enforced on create.
    this.requireOfficer(
      "président",
      patch.presidentMembershipId ?? existing.presidentMembershipId,
      patch.presidentName ?? existing.presidentName,
    );
    this.requireOfficer(
      "trésorier",
      patch.treasurerMembershipId ?? existing.treasurerMembershipId,
      patch.treasurerName ?? existing.treasurerName,
    );
    if (dto.notes !== undefined) patch.notes = dto.notes ?? null;

    if (dto.passationDate !== undefined) {
      patch.passationDate = dto.passationDate ?? null;
      if (!dto.passationDate) {
        // Cleared. A handover entered by mistake must be fully undoable,
        // including the trigger it started AND the roster batch it unlocked.
        // Leaving `rosterCarriedAt` set would make the batch's unlock condition
        // (date arrived AND not yet carried) permanently false for this mandate,
        // with no UI anywhere able to clear it.
        patch.passationRecordedAt = null;
        patch.rosterCarriedAt = null;
      } else {
        patch.passationRecordedAt = this.stampFor(dto.passationDate, existing.passationRecordedAt);
      }
    }

    const [updated] = await this.db
      .update(acMandates)
      .set(patch)
      .where(eq(acMandates.id, id))
      .returning()
      .catch((err: unknown) => {
        throw this.translateUniqueViolation(err, dto.mandateYear ?? existing.mandateYear);
      });
    return this.toDto(updated, false, await this.officerLabels([updated]));
  }

  async archive(id: string, orgScope: string | undefined): Promise<{ id: string }> {
    await this.requireRow(id, orgScope);
    await this.db
      .update(acMandates)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(eq(acMandates.id, id));
    return { id };
  }

  /** The term in force today, used to suggest a default when filing a document. */
  async currentFor(orgId: string): Promise<AcMandateDto | null> {
    const rows = await this.db
      .select()
      .from(acMandates)
      .where(and(eq(acMandates.orgId, orgId), isNull(acMandates.deletedAt)));
    const current = this.pickCurrent(rows);
    return current ? this.toDto(current, true, await this.officerLabels([current])) : null;
  }

  /**
   * When this org last TOLD us about a handover. Read by the charter status
   * query as invalidation trigger 2.
   */
  async latestPassationRecordedAt(orgId: string): Promise<Date | null> {
    const [row] = await this.db
      .select({ latest: max(acMandates.passationRecordedAt) })
      .from(acMandates)
      .where(
        and(
          eq(acMandates.orgId, orgId),
          isNull(acMandates.deletedAt),
          isNotNull(acMandates.passationRecordedAt),
        ),
      );
    return row?.latest ?? null;
  }

  /**
   * The current term: the latest one whose handover has not happened yet.
   *
   * Derived rather than flagged, so it cannot drift and no job has to move it.
   * A term with no handover date is still running; one whose date has passed is
   * over. Ties break on the mandate year, which sorts correctly as a string.
   */
  private pickCurrent(rows: MandateRow[]): MandateRow | null {
    const today = toIsoDate(new Date());
    const running = rows.filter((r) => !r.passationDate || r.passationDate >= today);
    if (running.length === 0) return null;
    return running.reduce((a, b) => (b.mandateYear > a.mandateYear ? b : a));
  }

  private async requireRow(id: string, orgScope?: string): Promise<MandateRow> {
    const [row] = await this.db
      .select()
      .from(acMandates)
      .where(and(eq(acMandates.id, id), isNull(acMandates.deletedAt)))
      .limit(1);
    if (!row) throw new NotFoundException(`Mandat ${id} introuvable`);
    // Matched against the caller's org rather than looked up unscoped, so a
    // guessed id from another association 404s instead of leaking that it exists.
    if (orgScope && row.orgId !== orgScope) {
      throw new NotFoundException(`Mandat ${id} introuvable`);
    }
    return row;
  }

  private translateUniqueViolation(err: unknown, mandateYear: string): Error {
    const code = (err as { code?: string }).code;
    if (code === "23505") {
      return new BadRequestException(
        `Le mandat ${mandateYear} existe déjà pour cette organisation.`,
      );
    }
    return err as Error;
  }

  /**
   * When, if at all, a passation date counts as NEWS.
   *
   * A date in the future is a PLAN. An association is asked for its handover
   * date during onboarding, months ahead, and stamping that would fire the
   * charter's re-signature trigger immediately: the org would be told to
   * re-sign, and enter its thirty-day grace, for a handover that has not
   * happened. It recurs every year, since each new mandate carries its own
   * future date.
   *
   * A date that has arrived IS news, and the stamp is the moment we were TOLD,
   * never the date itself. A handover held in May and entered in November still
   * buys the full grace window rather than one that expired in June.
   *
   * An existing stamp is never moved: correcting a typo must neither restart nor
   * extend the window. Plans that mature are stamped by
   * `settleDuePassations`, run from the daily sweep.
   */
  private stampFor(passationDate: string | undefined, existing: Date | null): Date | null {
    if (existing) return existing;
    if (!passationDate) return null;
    return toIsoDate(passationDate) <= toIsoDate(new Date()) ? new Date() : null;
  }

  /**
   * Stamp the passations whose date has arrived, so a plan becomes a fact.
   *
   * Called from the daily sweep rather than lazily on read. A read path that
   * writes is how a refused permission check ends up mutating state, and this
   * one would fire the charter trigger as a side effect of somebody merely
   * looking at a page.
   */
  async settleDuePassations(now: Date = new Date()): Promise<{ settled: number }> {
    const today = toIsoDate(now);
    const due = await this.db
      .select({ id: acMandates.id })
      .from(acMandates)
      .where(
        and(
          isNull(acMandates.deletedAt),
          isNotNull(acMandates.passationDate),
          isNull(acMandates.passationRecordedAt),
          lte(acMandates.passationDate, today),
        ),
      );
    if (due.length === 0) return { settled: 0 };
    await this.db
      .update(acMandates)
      .set({ passationRecordedAt: now, updatedAt: now })
      .where(
        inArray(
          acMandates.id,
          due.map((r) => r.id),
        ),
      );
    return { settled: due.length };
  }

  /**
   * The org's most recent non-archived term, by mandate year.
   *
   * Distinct from `pickCurrent`, which answers "which term is RUNNING" and
   * returns null once the latest handover date has passed. The passation batch
   * needs the outgoing term precisely then, so it asks this instead.
   */
  /**
   * The year a screen should default to for one org.
   *
   * The org's OWN terms first, the clock only as a last resort: `MandateService`
   * turns the A&C year over in August while the teams actually change around
   * mid-May, so for three months the clock names the term that just ended. An
   * org with no recorded term at all has nothing better to offer.
   */
  async defaultYearFor(orgId: string): Promise<string> {
    const current = await this.currentFor(orgId);
    if (current) return current.mandateYear;
    const latest = await this.latestFor(orgId);
    return latest?.mandateYear ?? this.mandate.currentAcMandate();
  }

  /**
   * The same answer for many orgs, in one query, for the BDE's A&C board.
   *
   * "Running" is the term with no handover date or one still to come, newest
   * year winning, which is `pickCurrent` applied per org. Orgs with no term are
   * absent from the map and the caller decides what to show.
   */
  async defaultYearByOrg(orgIds: string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    if (orgIds.length === 0) return out;
    const rows = await this.db
      .select()
      .from(acMandates)
      .where(and(inArray(acMandates.orgId, orgIds), isNull(acMandates.deletedAt)));
    const byOrg = new Map<string, MandateRow[]>();
    for (const row of rows) byOrg.set(row.orgId, [...(byOrg.get(row.orgId) ?? []), row]);
    for (const [orgId, orgRows] of byOrg) {
      const year =
        this.pickCurrent(orgRows)?.mandateYear ??
        orgRows.reduce((a, b) => (b.mandateYear > a.mandateYear ? b : a)).mandateYear;
      out.set(orgId, year);
    }
    return out;
  }

  async latestFor(orgId: string): Promise<MandateRow | null> {
    const rows = await this.db
      .select()
      .from(acMandates)
      .where(and(eq(acMandates.orgId, orgId), isNull(acMandates.deletedAt)))
      .orderBy(desc(acMandates.mandateYear))
      .limit(1);
    return rows[0] ?? null;
  }

  /** The term for one specific year, or null. */
  async findByYear(orgId: string, mandateYear: string): Promise<MandateRow | null> {
    const [row] = await this.db
      .select()
      .from(acMandates)
      .where(
        and(
          eq(acMandates.orgId, orgId),
          eq(acMandates.mandateYear, mandateYear),
          isNull(acMandates.deletedAt),
        ),
      )
      .limit(1);
    return row ?? null;
  }

  /** Stamp a mandate as having had its roster carried forward. */
  async markRosterCarried(mandateId: string, at: Date = new Date()): Promise<void> {
    await this.db
      .update(acMandates)
      .set({ rosterCarriedAt: at, updatedAt: at })
      .where(eq(acMandates.id, mandateId));
  }

  /**
   * Keep an officer column in step with the role assignments.
   *
   * Called by AcMemberRolesService whenever somebody is given or loses the role
   * carrying an `officerKind`. Two things about it are load-bearing:
   *
   * - It is keyed on the MEMBERSHIP's own mandate year, never on `pickCurrent`.
   *   `pickCurrent` is a derived "latest still running" over every term, so
   *   syncing to it would let a secretary tidying up the 2024-2025 roster
   *   overwrite the sitting president, and `toDto` ignores `presidentName`
   *   whenever the id is set, so not even the free-text fallback would mask it.
   * - It NEVER empties an officer. `requireOfficer` refuses any update that
   *   does, so on an unassign the person's name is written into the free-text
   *   column as the id is cleared. Otherwise the mandate would be left in a
   *   state its own PATCH endpoint could no longer accept.
   *
   * A year with no mandate row is a no-op rather than an error: a roster may
   * exist for a year nobody has recorded a term for yet.
   */
  async syncOfficer(
    orgId: string,
    mandateYear: string,
    kind: "PRESIDENT" | "TREASURER",
    membershipId: string | null,
    displayName: string | null,
  ): Promise<void> {
    const row = await this.findByYear(orgId, mandateYear);
    if (!row) return;
    const patch: Partial<typeof acMandates.$inferInsert> = { updatedAt: new Date() };
    // Setting the id CLEARS the free-text name it supersedes. Leaving it behind
    // left the outgoing officer's name on the row, and the BDE compliance board
    // reads that column raw (AcCharterStatusService.latestMandateByOrg), so the
    // page telling the BDE who to chase named the person who just left.
    if (kind === "PRESIDENT") {
      patch.presidentMembershipId = membershipId;
      patch.presidentName = membershipId
        ? null
        : displayName?.trim() || row.presidentName || OFFICER_UNNAMED;
    } else {
      patch.treasurerMembershipId = membershipId;
      patch.treasurerName = membershipId
        ? null
        : displayName?.trim() || row.treasurerName || OFFICER_UNNAMED;
    }
    await this.db.update(acMandates).set(patch).where(eq(acMandates.id, row.id));
  }

  /**
   * Every officer must be identifiable, but not necessarily by an account.
   *
   * A linked roster row is the good case. A typed name is the fallback that
   * keeps the rentrée workable: an incoming bureau may have nobody who has
   * logged in yet, and the mandate gates most document filing, so demanding an
   * account here would stop an association recording the term it is starting.
   * The clients say so, loudly, and nudge towards creating one.
   */
  private requireOfficer(
    role: string,
    membershipId: string | null | undefined,
    name: string | null | undefined,
  ): void {
    if (membershipId || name?.trim()) return;
    throw new BadRequestException(
      `Indique le ${role} du mandat, en le choisissant dans l'effectif ou en saisissant son nom.`,
    );
  }

  /** Display names for linked officers, resolved in one query for a whole list. */
  private async officerLabels(rows: MandateRow[]): Promise<Map<string, string>> {
    const ids = [
      ...new Set(
        rows.flatMap((r) =>
          [r.presidentMembershipId, r.treasurerMembershipId].filter((v): v is string => !!v),
        ),
      ),
    ];
    const out = new Map<string, string>();
    if (ids.length === 0) return out;
    const found = await this.db
      .select({
        membershipId: orgMemberships.id,
        firstName: students.firstName,
        lastName: students.lastName,
      })
      .from(orgMemberships)
      .innerJoin(students, eq(students.id, orgMemberships.studentId))
      .where(inArray(orgMemberships.id, ids));
    for (const row of found) {
      out.set(row.membershipId, `${row.firstName} ${row.lastName}`);
    }
    return out;
  }

  private toDto(
    row: MandateRow,
    isCurrent: boolean,
    labels: Map<string, string> = new Map(),
  ): AcMandateDto {
    const presidentLabel = row.presidentMembershipId
      ? (labels.get(row.presidentMembershipId) ?? null)
      : row.presidentName;
    const treasurerLabel = row.treasurerMembershipId
      ? (labels.get(row.treasurerMembershipId) ?? null)
      : row.treasurerName;
    return {
      id: row.id,
      orgId: row.orgId,
      mandateYear: row.mandateYear,
      passationDate: row.passationDate,
      passationRecordedAt: row.passationRecordedAt,
      presidentMembershipId: row.presidentMembershipId,
      presidentName: row.presidentName,
      treasurerMembershipId: row.treasurerMembershipId,
      treasurerName: row.treasurerName,
      presidentLabel,
      treasurerLabel,
      // Drives the "crée-lui un compte" nudge in the clients and, later, the
      // BDE's view of which bureaux are only half known to the platform.
      hasUnlinkedOfficer: !row.presidentMembershipId || !row.treasurerMembershipId,
      notes: row.notes,
      isCurrent,
      createdAt: row.createdAt,
    };
  }
}
