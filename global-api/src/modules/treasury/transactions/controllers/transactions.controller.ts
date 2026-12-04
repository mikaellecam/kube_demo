import {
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
  Res,
  UploadedFiles,
  UseInterceptors,
} from "@nestjs/common";
import { FilesInterceptor } from "@nestjs/platform-express";
import { DOCUMENT_UPLOAD_LIMITS } from "@common/files/upload-limits";
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOperation, ApiTags } from "@nestjs/swagger";
import type { Response } from "express";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { RequireGrant } from "@common/auth/decorators/grant.decorator";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { AuthGroup, GrantLevel, type AuthenticatedUser } from "@common/auth/types";
import { Audit } from "@common/audit/audit.decorator";
import { FilesService } from "@common/files/files.service";
import { setStoredFileHeaders } from "@common/files/file-response";
import { TransactionsService } from "../services/transactions.service";
import { CotisationBatchesService } from "../services/cotisation-batches.service";
import { PermanenceImportService } from "../services/permanence-import.service";
import { OrganizationsService } from "@modules/organizations/services/organizations.service";
import { bdeScope } from "@modules/treasury/scope";
import { AppSettingsService } from "@modules/settings/services/app-settings.service";
import { TransactionsExportService } from "../services/transactions-export.service";
import { ThrottleExpensive, ThrottleUpload } from "@common/throttler/throttling";
import {
  CreateTransactionDto,
  ToggleVerifiedDto,
  TransactionQueryDto,
  UpdateCotisationSettingsDto,
  UpdateTransactionDto,
} from "../dto/transaction.dto";
import { ImportPermanenceSessionDto } from "../dto/permanence-import.dto";

/**
 * V1 — Compta détaillée.
 *
 * Reads require a `treasury` read grant (BDI bypasses). Writes require write.
 */
@ApiTags("treasury / transactions")
@ApiBearerAuth()
@Controller("treasury/transactions")
@AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF)
export class TransactionsController {
  constructor(
    private readonly transactions: TransactionsService,
    private readonly exporter: TransactionsExportService,
    private readonly files: FilesService,
    private readonly batches: CotisationBatchesService,
    private readonly settings: AppSettingsService,
    private readonly permanenceImport: PermanenceImportService,
    private readonly organizations: OrganizationsService,
  ) {}

  /**
   * The BDE's own compta détaillée. An A&C never reaches this controller;
   * its own ledger lives under `my-org` and resolves its books from the session.
   */
  private async books() {
    return bdeScope(await this.organizations.umbrellaOrgId());
  }

  // Fixed-segment routes are declared before any `:id` route. NestJS matches
  // in declaration order, so a `:id` declared first would catch literal
  // "summary" / "export.csv" / "export.xlsx" and ParseUUIDPipe would 400
  // them before this handler is reached.

  @Get()
  @RequireGrant("treasury", GrantLevel.READ)
  @ApiOperation({ summary: "List transactions with filters + running balance" })
  async list(@Query() query: TransactionQueryDto) {
    return this.transactions.list(query, await this.books());
  }

  @Get("cotisation-settings")
  @RequireGrant("treasury", GrantLevel.READ)
  @ApiOperation({ summary: "Cotisation prices" })
  cotisationSettings() {
    return this.settings.getCotisationSettings();
  }

  @Put("cotisation-settings")
  @RequireGrant("treasury", GrantLevel.WRITE)
  @Audit({ entityType: "cotisation_settings", singleton: true })
  @ApiOperation({ summary: "Update cotisation prices" })
  updateCotisationSettings(
    @Body() dto: UpdateCotisationSettingsDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.settings.updateCotisationSettings(dto, user.sub);
  }

  @Get("summary")
  @RequireGrant("treasury", GrantLevel.READ)
  @ApiOperation({ summary: "Aggregate totals matching the same filter" })
  async summary(@Query() query: TransactionQueryDto) {
    return this.transactions.summary(query, await this.books());
  }

  @Get("summary/monthly")
  @RequireGrant("treasury", GrantLevel.READ)
  @ApiOperation({
    summary: "Monthly income/expense series (oldest→newest) for the dashboard chart",
  })
  async monthlySummary(@Query() query: TransactionQueryDto) {
    return this.transactions.monthlySeries(query, await this.books());
  }

  @Get("export.csv")
  @ThrottleExpensive()
  @RequireGrant("treasury", GrantLevel.READ)
  @ApiOperation({ summary: "Export filtered transactions as CSV" })
  exportCsv(@Query() query: TransactionQueryDto, @Res() res: Response) {
    return this.exportAs("csv", query, res);
  }

  @Get("export.xlsx")
  @ThrottleExpensive()
  @RequireGrant("treasury", GrantLevel.READ)
  @ApiOperation({ summary: "Export filtered transactions as XLSX" })
  exportXlsx(@Query() query: TransactionQueryDto, @Res() res: Response) {
    return this.exportAs("xlsx", query, res);
  }

  /**
   * The permanence bridge. The stand records payments with no grant at all
   * (see permanences.controller.ts), and these three routes are the entire way
   * that money reaches compta détaillée, so each one is the treasurer's. The
   * review they do here is also what licenses the stand's amount override.
   */
  @Get("permanence-sessions")
  @RequireGrant("treasury", GrantLevel.READ)
  @ApiOperation({ summary: "Closed permanences waiting to be passed into compta détaillée" })
  permanenceQueue() {
    return this.permanenceImport.queue();
  }

  @Post("permanence-sessions/:id/import")
  @RequireGrant("treasury", GrantLevel.WRITE)
  @ApiOperation({ summary: "Write one ledger line per payment method in a permanence" })
  @Audit({ entityType: "permanence_session", action: "UPDATE", idFrom: "param" })
  importPermanence(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: ImportPermanenceSessionDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.permanenceImport.importSession(id, dto, user);
  }

  @Delete("permanence-sessions/:id/import")
  @RequireGrant("treasury", GrantLevel.WRITE)
  @ApiOperation({ summary: "Undo a permanence import so its payments can be corrected" })
  @Audit({ entityType: "permanence_session", action: "UPDATE", idFrom: "param" })
  unwindPermanence(
    @Param("id", ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.permanenceImport.unwindImport(id, actor);
  }

  @Post()
  @RequireGrant("treasury", GrantLevel.WRITE)
  @Audit({ entityType: "transaction" })
  async create(@Body() dto: CreateTransactionDto, @CurrentUser() user: AuthenticatedUser) {
    return this.transactions.create(dto, user, await this.books());
  }

  // Parameterized routes — declared last so the fixed segments above win.

  @Get(":id")
  @RequireGrant("treasury", GrantLevel.READ)
  async findOne(@Param("id", ParseUUIDPipe) id: string) {
    return this.transactions.findById(id, await this.books());
  }

  /**
   * Who paid into this cotisation batch.
   *
   * Mounted here rather than on the cotisants controller so it is gated on the
   * same `treasury` READ grant as the ledger line it explains: this is the
   * treasurer asking what makes up an amount in the compta détaillée, not a
   * stand operator reading the register. (The cotisants controller is itself
   * open to BDI + BDE_STAFF now, so the split is about which grant answers for
   * the row, not about who can see cotisants at all.)
   */
  @Get(":id/cotisations")
  @RequireGrant("treasury", GrantLevel.READ)
  @ApiOperation({ summary: "Cotisations rolled into this batch's ledger line" })
  cotisations(@Param("id", ParseUUIDPipe) id: string) {
    return this.batches.listForTransaction(id);
  }

  @Patch(":id")
  @RequireGrant("treasury", GrantLevel.WRITE)
  @Audit({ entityType: "transaction", idFrom: "param" })
  async update(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: UpdateTransactionDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.transactions.update(id, dto, user, await this.books());
  }

  @Patch(":id/verified")
  @RequireGrant("treasury", GrantLevel.WRITE)
  @Audit({ entityType: "transaction", idFrom: "param" })
  async toggleVerified(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: ToggleVerifiedDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.transactions.toggleVerified(id, dto.verified, await this.books(), user.sub);
  }

  @Delete(":id")
  @RequireGrant("treasury", GrantLevel.WRITE)
  @HttpCode(204)
  @Audit({ entityType: "transaction", action: "DELETE", idFrom: "param" })
  async archive(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    await this.transactions.archive(id, await this.books(), user.sub);
  }

  @Post(":id/attachments")
  @ThrottleUpload()
  @RequireGrant("treasury", GrantLevel.WRITE)
  @ApiOperation({ summary: "Upload receipt attachments (max 5, 5MB each) to a transaction" })
  @ApiConsumes("multipart/form-data")
  @ApiBody({
    schema: {
      type: "object",
      properties: {
        attachments: { type: "array", items: { type: "string", format: "binary" } },
      },
      required: ["attachments"],
    },
  })
  @UseInterceptors(FilesInterceptor("attachments", 5, { limits: DOCUMENT_UPLOAD_LIMITS }))
  @Audit({ entityType: "transaction", action: "UPDATE", idFrom: "param" })
  async uploadAttachments(
    @Param("id", ParseUUIDPipe) id: string,
    @UploadedFiles() files: Express.Multer.File[] = [],
  ) {
    return this.transactions.addAttachments(id, files, await this.books());
  }

  @Get(":id/attachments")
  @RequireGrant("treasury", GrantLevel.READ)
  @ApiOperation({ summary: "List a transaction's receipt attachments" })
  async listAttachments(@Param("id", ParseUUIDPipe) id: string) {
    return this.transactions.listAttachments(id, await this.books());
  }

  @Get(":id/attachments/:attachmentId")
  @RequireGrant("treasury", GrantLevel.READ)
  @ApiOperation({ summary: "Download a single transaction attachment" })
  async downloadAttachment(
    @Param("id", ParseUUIDPipe) id: string,
    @Param("attachmentId", ParseUUIDPipe) attachmentId: string,
    @Res() res: Response,
  ) {
    const attachment = await this.transactions.findAttachment(id, attachmentId, await this.books());
    const stream = await this.files.openStream(attachment.filePath);
    setStoredFileHeaders(res, attachment.mimeType, attachment.filename);
    stream.pipe(res);
  }

  private async exportAs(
    format: "csv" | "xlsx",
    query: TransactionQueryDto,
    res: Response,
  ): Promise<void> {
    // Fetch up to 100k matching rows for export. Pagination is disabled
    // server-side for the export endpoint.
    const unboundedQuery: TransactionQueryDto = { ...query, page: 1, limit: 100_000 };
    const { data } = await this.transactions.list(unboundedQuery, await this.books());

    const { buffer, mimeType, filename } = await this.exporter.exportRows(data, format);
    res.setHeader("Content-Type", mimeType);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.end(buffer);
  }
}
