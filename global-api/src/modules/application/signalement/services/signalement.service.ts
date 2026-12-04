import { BadRequestException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { and, desc, eq, isNull, sql, type SQL } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { problemReports, type ProblemReport } from "../entities/problem-report.schema";
import { students, type Student } from "@modules/students/entities/student.schema";
import {
  CreateProblemReportDto,
  ProblemReportQueryDto,
  UpdateProblemReportDto,
} from "../dto/problem-report.dto";
import type { PaginatedResult } from "@common/dto/pagination.dto";

/** Anti-flood: a submitter can have at most this many OPEN reports at once. */
const MAX_OPEN_PER_USER = 5;

/** A report plus the submitter's contact info (resolved, not stored on the row). */
export type ProblemReportWithSubmitter = ProblemReport & {
  submitter: {
    id: string;
    firstName: string;
    lastName: string;
    schoolEmail: string | null;
    bdeEmail: string | null;
  } | null;
};

@Injectable()
export class SignalementService {
  constructor(@Inject(DATABASE_CONNECTION) private readonly db: Database) {}

  async create(input: {
    reportedBy: string;
    studentId: string | null;
    dto: CreateProblemReportDto;
  }): Promise<ProblemReport> {
    // Best-effort anti-flood: a check-then-insert, so parallel requests from the
    // same user could momentarily exceed the cap. That's acceptable — reports are
    // attributable (authenticated), so an abuser is identifiable and ignorable.
    const [open] = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(problemReports)
      .where(
        and(
          eq(problemReports.reportedBy, input.reportedBy),
          eq(problemReports.status, "OPEN"),
          isNull(problemReports.deletedAt),
        ),
      );
    if ((open?.count ?? 0) >= MAX_OPEN_PER_USER) {
      throw new BadRequestException(
        "Tu as déjà plusieurs signalements en cours. On les traite au plus vite — réessaie plus tard.",
      );
    }

    const [row] = await this.db
      .insert(problemReports)
      .values({
        reportedBy: input.reportedBy,
        studentId: input.studentId,
        category: input.dto.category,
        message: input.dto.message.trim(),
        appContext: input.dto.appContext ?? null,
      })
      .returning();
    return row;
  }

  async list(query: ProblemReportQueryDto): Promise<PaginatedResult<ProblemReportWithSubmitter>> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 50;
    const conditions: SQL[] = [isNull(problemReports.deletedAt)];
    if (query.status) conditions.push(eq(problemReports.status, query.status));
    const where = and(...conditions);

    const [rows, totalRows] = await Promise.all([
      this.db
        .select({ report: problemReports, student: students })
        .from(problemReports)
        .leftJoin(
          students,
          and(eq(students.id, problemReports.studentId), isNull(students.archivedAt)),
        )
        .where(where)
        .orderBy(desc(problemReports.createdAt))
        .limit(limit)
        .offset((page - 1) * limit),
      this.db
        .select({ count: sql<number>`count(*)::int` })
        .from(problemReports)
        .where(where),
    ]);
    const total = totalRows[0]?.count ?? 0;
    return {
      data: rows.map((r) => toWithSubmitter(r.report, r.student)),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 1,
    };
  }

  async findById(id: string): Promise<ProblemReportWithSubmitter> {
    const [row] = await this.db
      .select({ report: problemReports, student: students })
      .from(problemReports)
      .leftJoin(
        students,
        and(eq(students.id, problemReports.studentId), isNull(students.archivedAt)),
      )
      .where(and(eq(problemReports.id, id), isNull(problemReports.deletedAt)))
      .limit(1);
    if (!row) throw new NotFoundException(`Signalement ${id} introuvable`);
    return toWithSubmitter(row.report, row.student);
  }

  async update(
    id: string,
    dto: UpdateProblemReportDto,
    handledBy: string,
  ): Promise<ProblemReportWithSubmitter> {
    await this.findById(id);
    const patch: Partial<typeof problemReports.$inferInsert> = {
      updatedAt: new Date(),
      handledBy,
    };
    if (dto.status !== undefined) patch.status = dto.status;
    if (dto.handledNotes !== undefined) patch.handledNotes = dto.handledNotes || null;
    await this.db.update(problemReports).set(patch).where(eq(problemReports.id, id));
    return this.findById(id);
  }
}

function toWithSubmitter(r: ProblemReport, s: Student | null): ProblemReportWithSubmitter {
  return {
    ...r,
    submitter: s
      ? {
          id: s.id,
          firstName: s.firstName,
          lastName: s.lastName,
          schoolEmail: s.schoolEmail,
          bdeEmail: s.bdeEmail,
        }
      : null,
  };
}
