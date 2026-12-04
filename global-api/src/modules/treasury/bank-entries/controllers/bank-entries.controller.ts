import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  UploadedFiles,
  UseInterceptors,
} from "@nestjs/common";
import { FileFieldsInterceptor } from "@nestjs/platform-express";
import { ApiBearerAuth, ApiConsumes, ApiOperation, ApiTags } from "@nestjs/swagger";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { RequireGrant } from "@common/auth/decorators/grant.decorator";
import { AuthGroup, GrantLevel, type AuthenticatedUser } from "@common/auth/types";
import { Audit } from "@common/audit/audit.decorator";
import { ThrottleUpload } from "@common/throttler/throttling";
import { BANK_STATEMENT_IMPORT_UPLOAD_LIMITS } from "@common/files/upload-limits";
import { BankStatementImportService } from "../services/bank-statement-import.service";
import { parseStatementPatches } from "../dto/bank-statement-import.dto";
import { BankEntriesService } from "../services/bank-entries.service";
import { BankAccountConfigService } from "../services/bank-account-config.service";
import { OrganizationsService } from "@modules/organizations/services/organizations.service";
import { bdeScope } from "@modules/treasury/scope";
import { ReconciliationsService } from "../services/reconciliations.service";
import {
  BankEntryQueryDto,
  CreateBankEntryDto,
  CreateReconciliationDto,
  ArchiveBankEntriesDto,
  UpdateBankEntryDto,
  UpsertBankConfigDto,
} from "../dto/bank-entry.dto";

/** A statement upload, or a readable refusal rather than a cast to undefined. */
function requireStatement(files: { file?: Express.Multer.File[] }): Express.Multer.File {
  const file = files.file?.[0];
  if (!file) throw new BadRequestException("Aucun fichier de relevé fourni.");
  return file;
}

@ApiTags("treasury / bank-entries")
@ApiBearerAuth()
@Controller("treasury/bank-entries")
@AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF)
export class BankEntriesController {
  constructor(
    private readonly entries: BankEntriesService,
    private readonly config: BankAccountConfigService,
    private readonly reconciliations: ReconciliationsService,
    private readonly statements: BankStatementImportService,
    private readonly organizations: OrganizationsService,
  ) {}

  /** This controller serves the BDE's own books only; A&C reach theirs under `my-org`. */
  private async books() {
    return bdeScope(await this.organizations.umbrellaOrgId());
  }

  @Get("config")
  @RequireGrant("treasury", GrantLevel.READ)
  @ApiOperation({ summary: "Bank account configuration (opening balance, label)" })
  async getConfig() {
    return this.config.get(await this.books());
  }

  @Put("config")
  @RequireGrant("treasury", GrantLevel.WRITE)
  @Audit({ entityType: "bank_account_config" })
  async upsertConfig(@Body() dto: UpsertBankConfigDto) {
    return this.config.upsert(dto, await this.books());
  }

  @Get("summary")
  @RequireGrant("treasury", GrantLevel.READ)
  @ApiOperation({ summary: "Current balance, plus the opening balance it started from" })
  async summary() {
    return this.entries.summary(await this.books());
  }

  @Get()
  @RequireGrant("treasury", GrantLevel.READ)
  @ApiOperation({ summary: "List bank entries with running balance + reconciled state" })
  async list(@Query() query: BankEntryQueryDto) {
    return this.entries.list(query, await this.books());
  }

  // ── Statement import ─────────────────────────────────────────────
  //
  // The statement and the treasurer's corrections both travel as FILE parts.
  // Corrections are not a multipart text field because `uploadLimits` caps
  // those at 8 kB and multer aborts rather than truncating past it, which a
  // treasurer correcting a full month would hit as a bare 500.

  @Get("import/batches")
  @RequireGrant("treasury", GrantLevel.READ)
  @ApiOperation({ summary: "The last imported statements, so an undo stays reachable" })
  async importBatches() {
    return this.statements.recentBatches(await this.books());
  }

  @Post("import/preview")
  @RequireGrant("treasury", GrantLevel.WRITE)
  @ThrottleUpload()
  @UseInterceptors(
    FileFieldsInterceptor([{ name: "file", maxCount: 1 }], {
      limits: BANK_STATEMENT_IMPORT_UPLOAD_LIMITS,
    }),
  )
  @ApiConsumes("multipart/form-data")
  @HttpCode(200)
  @ApiOperation({
    summary: "Read a bank statement: lines, duplicates, balance checks. Stores nothing.",
  })
  async previewImport(@UploadedFiles() files: { file?: Express.Multer.File[] }) {
    return this.statements.preview(requireStatement(files).buffer, await this.books());
  }

  @Post("import")
  @RequireGrant("treasury", GrantLevel.WRITE)
  @ThrottleUpload()
  @UseInterceptors(
    FileFieldsInterceptor(
      [
        { name: "file", maxCount: 1 },
        { name: "patches", maxCount: 1 },
      ],
      { limits: BANK_STATEMENT_IMPORT_UPLOAD_LIMITS },
    ),
  )
  @ApiConsumes("multipart/form-data")
  // The handler returns the statement metadata at top level with the batch uuid
  // as `id`. For a CREATE the audit interceptor takes `changes` from the
  // RESPONSE and resolves the entity id from `response.id`, so filename,
  // period, balances and counts are all recorded without a second write.
  @Audit({ entityType: "bank_statement_import" })
  @ApiOperation({ summary: "Import a bank statement with the treasurer's corrections applied" })
  async commitImport(
    @UploadedFiles() files: { file?: Express.Multer.File[]; patches?: Express.Multer.File[] },
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const statement = requireStatement(files);
    return this.statements.commit(
      statement.buffer,
      parseStatementPatches(files.patches?.[0]?.buffer),
      statement.originalname,
      await this.books(),
      user.sub,
    );
  }

  @Post("import/:batchId/undo")
  @RequireGrant("treasury", GrantLevel.WRITE)
  @Audit({ entityType: "bank_entry", action: "UPDATE", idFrom: "param", paramName: "batchId" })
  @ApiOperation({ summary: "Archive every entry of one import" })
  async undoImport(
    @Param("batchId", ParseUUIDPipe) batchId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.statements.undo(batchId, await this.books(), user.sub);
  }

  @Post("archive")
  @RequireGrant("treasury", GrantLevel.WRITE)
  // Audited per row inside the service: a multi-row write has no single entity
  // id for the interceptor, and `singleton: true` would write a non-uuid into
  // `audit_logs.entity_id` and lose the trail silently.
  @ApiOperation({ summary: "Archive several bank entries in one request" })
  async archiveMany(@Body() dto: ArchiveBankEntriesDto, @CurrentUser() user: AuthenticatedUser) {
    return this.entries.archiveMany(dto.ids, await this.books(), user.sub);
  }

  @Get(":id")
  @RequireGrant("treasury", GrantLevel.READ)
  async findOne(@Param("id", ParseUUIDPipe) id: string) {
    return this.entries.findById(id, await this.books());
  }

  @Post()
  @RequireGrant("treasury", GrantLevel.WRITE)
  @Audit({ entityType: "bank_entry" })
  async create(@Body() dto: CreateBankEntryDto, @CurrentUser() user: AuthenticatedUser) {
    return this.entries.create(dto, await this.books(), user.sub);
  }

  @Patch(":id")
  @RequireGrant("treasury", GrantLevel.WRITE)
  @Audit({ entityType: "bank_entry", idFrom: "param" })
  async update(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: UpdateBankEntryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.entries.update(id, dto, await this.books(), user.sub);
  }

  @Delete(":id")
  @RequireGrant("treasury", GrantLevel.WRITE)
  @HttpCode(204)
  @Audit({ entityType: "bank_entry", action: "DELETE", idFrom: "param" })
  async archive(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    await this.entries.archive(id, await this.books(), user.sub);
  }

  // ── Reconciliations ──────────────────────────────────────────────

  @Get(":id/reconciliations")
  @RequireGrant("treasury", GrantLevel.READ)
  @ApiOperation({ summary: "List reconciliations attached to this bank entry" })
  async listReconciliations(@Param("id", ParseUUIDPipe) id: string) {
    return this.reconciliations.listForBankEntry(id, await this.books());
  }

  @Post("reconciliations")
  @RequireGrant("treasury", GrantLevel.WRITE)
  @Audit({ entityType: "reconciliation" })
  async createReconciliation(@Body() dto: CreateReconciliationDto) {
    return this.reconciliations.create(dto, await this.books());
  }

  @Delete("reconciliations/:reconciliationId")
  @RequireGrant("treasury", GrantLevel.WRITE)
  @HttpCode(204)
  @Audit({
    entityType: "reconciliation",
    action: "DELETE",
    idFrom: "param",
    paramName: "reconciliationId",
  })
  async deleteReconciliation(@Param("reconciliationId", ParseUUIDPipe) id: string) {
    await this.reconciliations.delete(id, await this.books());
  }
}
