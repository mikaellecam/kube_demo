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
  Query,
  Res,
} from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import type { Response } from "express";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { AuthGroup, type AuthenticatedUser } from "@common/auth/types";
import { AccountStatementExportService } from "@modules/treasury/reports/services/account-statement-export.service";
import { BilanQueryDto, ReportExportFormat } from "@modules/treasury/reports/dto/reports.dto";
import { BilanService } from "@modules/treasury/reports/services/bilan.service";
import { LedgerControlService } from "@modules/treasury/reports/services/ledger-control.service";
import { ownBooks } from "@modules/treasury/scope";
import { MyOrgTreasuryService } from "../services/my-org-treasury.service";
import {
  CreateMyOrgSpendingEntityDto,
  MyOrgStatementQueryDto,
  UpdateMyOrgSpendingEntityDto,
} from "../dto/my-org-treasury.dto";
import { ThrottleExpensive } from "@common/throttler/throttling";
import { Audit } from "@common/audit/audit.decorator";
import {
  CreateOrgBudgetLineDto,
  OrgBudgetQueryDto,
  UpdateOrgBudgetLineDto,
} from "@modules/treasury/budgets/dto/org-budget-line.dto";
import { SpendingEntityQueryDto } from "@modules/organizations/dto/spending-entity.dto";
import { AcModule } from "@common/auth/decorators/ac-module.decorator";

/**
 * An A&C reading its own money — the club-facing half of the treasury.
 *
 * Two deliberate departures from the rest of the treasury module:
 *  - `@AllowGroups(AC_ACCOUNT)` only. BDE staff and BDI already have the full
 *    reports; this is not a second door to them. A BDI impersonating an A&C is
 *    resolved AS the A&C, so they land here and see precisely what the club sees.
 *  - **No `@RequireGrant("treasury")`.** The grant governs the BDE's books.
 *    Reading your own org's numbers is not the same permission, and requiring
 *    the global grant would mean handing clubs sight of everyone's finances.
 *    Safety comes instead from the org id being taken from the session and never
 *    from the request — see `MyOrgTreasuryService`.
 */
@ApiTags("treasury / my-org")
@ApiBearerAuth()
@Controller("my-org/treasury")
@AllowGroups(AuthGroup.AC_ACCOUNT)
@AcModule("treasury")
export class MyOrgTreasuryController {
  constructor(
    private readonly service: MyOrgTreasuryService,
    private readonly statementExport: AccountStatementExportService,
    private readonly bilanService: BilanService,
    private readonly control: LedgerControlService,
  ) {}

  @Get("summary")
  @ApiOperation({ summary: "This org's subvention, balance and per-entity breakdown" })
  summary(@CurrentUser() user: AuthenticatedUser) {
    return this.service.summary(user);
  }

  // ── Budget prévisionnel ───────────────────────────────────
  // On this controller and not the ledger one: BOTH org types plan. A club
  // measures its plan against the BDE's ledger and an association against its
  // own, which is a difference of window, not of permission, so the gate is
  // `resolveTreasuryOrg` rather than `resolveOwnBooks`.

  @Get("budget")
  @ApiOperation({ summary: "Budget prévisionnel vs réalisé for a year" })
  budget(@Query() query: OrgBudgetQueryDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.budget(user, query.mandateYear);
  }

  @Post("budget")
  @Audit({ entityType: "org_budget_line" })
  @ApiOperation({ summary: "Add a planned income or expense line" })
  createBudgetLine(@Body() dto: CreateOrgBudgetLineDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.createBudgetLine(user, dto);
  }

  @Patch("budget/:id")
  @Audit({ entityType: "org_budget_line", action: "UPDATE", idFrom: "param" })
  updateBudgetLine(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: UpdateOrgBudgetLineDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.updateBudgetLine(user, id, dto);
  }

  @Delete("budget/:id")
  @HttpCode(204)
  @Audit({ entityType: "org_budget_line", action: "DELETE", idFrom: "param" })
  async archiveBudgetLine(
    @Param("id", ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    await this.service.archiveBudgetLine(user, id);
  }

  // ── Lignes analytiques ────────────────────────────────────
  // BOTH org types: a club writes nothing to the ledger but still points a
  // treasury request at a line, and should not have to ask the BDE to mint one.
  // These are ordinary, BDE-visible entities. The other source is the BDE
  // itself, creating one when a subvention is allocated to a project.

  @Get("spending-entities")
  @ApiOperation({ summary: "This org's analytic lines" })
  listLines(@Query() query: SpendingEntityQueryDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.listLines(user, query);
  }

  @Post("spending-entities")
  @Audit({ entityType: "spending_entity" })
  @ApiOperation({ summary: "Add a line to classify this org's spending" })
  createLine(@Body() dto: CreateMyOrgSpendingEntityDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.createLine(user, dto);
  }

  @Patch("spending-entities/:id")
  @Audit({ entityType: "spending_entity", action: "UPDATE", idFrom: "param" })
  updateLine(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: UpdateMyOrgSpendingEntityDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.updateLine(user, id, dto);
  }

  @Delete("spending-entities/:id")
  @HttpCode(204)
  @Audit({ entityType: "spending_entity", action: "DELETE", idFrom: "param" })
  async archiveLine(
    @Param("id", ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    await this.service.archiveLine(user, id);
  }

  /**
   * The BDE's Bilan, over this org's lines. BOTH org types: a club's lines are
   * read on the BDE's books, an association's on its own. Only an association
   * gets the solde bancaire either side, since a club has no bank account.
   */
  @Get("bilan")
  @ThrottleExpensive()
  @ApiOperation({ summary: "This org's bilan grouped by spending entity" })
  async bilan(@Query() query: BilanQueryDto, @CurrentUser() user: AuthenticatedUser) {
    const org = await this.service.resolveTreasuryOrg(user);
    const books = await this.service.booksFor(org);
    const [bilan, bank] = await Promise.all([
      this.bilanService.compute(query, books, org.id),
      ownBooks(org.type)
        ? this.control.bankAround(query, books)
        : { openingBank: null, closingBank: null },
    ]);
    return { ...bilan, ...bank };
  }

  @Get("statement")
  @ThrottleExpensive()
  @ApiOperation({ summary: "This org's account statement, or one line's: JSON, XLSX or PDF" })
  async statement(
    @Query() query: MyOrgStatementQueryDto,
    @CurrentUser() user: AuthenticatedUser,
    @Res() res: Response,
  ) {
    const statement = await this.service.statementFor(user, {
      from: query.from,
      to: query.to,
      spendingEntityId: query.spendingEntityId,
    });
    const fmt = query.format ?? ReportExportFormat.JSON;

    if (fmt === ReportExportFormat.JSON) {
      res.json(statement);
      return;
    }

    const exported =
      fmt === ReportExportFormat.XLSX
        ? await this.statementExport.toXlsx(statement)
        : await this.statementExport.toPdf(statement);
    res.setHeader("Content-Type", exported.mimeType);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader(
      "Content-Disposition",
      `${exported.disposition}; filename="${exported.filename}"`,
    );
    exported.stream.pipe(res);
  }
}
