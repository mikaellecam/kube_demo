import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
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
import { ApiBearerAuth, ApiConsumes, ApiOperation, ApiTags } from "@nestjs/swagger";
import type { Response } from "express";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { type AuthenticatedUser } from "@common/auth/types";
import { Audit } from "@common/audit/audit.decorator";
import { FilesService } from "@common/files/files.service";
import { ExpenseReportsService } from "../services/expense-reports.service";
import {
  CreateExpenseReportDto,
  CreateExpenseReportOnBehalfDto,
  ExpenseReportQueryDto,
  RejectExpenseReportDto,
  UpdateExpenseReportDto,
  UpdateNdfSettingsDto,
} from "../dto/expense-report.dto";
import { RequireGrant } from "@common/auth/decorators/grant.decorator";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { AuthGroup, GrantLevel } from "@common/auth/types";
import { setStoredFileHeaders } from "@common/files/file-response";
import { ThrottleUpload } from "@common/throttler/throttling";

/**
 * NDF surface. The class deliberately carries NO `@AllowGroups`: submitting a note
 * de frais and reading your own is open to every authenticated dashboard account,
 * A&C service accounts included (`expense-reports.service.ts` scopes the list and
 * `assertCanSee` admits the charged org).
 *
 * The two validation routes, the edit route and the submission kill-switch are
 * the exception, and are pinned to BDE staff at the route level. Their `treasury:write` grant alone
 * stops being sufficient once a group bypasses the GrantGuard: AC_ACCOUNT does (see
 * `grant.guard.ts`), and `assertCanSee` admits the charged org's own service
 * account, so without the pin a club could pay and reject the NDFs charged to
 * itself, including its own, and could re-open submission after the treasurer
 * closed it. Validation is the treasurer's, never the claimant's.
 *
 * Two decision routes and not three: paying is the decision, and approving is a
 * step inside it (`markReimbursed`). There is no approve-only route to gate.
 *
 * The edit route is pinned for the same reason and then some: it rewrites the
 * amount and the beneficiary's IBAN, so unpinned it would let a club edit the
 * NDFs charged to itself, including its own, into whatever it wanted paid.
 *
 * Since the NDF fork these two routes also refuse an NDF an ASSOCIATION pays
 * itself, in `assertMayDecide`. Not an overstep so much as a wrong number: the
 * BDE treasurer approving one would post an expense into the BDE's ledger for
 * money the BDE never pays. The association decides those, through
 * `my-org-expense-reports.controller.ts`.
 */
@ApiTags("expense-reports")
@ApiBearerAuth()
@Controller("expense-reports")
export class ExpenseReportsController {
  constructor(
    private readonly ndf: ExpenseReportsService,
    private readonly files: FilesService,
  ) {}

  @Get()
  @ApiOperation({
    summary:
      "List NDFs. Defaults to the requester's own; treasury-WRITE holders (and BDI) may pass scope=all to see every member's NDFs.",
  })
  list(@Query() query: ExpenseReportQueryDto, @CurrentUser() user: AuthenticatedUser) {
    return this.ndf.list(query, user);
  }

  // Declared before `:id` — NestJS matches in declaration order, so `:id` first
  // would swallow the literal "settings" and ParseUUIDPipe would 400 it.
  @Get("settings")
  @ApiOperation({
    summary: "Whether NDF submission is open, and the notice shown in place of the form",
  })
  // No grant: every account that may submit an NDF has to be able to learn that
  // it currently may not. Reading a flag and a public notice exposes nothing.
  settings() {
    return this.ndf.getSettings();
  }

  // Declared before `:id` for the same reason as "settings" above.
  @Get("spending-entities")
  @ApiOperation({
    summary:
      "The spending entities the caller may charge an NDF to: their A&C spaces' lines, plus the BDE's when they are staff.",
  })
  // No grant and no group, deliberately, matching @Post() below: this only
  // tells you which of YOUR OWN lines you may be reimbursed against, and the
  // answer is computed from the caller's ac_access rather than read from the
  // request.
  chargeableSpendingEntities(@CurrentUser() user: AuthenticatedUser) {
    return this.ndf.chargeableEntities(user);
  }

  @Put("settings")
  @AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF)
  @RequireGrant("treasury", GrantLevel.WRITE)
  @Audit({ entityType: "ndf_settings", singleton: true })
  @ApiOperation({ summary: "Open or close NDF submission, and set the notice shown while closed" })
  updateSettings(@Body() dto: UpdateNdfSettingsDto, @CurrentUser() user: AuthenticatedUser) {
    return this.ndf.updateSettings(dto, user.sub);
  }

  @Get(":id")
  findOne(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.ndf.findForViewer(id, user);
  }

  @Post()
  @ThrottleUpload()
  @UseInterceptors(
    FilesInterceptor("attachments", 5, {
      limits: DOCUMENT_UPLOAD_LIMITS,
    }),
  )
  @ApiConsumes("multipart/form-data")
  @Audit({ entityType: "expense_report" })
  create(
    @Body() dto: CreateExpenseReportDto,
    @UploadedFiles() files: Express.Multer.File[] = [],
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.ndf.create(dto, files, user);
  }

  // Pinned like the decision routes: AC_ACCOUNT bypasses the grant, and filing
  // under somebody else's name is the treasurer's, never a club's.
  @Post("on-behalf")
  @AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF)
  @RequireGrant("treasury", GrantLevel.WRITE)
  @ThrottleUpload()
  @UseInterceptors(
    FilesInterceptor("attachments", 5, {
      limits: DOCUMENT_UPLOAD_LIMITS,
    }),
  )
  @ApiConsumes("multipart/form-data")
  @Audit({ entityType: "expense_report" })
  @ApiOperation({
    summary:
      "File an NDF for another person (who must have an account). Ignores the submission kill-switch; BDE-paid lines only.",
  })
  createOnBehalf(
    @Body() dto: CreateExpenseReportOnBehalfDto,
    @UploadedFiles() files: Express.Multer.File[] = [],
  ) {
    return this.ndf.createOnBehalf(dto, files);
  }

  @Patch(":id")
  @AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF)
  @RequireGrant("treasury", GrantLevel.WRITE)
  @Audit({ entityType: "expense_report", action: "UPDATE", idFrom: "param" })
  @ApiOperation({
    summary:
      "Correct a SUBMITTED NDF before paying it. Omitted fields keep their value; omit `iban` to keep the stored one.",
  })
  update(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: UpdateExpenseReportDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.ndf.update(id, dto, user);
  }

  @Post(":id/reject")
  @AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF)
  @RequireGrant("treasury", GrantLevel.WRITE)
  @Audit({ entityType: "expense_report", action: "UPDATE", idFrom: "param" })
  reject(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: RejectExpenseReportDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.ndf.reject(id, dto, user);
  }

  @Post(":id/reimbursed")
  @AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF)
  @RequireGrant("treasury", GrantLevel.WRITE)
  @Audit({ entityType: "expense_report", action: "UPDATE", idFrom: "param" })
  @ApiOperation({
    summary:
      "Pay an NDF: approves it if still submitted, then completes the auto-transaction. The bank rapprochement stays manual.",
  })
  markReimbursed(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.ndf.markReimbursed(id, user);
  }

  // Pinned like the decision routes: AC_ACCOUNT bypasses the grant, and
  // `assertCanSee` would otherwise let a club hide NDFs from the BDE's queue.
  @Post(":id/archive")
  @AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF)
  @RequireGrant("treasury", GrantLevel.WRITE)
  @Audit({ entityType: "expense_report", action: "UPDATE", idFrom: "param" })
  @ApiOperation({
    summary: "Archive a settled NDF (refused or reimbursed): hides it from the treasury queue only",
  })
  archive(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.ndf.setArchived(id, true, user);
  }

  @Post(":id/unarchive")
  @AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF)
  @RequireGrant("treasury", GrantLevel.WRITE)
  @Audit({ entityType: "expense_report", action: "UPDATE", idFrom: "param" })
  @ApiOperation({ summary: "Put an archived NDF back in the treasury queue" })
  unarchive(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.ndf.setArchived(id, false, user);
  }

  @Get(":id/attachments/:attachmentId")
  // Justificatifs are bank/receipt scans of the claimant's own documents, so
  // reads are logged. Keeps the trail consistent with `/iban` and `/odr`, which
  // otherwise made those the only PII channels with a receipt.
  @Audit({ entityType: "expense_report", action: "READ", idFrom: "param" })
  @ApiOperation({ summary: "Download a justificatif (visible to anyone who can see the NDF)" })
  async downloadAttachment(
    @Param("id", ParseUUIDPipe) id: string,
    @Param("attachmentId", ParseUUIDPipe) attachmentId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Res() res: Response,
  ) {
    // One route, the NDF's own visibility model: the claimant, the charged A&C,
    // and treasury-WRITE reviewers all reach it — nobody else.
    const file = await this.ndf.attachmentForDownload(id, attachmentId, user);
    const stream = await this.ndf.openAttachment(file);
    setStoredFileHeaders(res, file.mimeType, file.filename);
    stream.pipe(res);
  }

  @Get(":id/iban")
  @Audit({ entityType: "expense_report", action: "READ", idFrom: "param" })
  @ApiOperation({ summary: "Reveal the full IBAN of an NDF (masked in detail responses)" })
  revealIban(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.ndf.revealIban(id, user);
  }

  @Get(":id/odr")
  @Header("Content-Type", "application/pdf")
  // The PDF renders the beneficiary's full IBAN and postal address, so this is a
  // second unmasked-bank-details channel and is audited like `/iban` is —
  // otherwise the reveal endpoint's READ trail could be sidestepped by
  // downloading the ODR instead. `findOdr` applies the same
  // assertCanSeeBankDetails gate. The interceptor redacts iban/address values
  // from `changes`, so only who/what/when is recorded.
  @Audit({ entityType: "expense_report", action: "READ", idFrom: "param" })
  @ApiOperation({ summary: "Download the ODR PDF for an approved NDF" })
  async downloadOdr(
    @Param("id", ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
    @Res() res: Response,
  ) {
    const order = await this.ndf.findOdr(id, user);
    if (!order.pdfPath) throw new BadRequestException("ODR not generated");
    const stream = await this.files.openStream(order.pdfPath);
    res.setHeader("Content-Disposition", `inline; filename="${order.number}.pdf"`);
    res.setHeader("X-Content-Type-Options", "nosniff");
    stream.pipe(res);
  }
}
