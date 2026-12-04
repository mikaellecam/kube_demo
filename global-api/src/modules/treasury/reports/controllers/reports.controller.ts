import { BadRequestException, Body, Controller, Get, Post, Query, Res } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import type { Response } from "express";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { RequireGrant } from "@common/auth/decorators/grant.decorator";
import { AuthGroup, GrantLevel } from "@common/auth/types";
import { PdfService } from "@common/pdf/pdf.service";
import { XlsxService } from "@common/xlsx/xlsx.service";
import { FilesService } from "@common/files/files.service";
import { BdeInfoService } from "@modules/organizations/services/bde-info.service";
import { BilanService } from "../services/bilan.service";
import { MandateReportService, poleOrParent } from "../services/mandate-report.service";
import { AccountStatementService } from "../services/account-statement.service";
import { OrganizationsService } from "@modules/organizations/services/organizations.service";
import { bdeScope } from "@modules/treasury/scope";
import { AccountStatementExportService } from "../services/account-statement-export.service";
import { LedgerControlService } from "../services/ledger-control.service";
import { ThrottleExpensive } from "@common/throttler/throttling";
import { Audit } from "@common/audit/audit.decorator";
import { BilanMailService } from "../services/bilan-mail.service";
import {
  AccountStatementQueryDto,
  BilanQueryDto,
  LedgerControlQueryDto,
  SendBilanMailDto,
  MandateReportQueryDto,
  ReportExportFormat,
} from "../dto/reports.dto";

@ApiTags("treasury / reports")
@ApiBearerAuth()
@Controller("treasury/reports")
@AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF)
export class ReportsController {
  constructor(
    private readonly bilan: BilanService,
    private readonly mandate: MandateReportService,
    private readonly statement: AccountStatementService,
    private readonly statementExport: AccountStatementExportService,
    private readonly control: LedgerControlService,
    private readonly pdf: PdfService,
    private readonly xlsx: XlsxService,
    private readonly files: FilesService,
    private readonly bdeInfo: BdeInfoService,
    private readonly organizations: OrganizationsService,
    private readonly bilanMail: BilanMailService,
  ) {}

  /**
   * These three reports are the BDE's own accounts. An A&C reads its side
   * through `my-org`, which resolves its books from the session instead.
   */
  private async books() {
    return bdeScope(await this.organizations.umbrellaOrgId());
  }

  @Get("control")
  @RequireGrant("treasury", GrantLevel.READ)
  @ApiOperation({ summary: "Compta détaillée against the bank account and the caisse" })
  async getControl(@Query() query: LedgerControlQueryDto) {
    return this.control.compute(query.date ?? today(), await this.books());
  }

  @Get("bilan")
  @ThrottleExpensive()
  @RequireGrant("treasury", GrantLevel.READ)
  @ApiOperation({ summary: "Aggregated bilan grouped by spending entity" })
  async getBilan(@Query() query: BilanQueryDto) {
    const books = await this.books();
    // The bank either side is composed here rather than in BilanService because
    // the mandate report reuses that and has no use for it.
    const [bilan, bank] = await Promise.all([
      this.bilan.compute(query, books),
      this.control.bankAround(query, books),
    ]);
    return { ...bilan, ...bank };
  }

  /**
   * GENERAL-237: mail each selected A&C its relevé for one month. The
   * treasurer's alone (WRITE, not READ): it speaks for the BDE to every club.
   * The audit row records the response, so who sent which month to whom.
   */
  @Post("bilan/mail")
  @RequireGrant("treasury", GrantLevel.WRITE)
  @ThrottleExpensive()
  @Audit({ entityType: "bilan_mail", singleton: true })
  @ApiOperation({ summary: "Mail one month's relevé PDF to each selected club or association" })
  async sendBilanMail(@Body() dto: SendBilanMailDto) {
    return this.bilanMail.send(dto, await this.books());
  }

  @Get("mandate")
  @ThrottleExpensive()
  @RequireGrant("treasury", GrantLevel.READ)
  @ApiOperation({ summary: "Mandate report: recettes and dépenses per entity" })
  async getMandate(@Query() query: MandateReportQueryDto, @Res() res: Response) {
    const report = await this.mandate.compute(await this.books(), query.mandateYear);
    const fmt = query.format ?? ReportExportFormat.JSON;

    if (fmt === ReportExportFormat.JSON) {
      res.json(report);
      return;
    }

    if (fmt === ReportExportFormat.XLSX) {
      const rows = report.rows.map((r) => ({
        Pôle: poleOrParent(r) ?? "",
        Entité: r.entityName,
        Recettes: Number(r.income),
        Dépenses: Number(r.expense),
        Différence: Number(r.difference),
      }));
      const out = await this.xlsx.buildSingleSheet(
        rows,
        `Mandat ${report.mandateYear}`,
        `mandate-${report.mandateYear}.xlsx`,
      );
      res.setHeader("Content-Type", out.mimeType);
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Content-Disposition", `attachment; filename="${out.filename}"`);
      res.end(out.buffer);
      return;
    }

    // PDF
    const pdfPath = await this.pdf.generateMandateReport({
      mandateYear: report.mandateYear,
      rows: report.rows.map((r) => ({
        parentOrgName: poleOrParent(r) ?? "",
        entityName: r.entityName,
        income: Number(r.income),
        expense: Number(r.expense),
        difference: Number(r.difference),
      })),
      totals: {
        income: Number(report.totals.income),
        expense: Number(report.totals.expense),
        difference: Number(report.totals.difference),
      },
      generatedAt: new Date(),
    });
    const mandateStream = await this.files.openStream(pdfPath);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Disposition", `inline; filename="mandate-${report.mandateYear}.pdf"`);
    mandateStream.pipe(res);
  }

  /**
   * Sprint 6 — per-org, per-pôle or per-entity account statement. Treasury-grant gated
   * like the other reports (treasury READ). V2: the spaces domain will also let
   * A&C officers download their own org's statement from their dashboard.
   */
  @Get("account-statement")
  @ThrottleExpensive()
  @RequireGrant("treasury", GrantLevel.READ)
  @ApiOperation({ summary: "Per-org, per-BDE-pôle or per-spending-entity account statement" })
  async getAccountStatement(@Query() query: AccountStatementQueryDto, @Res() res: Response) {
    if (!query.orgId && !query.bdePoleId && !query.spendingEntityId) {
      throw new BadRequestException("Préciser orgId, bdePoleId ou spendingEntityId");
    }

    // Dates are optional. UX rules:
    //   - neither date provided → run over the full ledger.
    //   - only `from` provided → close the range at today so the user gets
    //     "from X till today" without having to fill the end date manually.
    //   - only `to` provided → leave `from` open (= from the beginning).
    //   - both provided → as-is.
    const today = new Date().toISOString().slice(0, 10);
    const effectiveTo = query.to || (query.from ? today : undefined);

    const statement = await this.statement.compute(
      {
        orgId: query.orgId,
        bdePoleId: query.bdePoleId,
        spendingEntityId: query.spendingEntityId,
        from: query.from,
        to: effectiveTo,
      },
      await this.books(),
    );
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

/** Today in Europe/Paris, as a bare date. Treasury dates are calendar days. */
function today(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris" }).format(new Date());
}
