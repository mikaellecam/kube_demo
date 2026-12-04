import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { and, eq, isNull } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { MandateService } from "@common/mandate/mandate.service";
import { students } from "@modules/students/entities/student.schema";
import { bdePoleMembers, type BdePoleMember } from "../entities/bde-pole-member.schema";
import { bdePoles } from "../entities/bde-pole.schema";
import { bdeRoles, type BdeRole } from "../entities/bde-role.schema";
import { BdePolesService } from "./bde-poles.service";
import { BdeRolesService } from "./bde-roles.service";
import { CreateBdePoleMemberDto, UpdateBdePoleMemberDto } from "../dto/bde-pole-member.dto";

export interface BdePoleMemberRow {
  id: string;
  poleId: string;
  mandateYear: string;
  role: BdeRole;
  student: {
    id: string;
    firstName: string;
    lastName: string;
    schoolEmail: string | null;
  };
  createdAt: Date;
}

@Injectable()
export class BdePoleMembersService {
  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly poles: BdePolesService,
    private readonly roles: BdeRolesService,
    private readonly mandate: MandateService,
  ) {}

  async list(poleId: string, mandateYear?: string): Promise<BdePoleMemberRow[]> {
    await this.poles.findById(poleId);
    const effectiveMandate = mandateYear ?? this.mandate.currentBdeMandate();

    const rows = await this.db
      .select({
        member: bdePoleMembers,
        student: students,
        role: bdeRoles,
      })
      .from(bdePoleMembers)
      .innerJoin(students, eq(students.id, bdePoleMembers.studentId))
      .innerJoin(bdeRoles, eq(bdeRoles.id, bdePoleMembers.roleId))
      .where(
        and(
          eq(bdePoleMembers.poleId, poleId),
          eq(bdePoleMembers.mandateYear, effectiveMandate),
          isNull(bdePoleMembers.deletedAt),
        ),
      )
      .orderBy(bdeRoles.sortOrder, students.lastName, students.firstName);

    return rows.map((r) => ({
      id: r.member.id,
      poleId: r.member.poleId,
      mandateYear: r.member.mandateYear,
      role: r.role,
      student: {
        id: r.student.id,
        firstName: r.student.firstName,
        lastName: r.student.lastName,
        schoolEmail: r.student.schoolEmail,
      },
      createdAt: r.member.createdAt,
    }));
  }

  async create(poleId: string, dto: CreateBdePoleMemberDto): Promise<BdePoleMemberRow> {
    const pole = await this.poles.findById(poleId);
    const role = await this.roles.findById(dto.roleId);

    const expectedScope = pole.isBureau ? "BUREAU" : "POLE";
    if (role.scope !== expectedScope) {
      throw new BadRequestException(
        `Role "${role.name}" (scope ${role.scope}) cannot be used in a ${expectedScope === "BUREAU" ? "bureau" : "pôle"}`,
      );
    }

    try {
      const [row] = await this.db
        .insert(bdePoleMembers)
        .values({
          poleId,
          studentId: dto.studentId,
          roleId: dto.roleId,
          mandateYear: dto.mandateYear,
        })
        .returning();

      return this.findRow(row.id);
    } catch (err: unknown) {
      if (isUniqueViolation(err)) {
        throw new ConflictException("Ce membre est déjà affecté à un pôle pour ce mandat");
      }
      throw err;
    }
  }

  async updateRole(memberId: string, dto: UpdateBdePoleMemberDto): Promise<BdePoleMemberRow> {
    const existing = await this.findMember(memberId);
    if (dto.roleId) {
      const role = await this.roles.findById(dto.roleId);
      const [pole] = await this.db
        .select()
        .from(bdePoles)
        .where(eq(bdePoles.id, existing.poleId))
        .limit(1);
      const expectedScope = pole?.isBureau ? "BUREAU" : "POLE";
      if (role.scope !== expectedScope) {
        throw new BadRequestException(
          `Role "${role.name}" (scope ${role.scope}) cannot be used in a ${expectedScope === "BUREAU" ? "bureau" : "pôle"}`,
        );
      }
    }
    await this.db
      .update(bdePoleMembers)
      .set({
        ...(dto.roleId !== undefined && { roleId: dto.roleId }),
        updatedAt: new Date(),
      })
      .where(eq(bdePoleMembers.id, memberId));
    return this.findRow(memberId);
  }

  /**
   * The pôles this person sits in for the current mandate. Decides who may run
   * a pôle's events (`EventAccessService`), so it reads the live mandate only.
   */
  async currentPoleIdsOf(studentId: string): Promise<string[]> {
    const rows = await this.db
      .select({ poleId: bdePoleMembers.poleId })
      .from(bdePoleMembers)
      .where(
        and(
          eq(bdePoleMembers.studentId, studentId),
          eq(bdePoleMembers.mandateYear, this.mandate.currentBdeMandate()),
          isNull(bdePoleMembers.deletedAt),
        ),
      );
    return rows.map((r) => r.poleId);
  }

  /**
   * Everyone sitting in any pôle this mandate, once each: who may be named
   * responsable of an event project.
   */
  async listCurrentPeople(): Promise<{ id: string; firstName: string; lastName: string }[]> {
    return this.db
      .selectDistinct({
        id: students.id,
        firstName: students.firstName,
        lastName: students.lastName,
      })
      .from(bdePoleMembers)
      .innerJoin(students, eq(students.id, bdePoleMembers.studentId))
      .where(
        and(
          eq(bdePoleMembers.mandateYear, this.mandate.currentBdeMandate()),
          isNull(bdePoleMembers.deletedAt),
        ),
      )
      .orderBy(students.lastName, students.firstName);
  }

  async remove(memberId: string): Promise<void> {
    await this.findMember(memberId);
    await this.db
      .update(bdePoleMembers)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(eq(bdePoleMembers.id, memberId));
  }

  private async findMember(id: string): Promise<BdePoleMember> {
    const [row] = await this.db
      .select()
      .from(bdePoleMembers)
      .where(and(eq(bdePoleMembers.id, id), isNull(bdePoleMembers.deletedAt)))
      .limit(1);
    if (!row) throw new NotFoundException(`Member ${id} not found`);
    return row;
  }

  private async findRow(id: string): Promise<BdePoleMemberRow> {
    const [row] = await this.db
      .select({
        member: bdePoleMembers,
        student: students,
        role: bdeRoles,
      })
      .from(bdePoleMembers)
      .innerJoin(students, eq(students.id, bdePoleMembers.studentId))
      .innerJoin(bdeRoles, eq(bdeRoles.id, bdePoleMembers.roleId))
      .where(eq(bdePoleMembers.id, id))
      .limit(1);
    if (!row) throw new NotFoundException(`Member ${id} not found`);
    return {
      id: row.member.id,
      poleId: row.member.poleId,
      mandateYear: row.member.mandateYear,
      role: row.role,
      student: {
        id: row.student.id,
        firstName: row.student.firstName,
        lastName: row.student.lastName,
        schoolEmail: row.student.schoolEmail,
      },
      createdAt: row.member.createdAt,
    };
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
