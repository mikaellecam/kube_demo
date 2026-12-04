import {
  IsDateString,
  IsEnum,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  MinLength,
} from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { PaginationQueryDto } from "@common/dto/pagination.dto";
import type { StudentSummary } from "@modules/students/dto/student.dto";

export enum CotisantPaymentMethod {
  CARTE = "CARTE",
  VIREMENT = "VIREMENT",
  LYDIA = "LYDIA",
  SUMUP = "SUMUP",
  ESPECES = "ESPECES",
  OTHER = "OTHER",
}

/**
 * What the stand may record today. The enum keeps CARTE / VIREMENT / OTHER for
 * historical rows and the paper import; a new cotisation is taken only in these.
 */
export const STAND_PAYMENT_METHODS = [
  CotisantPaymentMethod.LYDIA,
  CotisantPaymentMethod.SUMUP,
  CotisantPaymentMethod.ESPECES,
];

export enum CotisationType {
  FULL = "FULL",
  DEMI = "DEMI",
}

/**
 * Create a cotisation. Either pass `studentId` (picked from the stand's search)
 * OR identity fields for somebody with no account yet; the latter creates a
 * ghost fiche that waits for a merge with the account they sign up with.
 */
export class CreateCotisantDto {
  /**
   * There is deliberately NO `amount` here. The server stamps the full or demi
   * rate from `app_settings`, so the recorder cannot fat-finger a sum — and since
   * the route is open to every BDE account for the permanence stand, a
   * caller-supplied amount would be an open write into the compta détaillée and
   * the caisse (the cotisation batch SUMs this column straight onto the ledger
   * line). Change the price in app_settings, not per row.
   */

  @ApiPropertyOptional({
    description: "Existing student id (skip resolver). When set, identity fields are ignored.",
  })
  @IsOptional()
  @IsUUID()
  studentId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  firstName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  lastName?: string;

  /**
   * No email here, on purpose. The resolver matches on `school_email`, so an
   * address typed at the stand would be written to that key on the new row, and
   * whoever really owns it would later be bound to this record on sign-in.
   */

  @ApiPropertyOptional({ description: "Kept on the fiche so a BDI can confirm the merge" })
  @IsOptional()
  @IsString()
  @MaxLength(30)
  phone?: string;

  @ApiPropertyOptional({ enum: ["1A", "2A", "3A", "4A", "5A", "6A+"] })
  @IsOptional()
  @IsIn(["1A", "2A", "3A", "4A", "5A", "6A+"], { message: "Promotion invalide." })
  promotion?: string;

  @ApiPropertyOptional({ description: "FK to the filieres table (École > Filières)" })
  @IsOptional()
  @IsUUID()
  filiereId?: string;

  /**
   * There is deliberately NO `mandateYear` here either. It is DERIVED from the
   * payment day, because it is not an independent fact: a cotisation buys the
   * mandate that was running when the money was handed over, and asking twice
   * only creates the chance of an answer that contradicts the date. See
   * `CotisantsService.paymentPeriod`.
   */

  @ApiPropertyOptional({
    example: "2026-09-03",
    description:
      "Day the money was handed over. Treasury WRITE only: it chooses the compta batch, the date on the ledger line and the mandate year. Omitted, the payment is recorded as today.",
  })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: "La date doit être au format AAAA-MM-JJ." })
  paidOn?: string;

  @ApiProperty({
    enum: STAND_PAYMENT_METHODS,
    description: "Required: a cotisant row records a payment that just happened",
  })
  @IsIn(STAND_PAYMENT_METHODS, { message: "Moyen de paiement accepté : Lydia, SumUp ou espèces." })
  paymentMethod!: CotisantPaymentMethod;

  @ApiPropertyOptional({
    description:
      "Archived cotisation this one re-records (the dashboard's Corriger). The new row inherits its payment date instead of today.",
  })
  @IsOptional()
  @IsUUID()
  correctsId?: string;

  @ApiPropertyOptional({ enum: CotisationType })
  @IsOptional()
  @IsEnum(CotisationType)
  cotisationType?: CotisationType;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  notes?: string;
}

/**
 * Annotate a recorded cotisation.
 *
 * `notes` is the ONLY field, and `mandateYear` / `paymentMethod` /
 * `cotisationType` are absent on purpose: none of them can be corrected in
 * place without restating a ledger line that was computed from this row. See
 * the doc block on `CotisantsService.update`. The correction path is archive
 * then re-record, which the dashboard exposes as "Annuler et ressaisir".
 */
export class UpdateCotisantDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;
}

/**
 * Move a cotisation to the day it was really paid. Treasurer only (route-level
 * grant), and the only money-adjacent field that can change in place: the
 * method, type and year still go through archive then re-record.
 */
export class UpdateCotisationDateDto {
  @ApiProperty({ example: "2026-09-03", description: "Calendar day of the payment" })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: "La date doit être au format AAAA-MM-JJ." })
  paidOn!: string;
}

export class CotisantQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ example: "2026-2027" })
  @IsOptional()
  @IsString()
  mandateYear?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  search?: string;

  @ApiPropertyOptional({ description: "Cotisations rolled into one compta line" })
  @IsOptional()
  @IsUUID()
  batchId?: string;

  @ApiPropertyOptional({ example: "2026-09-01" })
  @IsOptional()
  @IsDateString()
  from?: string;

  @ApiPropertyOptional({ example: "2026-09-30" })
  @IsOptional()
  @IsDateString()
  to?: string;

  @ApiPropertyOptional({ enum: CotisantPaymentMethod })
  @IsOptional()
  @IsEnum(CotisantPaymentMethod)
  paymentMethod?: CotisantPaymentMethod;
}

/**
 * Top a demi cotisation up to full (GENERAL-96).
 *
 * No `amount`, for the reason `CreateCotisantDto` has none: the second demi is
 * stamped server-side from app_settings, and this route is open to every stand
 * login. The method is asked again because the top-up is a payment of its own,
 * often not made the way the demi was.
 */
export class UpgradeCotisationDto {
  @ApiProperty({ enum: STAND_PAYMENT_METHODS })
  @IsIn(STAND_PAYMENT_METHODS, { message: "Moyen de paiement accepté : Lydia, SumUp ou espèces." })
  paymentMethod!: CotisantPaymentMethod;

  @ApiPropertyOptional({
    example: "2027-01-12",
    description:
      "Day the second demi was handed over. Treasury WRITE only, as on create. Omitted, it is today.",
  })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: "La date doit être au format AAAA-MM-JJ." })
  paidOn?: string;
}

/**
 * A second payment from somebody who already holds this cotisation
 * (GENERAL-141). The money is kept and the entitlement does not change.
 *
 * No `amount`, for the reason `CreateCotisantDto` has none: it is stamped from
 * app_settings for the type paid, and this route is open to every stand login.
 */
export class RecordDoublonDto {
  @ApiProperty({ enum: STAND_PAYMENT_METHODS })
  @IsIn(STAND_PAYMENT_METHODS, { message: "Moyen de paiement accepté : Lydia, SumUp ou espèces." })
  paymentMethod!: CotisantPaymentMethod;

  @ApiPropertyOptional({
    enum: CotisationType,
    description: "Price paid, full or demi. Omitted, the cotisation's own type.",
  })
  @IsOptional()
  @IsEnum(CotisationType)
  cotisationType?: CotisationType;

  @ApiPropertyOptional({
    example: "2026-09-14",
    description:
      "Day the money was handed over. Treasury WRITE only, as on create. Omitted, it is today.",
  })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: "La date doit être au format AAAA-MM-JJ." })
  paidOn?: string;
}

/**
 * Move this cotisation's payment onto another one as a double payment
 * (GENERAL-141), for the "NON DEFINI n" fiches. Treasurer only (route grant).
 */
export class TransferCotisationDto {
  @ApiProperty({ description: "Live cotisation of the real payer, same mandate" })
  @IsUUID()
  targetCotisantId!: string;
}

/**
 * Flattened response shape. Joins through `students` so the dashboard reads
 * `c.student.firstName` directly.
 */
export interface CotisantWithStudent {
  id: string;
  mandateYear: string;
  paidAt: Date;
  paymentMethod: CotisantPaymentMethod | null;
  cotisationType: CotisationType | null;
  /** Snapshotted price. Null only on rows predating migration 0073. */
  amount: string | null;
  /** The compta détaillée batch this payment rolled up into. */
  batchId: string | null;
  /**
   * Has that batch's ledger line been verified or reconciled? A UI hint so the
   * dashboard can disable an archive the API would refuse. NEVER an
   * authorization input: the lock is lazy, so this read can be a stale `false`.
   */
  batchLocked: boolean;
  paidViaTransactionId: string | null;
  recordedBy: string | null;
  /**
   * Display names of the authors, resolved from `user`. Null for a row written
   * before the audit trail existed, or by a system path with no human behind it.
   */
  recordedByName: string | null;
  updatedAt: Date | null;
  updatedBy: string | null;
  updatedByName: string | null;
  notes: string | null;
  createdAt: Date;
  archivedAt: Date | null;
  /** The demi-to-full top-up, if any. */
  upgrade: CotisationExtraPayment | null;
  /** Double payments (GENERAL-141), oldest first. They change nothing about the card. */
  doublons: CotisationExtraPayment[];
  student: StudentSummary;
}

/**
 * A payment beyond the cotisation's own one, in its own day's compta line.
 * Declared after `CotisantWithStudent` on purpose: the DTO pins in
 * grant-coverage.spec.ts scan the request DTOs above it for an `amount`.
 */
export interface CotisationExtraPayment {
  id: string;
  paidAt: Date;
  paymentMethod: CotisantPaymentMethod;
  amount: string;
  batchId: string | null;
  /** Its own line's lock, which the cotisation's `batchLocked` says nothing about. */
  batchLocked: boolean;
}
