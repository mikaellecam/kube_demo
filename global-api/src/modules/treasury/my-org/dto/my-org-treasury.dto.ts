import { ApiPropertyOptional, OmitType, PartialType } from "@nestjs/swagger";
import { IsDateString, IsEnum, IsOptional, IsUUID } from "class-validator";
import { ReportExportFormat } from "@modules/treasury/reports/dto/reports.dto";
import { CreateSpendingEntityDto } from "@modules/organizations/dto/spending-entity.dto";

/**
 * A spending entity created by the org itself.
 *
 * Omitting `parentOrgId` rather than ignoring it is what makes the route work
 * at all: it is required on the BDE DTO, so the global ValidationPipe rejected
 * every A&C "Nouvelle ligne" with "parentOrgId must be a UUID" long before
 * `createLine` could fill it in from the session. `bdePoleId` goes for the same
 * reason — it is only legal under the UMBRELLA org, which no A&C is.
 */
export class CreateMyOrgSpendingEntityDto extends OmitType(CreateSpendingEntityDto, [
  "parentOrgId",
  "bdePoleId",
] as const) {}

export class UpdateMyOrgSpendingEntityDto extends PartialType(CreateMyOrgSpendingEntityDto) {}

/** One subvention line: a budget allocation on one of the org's spending entities. */
export interface MyOrgSubventionLine {
  id: string;
  name: string;
  spendingEntityId: string | null;
  spendingEntityName: string | null;
  allocatedAmount: string;
  comments: string | null;
}

/** Per-spending-entity roll-up over the mandate: what each line got and used. */
export interface MyOrgEntityBreakdown {
  name: string;
  allocated: string;
  income: string;
  expense: string;
  net: string;
}

/**
 * Everything an A&C may see about its own money.
 *
 * The ledger-derived fields are `null` for an ASSOCIATION, and that is a
 * deliberate product rule rather than a permission accident: an association is
 * legally independent and banks its own money (see `organization.schema.ts`), so
 * the BDE's ledger is not a record of what it holds. Showing it a "balance"
 * computed from BDE books would be actively wrong. A CLUB's finances *do* flow
 * through the BDE, so for clubs the BDE ledger IS their account.
 */
export interface MyOrgTreasurySummary {
  org: { id: string; name: string; type: "CLUB" | "ASSOCIATION" };
  mandateYear: string;
  /** Whether this org may see the BDE ledger for itself — true for clubs only. */
  /**
   * Does this org keep its OWN books?
   *
   * Replaces `ledgerVisible`, which became a constant `true` the moment an
   * association got books of its own: every org now has a ledger to read, so
   * the question stopped being "is there one" and became "whose". The UI needs
   * the latter, because a subvention means something different on each side.
   */
  ownBooks: boolean;
  subvention: {
    allocated: string;
    lines: MyOrgSubventionLine[];
    /** Spend charged to the org within the mandate window. Null for associations. */
    spent: string | null;
    /** allocated − spent: what the club can still promise. */
    remaining: string | null;
  };
  /** Lifetime totals over the whole ledger — the club's current money. Null for associations. */
  balance: { income: string; expense: string; net: string; count: number } | null;
  /** Mandate-window roll-up per spending entity (events included). Null for associations. */
  entities: MyOrgEntityBreakdown[] | null;
  /**
   * The org's own spending lines, so a request form can offer them without a
   * second round-trip (and without opening the BDE-wide entity list to A&Cs).
   */
  spendingEntities: { id: string; name: string; kind: string }[];
}

export class MyOrgStatementQueryDto {
  @ApiPropertyOptional({ description: "Start date (YYYY-MM-DD). Omit for the full ledger." })
  @IsOptional()
  @IsDateString()
  from?: string;

  @ApiPropertyOptional({
    description: "End date (YYYY-MM-DD). Defaults to today when `from` is set.",
  })
  @IsOptional()
  @IsDateString()
  to?: string;

  @ApiPropertyOptional({ description: "One of the org's lines. Omit for the whole org." })
  @IsOptional()
  @IsUUID()
  spendingEntityId?: string;

  @ApiPropertyOptional({ enum: ReportExportFormat, default: ReportExportFormat.JSON })
  @IsOptional()
  @IsEnum(ReportExportFormat)
  format?: ReportExportFormat;
}
