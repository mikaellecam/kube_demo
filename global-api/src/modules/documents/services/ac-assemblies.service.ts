import { BadRequestException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import {
  type SQL,
  and,
  asc,
  count,
  desc,
  eq,
  exists,
  gte,
  inArray,
  isNull,
  or,
  sql,
} from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { MandateService } from "@common/mandate/mandate.service";
import { acMandates } from "@modules/organizations/entities/ac-mandate.schema";
import { organizations } from "@modules/organizations/entities/organization.schema";
import { orgMemberships } from "@modules/memberships/entities/org-membership.schema";
import { acPoles } from "@modules/ac-structure/entities/ac-pole.schema";
import { acMemberRoles } from "@modules/ac-structure/entities/ac-member-role.schema";
import { acRoles } from "@modules/ac-structure/entities/ac-role.schema";
import { acAssemblies } from "../entities/ac-assembly.schema";
import { acAssemblyAttendance } from "../entities/ac-assembly-attendance.schema";
import { acDocumentAssemblies } from "../entities/ac-document-assembly.schema";
import { acDocuments } from "../entities/ac-document.schema";
import { AcQuorumRulesService } from "./ac-quorum-rules.service";
import type {
  AcAssemblyDto,
  AcAssemblyQueryDto,
  AssemblyKind,
  CreateAcAssemblyDto,
  MyMeetingDto,
  UpdateAcAssemblyDto,
} from "../dto/ac-assembly.dto";

type AssemblyRow = typeof acAssemblies.$inferSelect;

/**
 * An organization's own meetings, and what documents hang off them.
 *
 * Deliberately not the platform `events` table: a meeting is internal to the
 * association, not something students see or the BDE moderates. The two are
 * brought back together only for display, by `modules/ac-timeline`.
 */
@Injectable()
export class AcAssembliesService {
  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly quorumRules: AcQuorumRulesService,
    private readonly mandate: MandateService,
  ) {}

  async list(orgId: string, query: AcAssemblyQueryDto = {}): Promise<AcAssemblyDto[]> {
    const filters = [eq(acAssemblies.orgId, orgId), isNull(acAssemblies.deletedAt)];
    if (query.mandateId) filters.push(eq(acAssemblies.mandateId, query.mandateId));
    if (query.kind) filters.push(eq(acAssemblies.kind, query.kind));

    const rows = await this.db
      .select({
        assembly: acAssemblies,
        mandateYear: acMandates.mandateYear,
        poleName: acPoles.name,
        documentCount: count(acDocumentAssemblies.documentId),
      })
      .from(acAssemblies)
      .leftJoin(acMandates, eq(acMandates.id, acAssemblies.mandateId))
      .leftJoin(acPoles, eq(acPoles.id, acAssemblies.poleId))
      // The soft-delete predicate belongs in ON, not WHERE: in WHERE it would
      // drop every assembly whose documents are all archived, rather than
      // reporting a count of zero.
      .leftJoin(acDocumentAssemblies, eq(acDocumentAssemblies.assemblyId, acAssemblies.id))
      .leftJoin(
        acDocuments,
        and(eq(acDocuments.id, acDocumentAssemblies.documentId), isNull(acDocuments.deletedAt)),
      )
      .where(and(...filters))
      .groupBy(acAssemblies.id, acMandates.mandateYear, acPoles.name)
      .orderBy(desc(acAssemblies.heldOn));

    return rows.map((r) =>
      this.toDto(r.assembly, r.mandateYear, r.poleName, Number(r.documentCount)),
    );
  }

  /**
   * The upcoming meetings a student is convened to, for the mobile EDT.
   *
   * Membership is read for the MEETING's mandate year (`mandateYearOf`'s rule,
   * in SQL), never the clock's: a passation leaves the outgoing roster rows live,
   * so matching any live row would keep showing last year's team the new bureau's
   * meetings.
   *
   * Who is convened depends on the kind. An AG (and AUTRE) concerns the whole
   * roster; a BUREAU meeting, anyone holding a bureau role that year; a CA,
   * anyone holding a role flagged `in_ca`; a POLE meeting, anyone holding a role
   * in that pôle. The roles are read off the organigramme, so a member filed with
   * no role sees only the AGs. Archived roles and pôles still count, the same
   * way past charts keep them.
   */
  async listForStudent(studentId: string): Promise<MyMeetingDto[]> {
    const meetingYear = sql`coalesce(${acMandates.mandateYear}, ${this.mandate.currentAcMandate()})`;
    const holdsRole = (...conds: SQL[]) =>
      exists(
        this.db
          .select({ one: sql`1` })
          .from(acMemberRoles)
          .innerJoin(acRoles, eq(acRoles.id, acMemberRoles.roleId))
          .where(and(eq(acMemberRoles.membershipId, orgMemberships.id), ...conds)),
      );

    const rows = await this.db
      .select({
        assembly: acAssemblies,
        orgName: organizations.name,
        orgType: organizations.type,
        poleName: acPoles.name,
      })
      .from(acAssemblies)
      .innerJoin(
        organizations,
        and(eq(organizations.id, acAssemblies.orgId), isNull(organizations.deletedAt)),
      )
      .leftJoin(acMandates, eq(acMandates.id, acAssemblies.mandateId))
      .leftJoin(acPoles, eq(acPoles.id, acAssemblies.poleId))
      // At most one row: (student, org, mandate year) is unique among live rows.
      .innerJoin(
        orgMemberships,
        and(
          eq(orgMemberships.orgId, acAssemblies.orgId),
          eq(orgMemberships.studentId, studentId),
          isNull(orgMemberships.archivedAt),
          eq(orgMemberships.mandateYear, meetingYear),
        ),
      )
      .where(
        and(
          isNull(acAssemblies.deletedAt),
          // Same one-day grace as the events list, so yesterday's meeting is
          // still on the agenda this morning.
          gte(acAssemblies.heldOn, sql`current_date - 1`),
          or(
            inArray(acAssemblies.kind, ["AGO", "AGE", "AGM", "AUTRE"]),
            and(eq(acAssemblies.kind, "BUREAU"), holdsRole(eq(acMemberRoles.scope, "BUREAU"))),
            and(eq(acAssemblies.kind, "CA"), holdsRole(eq(acRoles.inCa, true))),
            and(
              eq(acAssemblies.kind, "POLE"),
              holdsRole(eq(acMemberRoles.poleId, acAssemblies.poleId)),
            ),
          ),
        ),
      )
      .orderBy(asc(acAssemblies.heldOn), asc(acAssemblies.startTime));

    return rows.map(({ assembly: a, orgName, orgType, poleName }) => ({
      id: a.id,
      orgId: a.orgId,
      orgName,
      orgType,
      kind: a.kind,
      poleName,
      title: a.title,
      heldOn: a.heldOn,
      startTime: a.startTime,
      endTime: a.endTime,
      location: a.location,
    }));
  }

  /** One meeting, with the same computed fields `list()` returns. */
  async detail(id: string, orgScope: string | undefined): Promise<AcAssemblyDto> {
    const row = await this.require(id, orgScope);
    return this.hydrate(row);
  }

  async create(orgId: string, dto: CreateAcAssemblyDto): Promise<AcAssemblyDto> {
    await this.assertPole(orgId, dto.kind, dto.poleId ?? null);
    const mandateId = dto.mandateId ?? (await this.mandateCovering(orgId, dto.heldOn));
    const quorum = await this.resolveQuorum(orgId, dto.kind, dto);

    const [created] = await this.db
      .insert(acAssemblies)
      .values({
        orgId,
        mandateId,
        kind: dto.kind,
        poleId: dto.poleId ?? null,
        heldOn: dto.heldOn,
        startTime: dto.startTime ?? null,
        endTime: dto.endTime ?? null,
        location: dto.location ?? null,
        title: dto.title ?? null,
        notes: dto.notes ?? null,
        quorumNumerator: quorum.numerator,
        quorumDenominator: quorum.denominator,
      })
      .returning();
    // Re-read through the same shape `list()` uses. Returning a hardcoded
    // documentCount of 0 and a null mandateYear here would render wrong on any
    // page built off the create response.
    return this.hydrate(created);
  }

  async update(
    id: string,
    dto: UpdateAcAssemblyDto,
    orgScope: string | undefined,
  ): Promise<AcAssemblyDto> {
    const current = await this.require(id, orgScope);
    // Moving a meeting to another term while a feuille de présence exists would
    // leave every attendance row's denormalised mandate_year disagreeing with
    // the meeting. The composite FK cannot catch it: it validates the line
    // against org_memberships, not against the assembly.
    if (dto.mandateId !== undefined && (dto.mandateId ?? null) !== current.mandateId) {
      const [line] = await this.db
        .select({ id: acAssemblyAttendance.id })
        .from(acAssemblyAttendance)
        .where(eq(acAssemblyAttendance.assemblyId, id))
        .limit(1);
      if (line) {
        throw new BadRequestException(
          "Cette réunion a une feuille de présence, videz-la avant de changer de mandat.",
        );
      }
    }
    const kind = dto.kind ?? current.kind;
    const poleId = dto.poleId !== undefined ? (dto.poleId ?? null) : current.poleId;
    await this.assertPole(current.orgId, kind, poleId);

    const patch: Partial<typeof acAssemblies.$inferInsert> = { updatedAt: new Date() };
    if (dto.kind !== undefined) patch.kind = dto.kind;
    if (dto.heldOn !== undefined) patch.heldOn = dto.heldOn;
    if (dto.startTime !== undefined) patch.startTime = dto.startTime ?? null;
    if (dto.endTime !== undefined) patch.endTime = dto.endTime ?? null;
    if (dto.location !== undefined) patch.location = dto.location ?? null;
    if (dto.title !== undefined) patch.title = dto.title ?? null;
    if (dto.notes !== undefined) patch.notes = dto.notes ?? null;
    if (dto.mandateId !== undefined) patch.mandateId = dto.mandateId ?? null;
    if (dto.poleId !== undefined) patch.poleId = dto.poleId ?? null;
    // The pair moves together or not at all: the CHECK refuses half a rule, and
    // "clear the quorum" has to be expressible.
    if (dto.quorumNumerator !== undefined || dto.quorumDenominator !== undefined) {
      const n = dto.quorumNumerator ?? current.quorumNumerator;
      const d = dto.quorumDenominator ?? current.quorumDenominator;
      if ((n === null) !== (d === null)) {
        throw new BadRequestException("Un quorum se règle avec un numérateur et un dénominateur.");
      }
      if (n !== null && d !== null && n > d) {
        throw new BadRequestException("Le quorum ne peut pas dépasser la totalité de l'effectif.");
      }
      patch.quorumNumerator = n;
      patch.quorumDenominator = d;
    }

    const [updated] = await this.db
      .update(acAssemblies)
      .set(patch)
      .where(eq(acAssemblies.id, id))
      .returning();
    return this.hydrate(updated);
  }

  async archive(id: string, orgScope: string | undefined): Promise<{ id: string }> {
    await this.require(id, orgScope);
    await this.db
      .update(acAssemblies)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(eq(acAssemblies.id, id));
    return { id };
  }

  /** Assert an assembly exists and belongs to the caller's org. */
  async require(id: string, orgScope: string | undefined): Promise<AssemblyRow> {
    const [row] = await this.db
      .select()
      .from(acAssemblies)
      .where(and(eq(acAssemblies.id, id), isNull(acAssemblies.deletedAt)))
      .limit(1);
    if (!row) throw new NotFoundException(`Réunion ${id} introuvable`);
    if (orgScope && row.orgId !== orgScope) {
      throw new NotFoundException(`Réunion ${id} introuvable`);
    }
    return row;
  }

  /**
   * Only a pôle meeting names a pôle, and the pôle has to be the org's own.
   *
   * Enforced here rather than by a CHECK constraint: a CHECK naming 'POLE'
   * cannot be created in the migration that adds that enum value, because
   * drizzle runs every pending migration in one transaction and Postgres refuses
   * to use a value added by ALTER TYPE ... ADD VALUE before it commits.
   */
  private async assertPole(
    orgId: string,
    kind: AssemblyKind,
    poleId: string | null,
  ): Promise<void> {
    if (kind !== "POLE") {
      if (poleId) throw new BadRequestException("Seule une réunion de pôle peut viser un pôle.");
      return;
    }
    if (!poleId) throw new BadRequestException("Choisis le pôle concerné par cette réunion.");
    const [pole] = await this.db
      .select({ id: acPoles.id })
      .from(acPoles)
      .where(and(eq(acPoles.id, poleId), eq(acPoles.orgId, orgId), isNull(acPoles.deletedAt)))
      .limit(1);
    if (!pole) throw new BadRequestException("Ce pôle n'existe pas dans ton organisation.");
  }

  /**
   * The quorum stamped on a new meeting: what the caller sent, else the org's
   * rule for the kind, else nothing. Copied onto the row rather than read back
   * later, so editing the org rule cannot rewrite a past verdict.
   */
  private async resolveQuorum(
    orgId: string,
    kind: AssemblyKind,
    dto: CreateAcAssemblyDto,
  ): Promise<{ numerator: number | null; denominator: number | null }> {
    if (dto.quorumNumerator !== undefined || dto.quorumDenominator !== undefined) {
      if (dto.quorumNumerator === undefined || dto.quorumDenominator === undefined) {
        throw new BadRequestException("Un quorum se règle avec un numérateur et un dénominateur.");
      }
      if (dto.quorumNumerator > dto.quorumDenominator) {
        throw new BadRequestException("Le quorum ne peut pas dépasser la totalité de l'effectif.");
      }
      return { numerator: dto.quorumNumerator, denominator: dto.quorumDenominator };
    }
    const rule = await this.quorumRules.forKind(orgId, kind);
    return { numerator: rule?.numerator ?? null, denominator: rule?.denominator ?? null };
  }

  /** The computed fields (`mandateYear`, `poleName`, `documentCount`) for one row. */
  private async hydrate(row: AssemblyRow): Promise<AcAssemblyDto> {
    const [extra] = await this.db
      .select({
        mandateYear: acMandates.mandateYear,
        poleName: acPoles.name,
        documentCount: count(acDocumentAssemblies.documentId),
      })
      .from(acAssemblies)
      .leftJoin(acMandates, eq(acMandates.id, acAssemblies.mandateId))
      .leftJoin(acPoles, eq(acPoles.id, acAssemblies.poleId))
      .leftJoin(acDocumentAssemblies, eq(acDocumentAssemblies.assemblyId, acAssemblies.id))
      .leftJoin(
        acDocuments,
        and(eq(acDocuments.id, acDocumentAssemblies.documentId), isNull(acDocuments.deletedAt)),
      )
      .where(eq(acAssemblies.id, row.id))
      .groupBy(acMandates.mandateYear, acPoles.name);

    return this.toDto(
      row,
      extra?.mandateYear ?? null,
      extra?.poleName ?? null,
      Number(extra?.documentCount ?? 0),
    );
  }

  /**
   * The mandate year a meeting belongs to, which is the electorate its quorum is
   * measured against. Falls back to the current term only when the meeting is
   * attached to no mandate at all.
   *
   * Never `currentAcMandate()` for an attached meeting: that cuts over in August
   * while A&C teams change around mid-May, so a May assembly keyed on the clock
   * would be measured against the successor's roster.
   */
  async mandateYearOf(assembly: { mandateId: string | null }): Promise<string> {
    if (!assembly.mandateId) return this.mandate.currentAcMandate();
    const [row] = await this.db
      .select({ year: acMandates.mandateYear })
      .from(acMandates)
      .where(eq(acMandates.id, assembly.mandateId))
      .limit(1);
    return row?.year ?? this.mandate.currentAcMandate();
  }

  /** The term whose window contains a date, used to default a meeting's mandate. */
  private async mandateCovering(orgId: string, heldOn: string): Promise<string | null> {
    const rows = await this.db
      .select({
        id: acMandates.id,
        year: acMandates.mandateYear,
        passation: acMandates.passationDate,
      })
      .from(acMandates)
      .where(and(eq(acMandates.orgId, orgId), isNull(acMandates.deletedAt)));
    const open = rows.filter((r) => !r.passation || r.passation >= heldOn);
    if (open.length === 0) return null;
    // NEWEST, not oldest: a handover date is routinely left blank, so several
    // terms read as open at once and the oldest one is last year's. The meeting
    // then hung off the wrong year and its quorum was measured against that
    // year's electorate. Same tie-break as `AcMandatesService.pickCurrent`.
    return open.reduce((a, b) => (b.year > a.year ? b : a)).id;
  }

  private toDto(
    row: AssemblyRow,
    mandateYear: string | null,
    poleName: string | null,
    documentCount: number,
  ): AcAssemblyDto {
    return {
      id: row.id,
      orgId: row.orgId,
      kind: row.kind,
      heldOn: row.heldOn,
      startTime: row.startTime,
      endTime: row.endTime,
      location: row.location,
      poleId: row.poleId,
      poleName,
      title: row.title,
      mandateId: row.mandateId,
      mandateYear,
      notes: row.notes,
      quorumNumerator: row.quorumNumerator,
      quorumDenominator: row.quorumDenominator,
      documentCount,
      createdAt: row.createdAt,
    };
  }
}
