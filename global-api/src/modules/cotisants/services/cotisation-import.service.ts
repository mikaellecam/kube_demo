import { BadRequestException, Inject, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { and, asc, count, eq, isNull, ne, sql } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { AuditService } from "@common/audit/audit.service";
import { parseWorkbook, type ParsedSheet } from "@common/spreadsheet/workbook";
import { normalizePhone } from "@common/spreadsheet/phone";
import type { AuthenticatedUser } from "@common/auth/types";
import { students } from "@modules/students/entities/student.schema";
import { hasLiveIdentitySql } from "@modules/students/entities/student-identity.schema";
import { StudentResolverService } from "@modules/students/services/student-resolver.service";
import type { PaginatedResult } from "@common/dto/pagination.dto";
import { cotisationImports, type CotisationImport } from "../entities/cotisation-import.schema";
import {
  cotisationImportRows,
  type CotisationImportRow,
} from "../entities/cotisation-import-row.schema";
import { CotisantsService } from "./cotisants.service";
import { isUniqueViolation, paidAtFor, validateRowForCommit } from "./cotisation-import-commit";
import {
  applyCotisationMapping,
  suggestCotisationMapping,
  type CotisationColumnMapping,
} from "./cotisation-import-parse";
import {
  autoDecision,
  scoreCandidates,
  type MatchableStudent,
  type MatchCandidate,
} from "@modules/students/services/student-match";
import type { CotisantPaymentMethod, CotisationType } from "../dto/cotisant.dto";
import {
  type CommitCotisationImportDto,
  type CommitResultDto,
  type CotisationImportDto,
  type CotisationImportRowDto,
  type CotisationImportRowQueryDto,
  type CotisationMappingDto,
  type CotisationParseResultDto,
  type CotisationPreviewDto,
  type CreateCotisationImportDto,
  type ImportDecision,
  type UpdateCotisationImportDto,
  type UpdateCotisationImportRowDto,
} from "../dto/cotisation-import.dto";

const SAMPLE_ROWS = 8;
const ACCEPTED_EXTENSIONS = [".xlsx", ".xls", ".csv", ".tsv", ".txt"];
const DEFAULT_COMMIT_CHUNK = 25;

/**
 * Owns `cotisation_imports` and `cotisation_import_rows`.
 *
 * Persistence, matching and the commit. Authorization lives on the controller,
 * which is `@BdiOnly()` throughout: this creates `students` rows and posts to the
 * compta détaillée several hundred at a time, well above the permanence stand's
 * bar.
 *
 * Two shapes here are deliberate and worth keeping:
 *
 * The whole student table is loaded into memory once per scoring pass. The
 * alternative, `StudentsService.search` per row, is 300 round trips for a
 * 300-line file and still misses candidates, because that endpoint caps at 8
 * results and refuses queries under four characters.
 *
 * The commit is chunked and row by row rather than one transaction. Each row
 * triggers a treasury batch recompute and an awaited event, so a single request
 * over 300 rows would risk a proxy timeout; and a row that fails must not roll
 * back the 299 that worked.
 */
@Injectable()
export class CotisationImportService {
  private readonly logger = new Logger(CotisationImportService.name);

  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly resolver: StudentResolverService,
    private readonly cotisants: CotisantsService,
    private readonly audit: AuditService,
  ) {}

  // ── parsing ───────────────────────────────────────────────────────────────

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
      throw new BadRequestException("Aucune ligne exploitable dans ce fichier.");
    }
    return sheets;
  }

  /**
   * Turn the loose DTO into a mapping, refusing an incomplete one.
   *
   * Returns null when no mapping was supplied at all, which is the detection
   * call rather than an error.
   */
  private toMapping(dto: CotisationMappingDto): CotisationColumnMapping | null {
    if (!dto.nameMode && !dto.dateColumn) return null;
    if (!dto.dateColumn) throw new BadRequestException("Indique la colonne des dates.");
    if (!dto.nameMode) throw new BadRequestException("Choisis comment lire les noms.");
    if (dto.nameMode === "SPLIT" && !(dto.firstNameColumn && dto.lastNameColumn)) {
      throw new BadRequestException("Indique la colonne du prénom et celle du nom.");
    }
    if (dto.nameMode === "FULL" && !dto.fullNameColumn) {
      throw new BadRequestException("Indique la colonne qui contient le nom complet.");
    }

    return {
      sheetName: dto.sheetName,
      dateColumn: dto.dateColumn,
      nameMode: dto.nameMode,
      firstNameColumn: dto.firstNameColumn,
      lastNameColumn: dto.lastNameColumn,
      fullNameColumn: dto.fullNameColumn,
      fullNameOrder: dto.fullNameOrder ?? "LAST_FIRST",
      promotionColumn: dto.promotionColumn,
      phoneColumn: dto.phoneColumn,
      paymentMethodColumn: dto.paymentMethodColumn,
      cotisationTypeColumn: dto.cotisationTypeColumn,
    };
  }

  /** `[{"fromRow":2,"date":"2026-09-05"}]` from a multipart text field. */
  private toDateOverrides(raw: string | undefined): Record<number, string> {
    if (!raw?.trim()) return {};
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new BadRequestException("Les dates corrigées sont illisibles.");
    }
    if (!Array.isArray(parsed)) {
      throw new BadRequestException("Les dates corrigées doivent être une liste.");
    }
    const out: Record<number, string> = {};
    for (const entry of parsed) {
      const item = entry as { fromRow?: unknown; date?: unknown };
      const fromRow = Number(item.fromRow);
      const date = typeof item.date === "string" ? item.date : "";
      if (!Number.isInteger(fromRow) || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        throw new BadRequestException("Chaque date corrigée doit être au format AAAA-MM-JJ.");
      }
      out[fromRow] = date;
    }
    return out;
  }

  /** Inspect an upload. Stores nothing. */
  parse(
    file: Express.Multer.File | undefined,
    dto: CotisationMappingDto,
  ): CotisationParseResultDto {
    const sheets = this.read(file);
    const mapping = this.toMapping(dto);

    const result: CotisationParseResultDto = {
      sheets: sheets.map((s) => ({
        name: s.name,
        headers: s.headers,
        rowCount: s.rows.length,
        sampleRows: s.rows.slice(0, SAMPLE_ROWS),
      })),
      suggested: suggestCotisationMapping(sheets) as unknown as Record<string, unknown>,
    };
    if (mapping) {
      result.preview = this.toPreview(sheets, mapping, this.toDateOverrides(dto.dateOverrides));
    }
    return result;
  }

  private toPreview(
    sheets: ParsedSheet[],
    mapping: CotisationColumnMapping,
    overrides: Record<number, string>,
  ): CotisationPreviewDto {
    const mapped = applyCotisationMapping(sheets, mapping, overrides);
    return {
      rowCount: mapped.rows.length,
      sections: mapped.sections,
      // Both of these are surfaced BEFORE the commit because each is a row that
      // would fail there: a payment with no date has no batch, and one with no
      // method is never rolled into the ledger at all.
      undatedCount: mapped.rows.filter((r) => !r.paidOn).length,
      missingMethodCount: mapped.rows.filter((r) => !r.paymentMethod).length,
      duplicates: mapped.duplicates,
      skipped: mapped.skipped,
    };
  }

  // ── matching ──────────────────────────────────────────────────────────────

  /** Every live student, for one in-memory scoring pass over the whole file. */
  private async loadMatchable(): Promise<MatchableStudent[]> {
    return this.db
      .select({
        id: students.id,
        firstName: students.firstName,
        lastName: students.lastName,
        normalizedFullName: students.normalizedFullName,
        promotion: students.promotion,
        schoolEmail: students.schoolEmail,
        personalEmail: students.personalEmail,
        phone: students.phone,
        createdAt: students.createdAt,
        isClaimed: hasLiveIdentitySql,
      })
      .from(students)
      .where(isNull(students.archivedAt));
  }

  // ── import lifecycle ──────────────────────────────────────────────────────

  async create(
    file: Express.Multer.File | undefined,
    dto: CreateCotisationImportDto,
    actorId: string,
  ): Promise<CotisationImportDto> {
    const sheets = this.read(file);
    const mapping = this.toMapping(dto);
    if (!mapping)
      throw new BadRequestException("Confirme le mapping des colonnes avant d'importer.");
    const overrides = this.toDateOverrides(dto.dateOverrides);
    const mapped = applyCotisationMapping(sheets, mapping, overrides);
    if (mapped.rows.length === 0) {
      throw new BadRequestException("Aucune ligne exploitable avec ce mapping.");
    }

    const pool = await this.loadMatchable();

    const [imported] = await this.db
      .insert(cotisationImports)
      .values({
        label: dto.label,
        sourceFilename: file?.originalname ?? null,
        mandateYear: dto.mandateYear,
        mapping: mapping as unknown as Record<string, unknown>,
        rowCount: mapped.rows.length,
        importedBy: actorId,
      })
      .returning();

    const values = mapped.rows.map((row) => {
      const candidates = scoreCandidates(
        {
          firstName: row.firstName,
          lastName: row.lastName,
          promotion: row.promotion,
          phone: row.phone,
        },
        pool,
      );
      const auto = autoDecision(candidates);
      return {
        importId: imported.id,
        sheetName: row.sheet,
        sourceRow: row.sourceRow,
        raw: row.raw,
        firstName: row.firstName,
        lastName: row.lastName,
        promotion: row.promotion,
        phone: row.phone,
        paymentMethod: row.paymentMethod,
        cotisationType: row.cotisationType,
        paidOn: row.paidOn,
        candidates,
        warnings: row.warnings,
        decision: auto.decision as ImportDecision,
        decidedStudentId: auto.decision === "ATTACH" ? auto.studentId : null,
        // An automatic decision is NOT attributed to the person who uploaded the
        // file. They did not make it, and the audit trail should not say they did.
        decidedBy: null,
        decidedAt: auto.decision === "ATTACH" ? new Date() : null,
      };
    });

    // Chunked so a few hundred rows do not build one oversized statement.
    for (let i = 0; i < values.length; i += 200) {
      await this.db.insert(cotisationImportRows).values(values.slice(i, i + 200));
    }

    await this.audit.record({
      userId: actorId,
      entityType: "cotisation_import",
      entityId: imported.id,
      action: "CREATE",
      changes: {
        label: dto.label,
        mandateYear: dto.mandateYear,
        rowCount: mapped.rows.length,
        autoMatched: values.filter((v) => v.decision === "ATTACH").length,
      },
    });

    return this.findOne(imported.id);
  }

  /**
   * Re-run the matcher over every still-undecided row.
   *
   * Candidates are snapshotted when the import is created, so a student who signs
   * up the day after cannot be offered. During a rentrée that happens constantly,
   * and without this the reviewer would have to create a ghost for somebody who
   * now has an account, producing exactly the duplicate this feature exists to
   * avoid. Only PENDING rows are touched, so it can never revisit a human's call.
   */
  async rescore(id: string): Promise<{ rescored: number; autoMatched: number }> {
    await this.findImport(id);
    const pool = await this.loadMatchable();
    const pending = await this.db
      .select()
      .from(cotisationImportRows)
      .where(
        and(eq(cotisationImportRows.importId, id), eq(cotisationImportRows.decision, "PENDING")),
      );

    let autoMatched = 0;
    for (const row of pending) {
      const candidates = scoreCandidates(
        {
          firstName: row.firstName,
          lastName: row.lastName,
          promotion: row.promotion,
          phone: row.phone,
        },
        pool,
      );
      const auto = autoDecision(candidates);
      if (auto.decision === "ATTACH") autoMatched++;
      await this.db
        .update(cotisationImportRows)
        .set({
          candidates,
          decision: auto.decision as ImportDecision,
          decidedStudentId: auto.decision === "ATTACH" ? auto.studentId : null,
          decidedAt: auto.decision === "ATTACH" ? new Date() : null,
          updatedAt: new Date(),
        })
        .where(eq(cotisationImportRows.id, row.id));
    }
    return { rescored: pending.length, autoMatched };
  }

  async list(): Promise<CotisationImportDto[]> {
    const rows = await this.db
      .select()
      .from(cotisationImports)
      .where(isNull(cotisationImports.deletedAt))
      .orderBy(sql`${cotisationImports.createdAt} DESC`);
    return Promise.all(rows.map((r) => this.toDto(r)));
  }

  async findOne(id: string): Promise<CotisationImportDto> {
    return this.toDto(await this.findImport(id));
  }

  private async findImport(id: string): Promise<CotisationImport> {
    const [row] = await this.db
      .select()
      .from(cotisationImports)
      .where(and(eq(cotisationImports.id, id), isNull(cotisationImports.deletedAt)))
      .limit(1);
    if (!row) throw new NotFoundException("Import introuvable.");
    return row;
  }

  async update(id: string, dto: UpdateCotisationImportDto): Promise<CotisationImportDto> {
    await this.findImport(id);
    const patch: Partial<typeof cotisationImports.$inferInsert> = { updatedAt: new Date() };
    if (dto.label !== undefined) patch.label = dto.label;
    if (dto.selfClaimEnabled !== undefined) patch.selfClaimEnabled = dto.selfClaimEnabled;
    await this.db.update(cotisationImports).set(patch).where(eq(cotisationImports.id, id));
    return this.findOne(id);
  }

  /** Erase an import and its rows for good. Nominative data, post-import teardown. */
  async purge(id: string, actorId: string): Promise<void> {
    const found = await this.findImport(id);
    await this.db.delete(cotisationImportRows).where(eq(cotisationImportRows.importId, id));
    await this.db.delete(cotisationImports).where(eq(cotisationImports.id, id));
    await this.audit.record({
      userId: actorId,
      entityType: "cotisation_import",
      entityId: id,
      action: "DELETE",
      changes: { label: found.label, rowCount: found.rowCount },
    });
  }

  // ── rows ──────────────────────────────────────────────────────────────────

  async rows(
    id: string,
    query: CotisationImportRowQueryDto,
  ): Promise<PaginatedResult<CotisationImportRowDto>> {
    await this.findImport(id);
    const page = query.page ?? 1;
    const limit = query.limit ?? 50;
    const conditions = [eq(cotisationImportRows.importId, id)];
    if (query.decision) conditions.push(eq(cotisationImportRows.decision, query.decision));
    if (query.outcome) conditions.push(eq(cotisationImportRows.outcome, query.outcome));

    const where = and(...conditions);
    const [{ value: total }] = await this.db
      .select({ value: count() })
      .from(cotisationImportRows)
      .where(where);
    const data = await this.db
      .select({
        row: cotisationImportRows,
        student: {
          id: students.id,
          firstName: students.firstName,
          lastName: students.lastName,
          promotion: students.promotion,
        },
      })
      .from(cotisationImportRows)
      .leftJoin(students, eq(students.id, cotisationImportRows.decidedStudentId))
      .where(where)
      .orderBy(asc(cotisationImportRows.sheetName), asc(cotisationImportRows.sourceRow))
      .limit(limit)
      .offset((page - 1) * limit);

    return {
      data: data.map((r) => toRowDto(r.row, r.student)),
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    };
  }

  /** The next row awaiting a human, for the triage queue. */
  async nextPending(
    id: string,
  ): Promise<{ row: CotisationImportRowDto | null; remaining: number; total: number }> {
    const found = await this.findImport(id);
    const where = and(
      eq(cotisationImportRows.importId, id),
      eq(cotisationImportRows.decision, "PENDING"),
    );
    const [{ value: remaining }] = await this.db
      .select({ value: count() })
      .from(cotisationImportRows)
      .where(where);
    const [row] = await this.db
      .select()
      .from(cotisationImportRows)
      .where(where)
      .orderBy(asc(cotisationImportRows.sheetName), asc(cotisationImportRows.sourceRow))
      .limit(1);
    return { row: row ? toRowDto(row) : null, remaining, total: found.rowCount };
  }

  async updateRow(
    importId: string,
    rowId: string,
    dto: UpdateCotisationImportRowDto,
    actorId: string,
  ): Promise<CotisationImportRowDto> {
    await this.findImport(importId);
    const existing = await this.findRow(importId, rowId);
    // A FAILED row is editable, and that is the whole recovery path. It failed
    // because something about it was unusable (no payment method, no date), so
    // refusing to let anyone fix it would strand the payment with no way back
    // short of purging the import and starting over.
    //
    // An IMPORTED or DUPLICATE row stays closed: its cotisation exists, and the
    // primitive for changing one is archive-then-record in the register, not an
    // edit here.
    if (existing.outcome !== "PENDING" && existing.outcome !== "FAILED") {
      throw new BadRequestException(
        "Cette ligne a déjà été enregistrée. Corrige la cotisation depuis le registre.",
      );
    }

    const patch: Partial<typeof cotisationImportRows.$inferInsert> = { updatedAt: new Date() };
    // Correcting a failure puts it back in the queue to be retried. Without this
    // the commit would never look at it again: it selects on outcome = PENDING.
    if (existing.outcome === "FAILED") {
      patch.outcome = "PENDING";
      patch.error = null;
    }

    if (dto.firstName !== undefined) patch.firstName = dto.firstName.trim();
    if (dto.lastName !== undefined) patch.lastName = dto.lastName.trim();
    if (dto.promotion !== undefined) patch.promotion = dto.promotion || null;
    if (dto.phone !== undefined) patch.phone = dto.phone ? normalizePhone(dto.phone) : null;
    if (dto.paymentMethod !== undefined) patch.paymentMethod = dto.paymentMethod;
    if (dto.cotisationType !== undefined) patch.cotisationType = dto.cotisationType || null;
    if (dto.paidOn !== undefined) patch.paidOn = dto.paidOn.slice(0, 10);
    if (dto.schoolEmail !== undefined) patch.schoolEmail = dto.schoolEmail.toLowerCase() || null;

    if (dto.decision !== undefined) {
      if (dto.decision === "ATTACH") {
        if (!dto.studentId) {
          throw new BadRequestException("Choisis l'étudiant auquel rattacher cette cotisation.");
        }
        const [student] = await this.db
          .select({ id: students.id })
          .from(students)
          .where(and(eq(students.id, dto.studentId), isNull(students.archivedAt)))
          .limit(1);
        if (!student) throw new NotFoundException("Étudiant introuvable.");
        patch.decidedStudentId = student.id;
      } else {
        // CREATE, SKIP and the PENDING undo all drop any previous target, so a
        // row switched away from ATTACH cannot keep pointing at somebody.
        patch.decidedStudentId = null;
      }
      patch.decision = dto.decision;
      patch.decidedBy = dto.decision === "PENDING" ? null : actorId;
      patch.decidedAt = dto.decision === "PENDING" ? null : new Date();
    }

    await this.db.update(cotisationImportRows).set(patch).where(eq(cotisationImportRows.id, rowId));
    return toRowDto(await this.findRow(importId, rowId));
  }

  private async findRow(importId: string, rowId: string): Promise<CotisationImportRow> {
    const [row] = await this.db
      .select()
      .from(cotisationImportRows)
      .where(and(eq(cotisationImportRows.id, rowId), eq(cotisationImportRows.importId, importId)))
      .limit(1);
    if (!row) throw new NotFoundException("Ligne introuvable.");
    return row;
  }

  // ── commit ────────────────────────────────────────────────────────────────

  /**
   * Turn decided rows into cotisations, `limit` at a time.
   *
   * Row by row on purpose. A failure is recorded on its own row and the run
   * continues: a single bad line must never roll back the ones that worked, and
   * the outcome column is what the reviewer reconciles against the spreadsheet
   * afterwards.
   *
   * Idempotent. Only rows still at `outcome = PENDING` are picked up, so calling
   * this again after a partial run resumes rather than double-charging.
   */
  async commit(
    id: string,
    actor: AuthenticatedUser,
    dto: CommitCotisationImportDto,
  ): Promise<CommitResultDto> {
    const imported = await this.findImport(id);
    const limit = dto.limit ?? DEFAULT_COMMIT_CHUNK;

    await this.db
      .update(cotisationImports)
      .set({ status: "COMMITTING", updatedAt: new Date() })
      .where(eq(cotisationImports.id, id));

    const batch = await this.db
      .select()
      .from(cotisationImportRows)
      .where(
        and(
          eq(cotisationImportRows.importId, id),
          eq(cotisationImportRows.outcome, "PENDING"),
          ne(cotisationImportRows.decision, "PENDING"),
        ),
      )
      .orderBy(asc(cotisationImportRows.sheetName), asc(cotisationImportRows.sourceRow))
      .limit(limit);

    const tally = { imported: 0, duplicates: 0, skipped: 0, failed: 0 };
    for (const row of batch) {
      const result = await this.commitRow(row, imported, actor);
      tally[result] += 1;
    }

    const remaining = await this.countReady(id);
    const undecided = await this.countDecision(id, "PENDING");
    const status = remaining === 0 && undecided === 0 ? "DONE" : "REVIEWING";
    await this.db
      .update(cotisationImports)
      .set({ status, updatedAt: new Date() })
      .where(eq(cotisationImports.id, id));

    return { processed: batch.length, remaining, status, ...tally };
  }

  private async commitRow(
    row: CotisationImportRow,
    imported: CotisationImport,
    actor: AuthenticatedUser,
  ): Promise<"imported" | "duplicates" | "skipped" | "failed"> {
    if (row.decision === "SKIP") {
      await this.finishRow(row.id, { outcome: "SKIPPED" });
      return "skipped";
    }

    // A row that would produce a payment the accounts never see fails loudly
    // rather than importing something half-recorded. See `validateRowForCommit`.
    const check = validateRowForCommit({
      paidOn: row.paidOn,
      paymentMethod: row.paymentMethod as CotisantPaymentMethod | null,
    });
    if (!check.ok) {
      await this.finishRow(row.id, { outcome: "FAILED", error: check.error });
      return "failed";
    }

    try {
      const studentId = await this.resolveTarget(row, actor);
      const cotisant = await this.cotisants.createForImport({
        studentId,
        mandateYear: imported.mandateYear,
        paidAt: paidAtFor(check.paidOn),
        paymentMethod: check.paymentMethod,
        cotisationType: (row.cotisationType as CotisationType | null) ?? null,
        notes: `Import ${imported.label}, ligne ${row.sourceRow}`,
        recordedBy: actor.sub,
      });
      await this.finishRow(row.id, {
        outcome: "IMPORTED",
        cotisantId: cotisant.id,
        // Recorded for BOTH decisions, not just ATTACH: this is the only link
        // from a ghost back to the line that created it, and the mobile claim
        // path needs it to find the row whose phone number is the secret.
        studentId,
      });
      return "imported";
    } catch (err) {
      if (isUniqueViolation(err)) {
        // The partial unique on (student_id, mandate_year) is the re-run guard:
        // this person already has an active cotisation for this mandate.
        await this.finishRow(row.id, {
          outcome: "DUPLICATE",
          error: "Cet étudiant a déjà une cotisation active pour ce mandat.",
        });
        return "duplicates";
      }
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`Import row ${row.id} failed: ${message}`);
      await this.finishRow(row.id, { outcome: "FAILED", error: message.slice(0, 500) });
      return "failed";
    }
  }

  /** The student this row lands on: the one a human picked, or a fresh ghost. */
  private async resolveTarget(row: CotisationImportRow, actor: AuthenticatedUser): Promise<string> {
    if (row.decision === "ATTACH") {
      if (!row.decidedStudentId) throw new Error("Ligne à rattacher sans étudiant choisi.");
      const [student] = await this.db
        .select({ id: students.id })
        .from(students)
        .where(and(eq(students.id, row.decidedStudentId), isNull(students.archivedAt)))
        .limit(1);
      if (!student) throw new Error("L'étudiant choisi n'existe plus.");
      return student.id;
    }

    const outcome = await this.resolver.resolveOrCreate({
      firstName: row.firstName,
      lastName: row.lastName,
      // Only ever an address a human typed. A derived one must never be written
      // to the resolver's matching key.
      schoolEmail: row.schoolEmail,
      phone: row.phone,
      promotion: row.promotion,
      // The human already made the name decision in the review queue. Leaving
      // this on would return `ambiguous` for every row with a namesake and stall
      // the commit on work that has already been done.
      allowNameMatch: false,
      createdVia: "IMPORT",
      createdBy: actor.sub,
    });
    if (outcome.kind === "ambiguous") {
      throw new Error("Plusieurs fiches correspondent, choisis-en une dans la file de revue.");
    }
    if (outcome.kind === "would-create")
      throw new Error("dryRun outcome leaked from resolveOrCreate");
    return outcome.student.id;
  }

  private async finishRow(
    rowId: string,
    patch: {
      outcome: "IMPORTED" | "DUPLICATE" | "SKIPPED" | "FAILED";
      cotisantId?: string;
      studentId?: string;
      error?: string;
    },
  ): Promise<void> {
    await this.db
      .update(cotisationImportRows)
      .set({
        outcome: patch.outcome,
        cotisantId: patch.cotisantId ?? null,
        ...(patch.studentId ? { decidedStudentId: patch.studentId } : {}),
        error: patch.error ?? null,
        updatedAt: new Date(),
      })
      .where(eq(cotisationImportRows.id, rowId));
  }

  // ── counts ────────────────────────────────────────────────────────────────

  /** Decided but not yet committed. */
  private async countReady(id: string): Promise<number> {
    const [{ value }] = await this.db
      .select({ value: count() })
      .from(cotisationImportRows)
      .where(
        and(
          eq(cotisationImportRows.importId, id),
          eq(cotisationImportRows.outcome, "PENDING"),
          ne(cotisationImportRows.decision, "PENDING"),
        ),
      );
    return value;
  }

  private async countDecision(id: string, decision: ImportDecision): Promise<number> {
    const [{ value }] = await this.db
      .select({ value: count() })
      .from(cotisationImportRows)
      .where(
        and(eq(cotisationImportRows.importId, id), eq(cotisationImportRows.decision, decision)),
      );
    return value;
  }

  private async toDto(row: CotisationImport): Promise<CotisationImportDto> {
    const byDecision = await this.db
      .select({ decision: cotisationImportRows.decision, value: count() })
      .from(cotisationImportRows)
      .where(eq(cotisationImportRows.importId, row.id))
      .groupBy(cotisationImportRows.decision);
    const byOutcome = await this.db
      .select({ outcome: cotisationImportRows.outcome, value: count() })
      .from(cotisationImportRows)
      .where(eq(cotisationImportRows.importId, row.id))
      .groupBy(cotisationImportRows.outcome);

    const counts = {} as CotisationImportDto["counts"];
    for (const r of byDecision) counts[r.decision] = r.value;
    for (const r of byOutcome) counts[r.outcome] = (counts[r.outcome] ?? 0) + r.value;

    // What is still WAITING to be recorded, as opposed to what the file contains.
    // `counts` groups by decision over every row, so after a commit it still
    // reports 152 ATTACH — all of them already recorded. Driving the recap and
    // the button off that told the operator there was work left when there was
    // none.
    const readyRows = await this.db
      .select({ decision: cotisationImportRows.decision, value: count() })
      .from(cotisationImportRows)
      .where(
        and(
          eq(cotisationImportRows.importId, row.id),
          eq(cotisationImportRows.outcome, "PENDING"),
          ne(cotisationImportRows.decision, "PENDING"),
        ),
      )
      .groupBy(cotisationImportRows.decision);
    const ready = { ATTACH: 0, CREATE: 0, SKIP: 0 } as CotisationImportDto["ready"];
    for (const r of readyRows) {
      if (r.decision === "ATTACH" || r.decision === "CREATE" || r.decision === "SKIP") {
        ready[r.decision] = r.value;
      }
    }

    return {
      id: row.id,
      label: row.label,
      sourceFilename: row.sourceFilename,
      mandateYear: row.mandateYear,
      status: row.status,
      rowCount: row.rowCount,
      selfClaimEnabled: row.selfClaimEnabled,
      counts,
      ready,
      createdAt: row.createdAt.toISOString(),
    };
  }
}

function toRowDto(
  row: CotisationImportRow,
  decidedStudent: CotisationImportRowDto["decidedStudent"] = null,
): CotisationImportRowDto {
  return {
    id: row.id,
    importId: row.importId,
    sheetName: row.sheetName,
    sourceRow: row.sourceRow,
    firstName: row.firstName,
    lastName: row.lastName,
    promotion: row.promotion,
    phone: row.phone,
    paymentMethod: row.paymentMethod as CotisantPaymentMethod | null,
    cotisationType: row.cotisationType as CotisationType | null,
    paidOn: row.paidOn,
    schoolEmail: row.schoolEmail,
    candidates: (row.candidates ?? []) as MatchCandidate[],
    warnings: (row.warnings ?? []) as string[],
    decision: row.decision,
    decidedStudentId: row.decidedStudentId,
    decidedStudent,
    outcome: row.outcome,
    cotisantId: row.cotisantId,
    error: row.error,
    raw: (row.raw ?? {}) as Record<string, string>,
  };
}
