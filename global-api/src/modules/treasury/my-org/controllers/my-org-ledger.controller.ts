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
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { AuthGroup, type AuthenticatedUser } from "@common/auth/types";
import { Audit } from "@common/audit/audit.decorator";
import { FilesInterceptor } from "@nestjs/platform-express";
import type { Response } from "express";
import { FilesService } from "@common/files/files.service";
import { setStoredFileHeaders } from "@common/files/file-response";
import { ThrottleUpload } from "@common/throttler/throttling";
import { TransactionsService } from "@modules/treasury/transactions/services/transactions.service";
import { BankEntriesService } from "@modules/treasury/bank-entries/services/bank-entries.service";
import { BankAccountConfigService } from "@modules/treasury/bank-entries/services/bank-account-config.service";
import { ReconciliationsService } from "@modules/treasury/bank-entries/services/reconciliations.service";
import { CashService } from "@modules/treasury/cash/services/cash.service";
import { CashMovementsService } from "@modules/treasury/cash/services/cash-movements.service";
import { LedgerControlService } from "@modules/treasury/reports/services/ledger-control.service";
import { LedgerControlQueryDto } from "@modules/treasury/reports/dto/reports.dto";
import {
  CreateTransactionDto,
  ToggleVerifiedDto,
  TransactionQueryDto,
  UpdateTransactionDto,
} from "@modules/treasury/transactions/dto/transaction.dto";
import {
  ArchiveBankEntriesDto,
  BankEntryQueryDto,
  CreateBankEntryDto,
  CreateReconciliationDto,
  UpdateBankEntryDto,
  UpsertBankConfigDto,
} from "@modules/treasury/bank-entries/dto/bank-entry.dto";
import { CashMovementQueryDto } from "@modules/treasury/cash/dto/cash.dto";
import { MyOrgTreasuryService } from "../services/my-org-treasury.service";
import { AcModule } from "@common/auth/decorators/ac-module.decorator";

/**
 * An ASSOCIATION keeping its own books.
 *
 * This is the write half of the A&C treasury space, and it is deliberately the
 * same engine the BDE uses: every route below delegates to the service that
 * already owns its table, passing a `TreasuryScope` resolved from the session.
 * Nothing here computes anything, and nothing here owns a table.
 *
 * The route NAMES mirror the BDE controller exactly, and that is a contract,
 * not a stylistic choice: the dashboard serves both sides from one page that
 * builds `${base}/transactions`, `${base}/bank-entries`, `${base}/cash`.
 * Hand-writing this controller from a mental model of the pages, and naming its
 * routes `operations` / `bank` / `mouvements` because that is what they are
 * called in French, is precisely what made every one of them 404.
 *
 * Three rules hold every route up, and none of them is a decorator:
 *
 *  - `resolveOwnBooks` is the single gate. It resolves the org from the session,
 *    checks the caller holds the org's treasury toggle, and refuses a CLUB
 *    outright. A club has no accounts of its own, so its way onto the BDE's
 *    books is the request queue, not this.
 *  - No `@RequireGrant`. The `treasury` grant governs the BDE's books; an
 *    association writing its own is a different permission entirely, and
 *    requiring the grant would hand every association sight of the BDE's.
 *  - No `@AllowWhileCharterBlocked`. These are all writes, so
 *    `CharterWriteBlockGuard` blocks them for an org whose charter has lapsed,
 *    which is the default and is correct: an association out of compliance
 *    should not be posting to its ledger.
 */
@ApiTags("treasury / my-org")
@ApiBearerAuth()
@Controller("my-org/treasury")
@AllowGroups(AuthGroup.AC_ACCOUNT)
@AcModule("treasury")
export class MyOrgLedgerController {
  constructor(
    private readonly myOrg: MyOrgTreasuryService,
    private readonly transactions: TransactionsService,
    private readonly bankEntries: BankEntriesService,
    private readonly bankConfig: BankAccountConfigService,
    private readonly reconciliations: ReconciliationsService,
    private readonly cash: CashService,
    private readonly movements: CashMovementsService,
    private readonly files: FilesService,
    private readonly control: LedgerControlService,
  ) {}

  // ── Contrôle ──────────────────────────────────────────────

  /**
   * Same three-way check the BDE gets, on the association's own books.
   *
   * Mounted here rather than under a `my-org/reports` controller because the
   * dashboard serves it from the shared ledger card, which builds
   * `${base}/reports/control` for both sides.
   */
  @Get("reports/control")
  @ApiOperation({ summary: "Compta détaillée against the bank account and the caisse" })
  async getControl(@Query() query: LedgerControlQueryDto, @CurrentUser() u: AuthenticatedUser) {
    const { books } = await this.myOrg.resolveOwnBooks(u);
    return this.control.compute(query.date ?? parisToday(), books);
  }

  // ── Compta ────────────────────────────────────────────────

  @Get("transactions")
  @ApiOperation({ summary: "The organization's own ledger" })
  async listOperations(@Query() query: TransactionQueryDto, @CurrentUser() u: AuthenticatedUser) {
    const { books } = await this.myOrg.resolveOwnBooks(u);
    return this.transactions.list(query, books);
  }

  @Get("transactions/summary")
  @ApiOperation({ summary: "Totals for the ledger's current filter" })
  async operationsSummary(
    @Query() query: TransactionQueryDto,
    @CurrentUser() u: AuthenticatedUser,
  ) {
    const { books } = await this.myOrg.resolveOwnBooks(u);
    return this.transactions.summary(query, books);
  }

  @Get("transactions/summary/monthly")
  @ApiOperation({ summary: "Monthly income/expense series" })
  async operationsMonthly(
    @Query() query: TransactionQueryDto,
    @CurrentUser() u: AuthenticatedUser,
  ) {
    const { books } = await this.myOrg.resolveOwnBooks(u);
    return this.transactions.monthlySeries(query, books);
  }

  @Post("transactions")
  @Audit({ entityType: "transaction" })
  @ApiOperation({ summary: "Record an operation in the organization's own ledger" })
  async createOperation(@Body() dto: CreateTransactionDto, @CurrentUser() u: AuthenticatedUser) {
    const { org, books } = await this.myOrg.resolveOwnBooks(u);
    // Default the line rather than allowing none: the statement selects by the
    // org's spending entities, so an unattributed operation would disappear
    // from the very page that recorded it.
    const spendingEntityId = dto.spendingEntityId ?? (await this.myOrg.defaultLineFor(org.id));
    return this.transactions.create({ ...dto, spendingEntityId }, u, books);
  }

  @Get("transactions/:id")
  async findOperation(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() u: AuthenticatedUser) {
    const { books } = await this.myOrg.resolveOwnBooks(u);
    return this.transactions.findById(id, books);
  }

  @Patch("transactions/:id/verified")
  @Audit({ entityType: "transaction", action: "UPDATE", idFrom: "param" })
  @ApiOperation({ summary: "Tick a line off against the statement" })
  async verifyOperation(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: ToggleVerifiedDto,
    @CurrentUser() u: AuthenticatedUser,
  ) {
    const { books } = await this.myOrg.resolveOwnBooks(u);
    return this.transactions.toggleVerified(id, dto.verified, books, u.sub);
  }

  @Get("transactions/:id/attachments")
  async listOperationAttachments(
    @Param("id", ParseUUIDPipe) id: string,
    @CurrentUser() u: AuthenticatedUser,
  ) {
    const { books } = await this.myOrg.resolveOwnBooks(u);
    return this.transactions.listAttachments(id, books);
  }

  @Get("transactions/:id/attachments/:attachmentId")
  @ApiOperation({ summary: "Download one justificatif" })
  async downloadOperationAttachment(
    @Param("id", ParseUUIDPipe) id: string,
    @Param("attachmentId", ParseUUIDPipe) attachmentId: string,
    @CurrentUser() u: AuthenticatedUser,
    @Res() res: Response,
  ) {
    const { books } = await this.myOrg.resolveOwnBooks(u);
    // `findAttachment` gates on the parent transaction's books first, so an
    // attachment id guessed from another org's ledger 404s rather than streaming.
    const attachment = await this.transactions.findAttachment(id, attachmentId, books);
    const stream = await this.files.openStream(attachment.filePath);
    setStoredFileHeaders(res, attachment.mimeType, attachment.filename);
    stream.pipe(res);
  }

  @Post("transactions/:id/attachments")
  @ThrottleUpload()
  @UseInterceptors(FilesInterceptor("files", 5))
  @Audit({ entityType: "transaction", action: "UPDATE", idFrom: "param" })
  @ApiOperation({ summary: "Attach justificatifs to an operation" })
  async addOperationAttachments(
    @Param("id", ParseUUIDPipe) id: string,
    @UploadedFiles() files: Express.Multer.File[],
    @CurrentUser() u: AuthenticatedUser,
  ) {
    const { books } = await this.myOrg.resolveOwnBooks(u);
    return this.transactions.addAttachments(id, files ?? [], books);
  }

  @Patch("transactions/:id")
  @Audit({ entityType: "transaction", action: "UPDATE", idFrom: "param" })
  async updateOperation(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: UpdateTransactionDto,
    @CurrentUser() u: AuthenticatedUser,
  ) {
    const { books } = await this.myOrg.resolveOwnBooks(u);
    return this.transactions.update(id, dto, u, books);
  }

  @Delete("transactions/:id")
  @HttpCode(204)
  @Audit({ entityType: "transaction", action: "DELETE", idFrom: "param" })
  async archiveOperation(
    @Param("id", ParseUUIDPipe) id: string,
    @CurrentUser() u: AuthenticatedUser,
  ) {
    const { books } = await this.myOrg.resolveOwnBooks(u);
    await this.transactions.archive(id, books, u.sub);
  }

  // ── Compte bancaire ───────────────────────────────────────
  // Fixed segments before `:id`, or ParseUUIDPipe rejects "config" as a bad
  // UUID and the route is never reached (see global-api/CLAUDE.md).

  @Post("bank-entries/archive")
  @ApiOperation({ summary: "Archive several bank entries in one request" })
  async archiveBankEntries(
    @Body() dto: ArchiveBankEntriesDto,
    @CurrentUser() u: AuthenticatedUser,
  ) {
    const { books } = await this.myOrg.resolveOwnBooks(u);
    return this.bankEntries.archiveMany(dto.ids, books, u.sub);
  }

  @Get("bank-entries/summary")
  @ApiOperation({ summary: "Current balance for this org's books" })
  async bankSummary(@CurrentUser() u: AuthenticatedUser) {
    const { books } = await this.myOrg.resolveOwnBooks(u);
    return this.bankEntries.summary(books);
  }

  @Get("bank-entries/config")
  @ApiOperation({ summary: "Opening balance and account label for this org's books" })
  async getBankConfig(@CurrentUser() u: AuthenticatedUser) {
    const { books } = await this.myOrg.resolveOwnBooks(u);
    return this.bankConfig.get(books);
  }

  @Put("bank-entries/config")
  @Audit({ entityType: "bank_account_config" })
  async upsertBankConfig(@Body() dto: UpsertBankConfigDto, @CurrentUser() u: AuthenticatedUser) {
    const { books } = await this.myOrg.resolveOwnBooks(u);
    return this.bankConfig.upsert(dto, books);
  }

  @Post("bank-entries/reconciliations")
  @Audit({ entityType: "reconciliation" })
  async reconcile(@Body() dto: CreateReconciliationDto, @CurrentUser() u: AuthenticatedUser) {
    const { books } = await this.myOrg.resolveOwnBooks(u);
    return this.reconciliations.create(dto, books);
  }

  @Delete("bank-entries/reconciliations/:reconciliationId")
  @HttpCode(204)
  @Audit({
    entityType: "reconciliation",
    action: "DELETE",
    idFrom: "param",
    paramName: "reconciliationId",
  })
  async unreconcile(
    @Param("reconciliationId", ParseUUIDPipe) id: string,
    @CurrentUser() u: AuthenticatedUser,
  ) {
    const { books } = await this.myOrg.resolveOwnBooks(u);
    await this.reconciliations.delete(id, books);
  }

  @Get("bank-entries/:id/reconciliations")
  @ApiOperation({ summary: "What this bank line is matched against" })
  async listReconciliations(
    @Param("id", ParseUUIDPipe) id: string,
    @CurrentUser() u: AuthenticatedUser,
  ) {
    const { books } = await this.myOrg.resolveOwnBooks(u);
    return this.reconciliations.listForBankEntry(id, books);
  }

  @Get("bank-entries")
  @ApiOperation({ summary: "This org's bank statement lines, with running balance" })
  async listBank(@Query() query: BankEntryQueryDto, @CurrentUser() u: AuthenticatedUser) {
    const { books } = await this.myOrg.resolveOwnBooks(u);
    return this.bankEntries.list(query, books);
  }

  @Post("bank-entries")
  @Audit({ entityType: "bank_entry" })
  async createBank(@Body() dto: CreateBankEntryDto, @CurrentUser() u: AuthenticatedUser) {
    const { books } = await this.myOrg.resolveOwnBooks(u);
    return this.bankEntries.create(dto, books, u.sub);
  }

  @Get("bank-entries/:id")
  async findBankEntry(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() u: AuthenticatedUser) {
    const { books } = await this.myOrg.resolveOwnBooks(u);
    return this.bankEntries.findById(id, books);
  }

  @Patch("bank-entries/:id")
  @Audit({ entityType: "bank_entry", action: "UPDATE", idFrom: "param" })
  async updateBank(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: UpdateBankEntryDto,
    @CurrentUser() u: AuthenticatedUser,
  ) {
    const { books } = await this.myOrg.resolveOwnBooks(u);
    return this.bankEntries.update(id, dto, books, u.sub);
  }

  @Delete("bank-entries/:id")
  @HttpCode(204)
  @Audit({ entityType: "bank_entry", action: "DELETE", idFrom: "param" })
  async archiveBank(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() u: AuthenticatedUser) {
    const { books } = await this.myOrg.resolveOwnBooks(u);
    await this.bankEntries.archive(id, books, u.sub);
  }

  // ── Caisse ────────────────────────────────────────────────

  @Get("cash")
  @ApiOperation({ summary: "This org's caisse balance and last movement date" })
  async cashSummary(@CurrentUser() u: AuthenticatedUser) {
    const { books } = await this.myOrg.resolveOwnBooks(u);
    return this.cash.summary(books);
  }

  @Get("cash/movements")
  async listMovements(@Query() query: CashMovementQueryDto, @CurrentUser() u: AuthenticatedUser) {
    const { books } = await this.myOrg.resolveOwnBooks(u);
    return this.movements.list(query, books);
  }

  // The caisse is read only on both sides. See the doc block on
  // `CashController`: every movement is written by the ledger line behind it,
  // so a hand-typed one is the only way to put the two books out of step.
}

/** Today in Europe/Paris, as a bare date. Treasury dates are calendar days. */
function parisToday(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris" }).format(new Date());
}
