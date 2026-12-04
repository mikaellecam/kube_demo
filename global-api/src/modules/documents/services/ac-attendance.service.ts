import { BadRequestException, Inject, Injectable } from "@nestjs/common";
import { eq } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { RostersService, type RosterRowDto } from "@modules/rosters/services/rosters.service";
import { acAssemblyAttendance } from "../entities/ac-assembly-attendance.schema";
import { AcAssembliesService } from "./ac-assemblies.service";
import { computeQuorum, type QuorumOutcome } from "./quorum";
import type {
  AttendanceRowDto,
  AttendanceSheetDto,
  RecordAttendanceDto,
} from "../dto/ac-attendance.dto";

/**
 * The feuille de présence of one meeting, and the quorum it produces.
 *
 * Two rules here are load-bearing and both look like candidates for
 * "simplification":
 *
 * 1. The sheet is the live roster of the meeting's mandate UNION every
 *    membership that already has a recorded line, and the electorate is the size
 *    of that union. Deriving it from the live roster alone would drop a member
 *    archived after the assembly was held, shrink the denominator and silently
 *    change a past assembly's quorum ratio.
 * 2. A pouvoir held by someone who did not turn up is void. Counting it would
 *    inflate a figure used to declare an assembly valid.
 */
@Injectable()
export class AcAttendanceService {
  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly assemblies: AcAssembliesService,
    private readonly rosters: RostersService,
  ) {}

  async sheet(assemblyId: string, orgScope: string | undefined): Promise<AttendanceSheetDto> {
    const assembly = await this.assemblies.require(assemblyId, orgScope);
    const mandateYear = await this.assemblies.mandateYearOf(assembly);
    const { rows, recorded } = await this.buildRows(assembly.orgId, mandateYear, assemblyId);

    return {
      assemblyId,
      mandateYear,
      rows,
      quorum: this.quorumFrom(assembly, rows),
      recordedCount: recorded,
    };
  }

  /**
   * Saves the whole sheet at once: every line sent is written, and every member
   * not sent has their line removed. One transaction, so the quorum can never be
   * read against a half-saved sheet.
   */
  async record(
    assemblyId: string,
    dto: RecordAttendanceDto,
    orgScope: string | undefined,
    userId: string,
  ): Promise<AttendanceSheetDto> {
    const assembly = await this.assemblies.require(assemblyId, orgScope);
    const mandateYear = await this.assemblies.mandateYearOf(assembly);
    const eligible = new Set(
      (await this.eligibleMemberships(assembly.orgId, mandateYear, assemblyId)).map((m) => m.id),
    );

    const seen = new Set<string>();
    for (const line of dto.lines) {
      if (!eligible.has(line.membershipId)) {
        throw new BadRequestException("Une ligne vise un membre absent de l'effectif du mandat.");
      }
      if (seen.has(line.membershipId)) {
        throw new BadRequestException("Un membre apparaît deux fois dans la feuille de présence.");
      }
      seen.add(line.membershipId);

      const proxy = line.representedByMembershipId;
      if (!proxy) continue;
      if (line.status === "PRESENT") {
        throw new BadRequestException("Un membre présent n'a pas besoin d'être représenté.");
      }
      if (proxy === line.membershipId) {
        throw new BadRequestException("Un membre ne peut pas se représenter lui-même.");
      }
      if (!eligible.has(proxy)) {
        throw new BadRequestException(
          "Une procuration désigne quelqu'un qui n'est pas dans l'effectif du mandat.",
        );
      }
    }

    await this.db.transaction(async (tx) => {
      await tx.delete(acAssemblyAttendance).where(eq(acAssemblyAttendance.assemblyId, assemblyId));
      if (dto.lines.length > 0) {
        await tx.insert(acAssemblyAttendance).values(
          dto.lines.map((line) => ({
            assemblyId,
            membershipId: line.membershipId,
            orgId: assembly.orgId,
            mandateYear,
            status: line.status,
            representedByMembershipId: line.representedByMembershipId ?? null,
            recordedBy: userId,
          })),
        );
      }
    });

    return this.sheet(assemblyId, orgScope);
  }

  /** Quorum for one assembly, used by the list and the timeline. */
  async quorumFor(
    assembly: {
      id: string;
      orgId: string;
      quorumNumerator: number | null;
      quorumDenominator: number | null;
    },
    mandateYear: string,
  ): Promise<QuorumOutcome | null> {
    if (assembly.quorumNumerator === null || assembly.quorumDenominator === null) return null;
    const { rows } = await this.buildRows(assembly.orgId, mandateYear, assembly.id);
    return this.quorumFrom(assembly, rows);
  }

  /**
   * The live roster of the meeting's mandate, plus anyone already recorded on
   * this meeting who has since left it. `listByIds` deliberately does not filter
   * `archivedAt`; see its doc comment.
   */
  private async eligibleMemberships(
    orgId: string,
    mandateYear: string,
    assemblyId: string,
  ): Promise<(RosterRowDto & { archived: boolean })[]> {
    const live = await this.rosters.list(orgId, mandateYear, undefined);
    const recordedIds = await this.db
      .select({ membershipId: acAssemblyAttendance.membershipId })
      .from(acAssemblyAttendance)
      .where(eq(acAssemblyAttendance.assemblyId, assemblyId));

    const liveIds = new Set(live.map((m) => m.id));
    const missing = [...new Set(recordedIds.map((r) => r.membershipId))].filter(
      (id) => !liveIds.has(id),
    );
    const departed = await this.rosters.listByIds(missing);

    return [
      ...live.map((m) => ({ ...m, archived: false })),
      ...departed.map((m) => ({ ...m, archived: true })),
    ].sort(
      (a, b) =>
        a.student.lastName.localeCompare(b.student.lastName, "fr") ||
        a.student.firstName.localeCompare(b.student.firstName, "fr"),
    );
  }

  private async buildRows(
    orgId: string,
    mandateYear: string,
    assemblyId: string,
  ): Promise<{ rows: AttendanceRowDto[]; recorded: number }> {
    const members = await this.eligibleMemberships(orgId, mandateYear, assemblyId);
    const lines = await this.db
      .select()
      .from(acAssemblyAttendance)
      .where(eq(acAssemblyAttendance.assemblyId, assemblyId));

    const byMembership = new Map(lines.map((l) => [l.membershipId, l]));
    const nameOf = new Map(
      members.map((m) => [m.id, `${m.student.firstName} ${m.student.lastName}`.trim()]),
    );

    const rows = members.map((m) => {
      const line = byMembership.get(m.id);
      return {
        membershipId: m.id,
        studentId: m.student.id,
        firstName: m.student.firstName,
        lastName: m.student.lastName,
        archived: m.archived,
        status: line?.status ?? null,
        representedByMembershipId: line?.representedByMembershipId ?? null,
        representedByName: line?.representedByMembershipId
          ? (nameOf.get(line.representedByMembershipId) ?? null)
          : null,
      };
    });
    return { rows, recorded: lines.length };
  }

  private quorumFrom(
    assembly: { quorumNumerator: number | null; quorumDenominator: number | null },
    rows: AttendanceRowDto[],
  ): QuorumOutcome | null {
    const present = new Set(rows.filter((r) => r.status === "PRESENT").map((r) => r.membershipId));
    return computeQuorum(
      { numerator: assembly.quorumNumerator, denominator: assembly.quorumDenominator },
      rows.length,
      {
        present: present.size,
        // A pouvoir given to somebody who did not turn up is void.
        represented: rows.filter(
          (r) =>
            r.status !== "PRESENT" &&
            r.representedByMembershipId !== null &&
            present.has(r.representedByMembershipId),
        ).length,
      },
    );
  }
}
