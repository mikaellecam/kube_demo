import {
  IsBoolean,
  IsEnum,
  IsIBAN,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  MinLength,
} from "class-validator";
import { Transform, Type } from "class-transformer";
import { ApiProperty, ApiPropertyOptional, OmitType, PartialType } from "@nestjs/swagger";
import { BooleanQuery } from "@common/dto/boolean-query";
import { PaginationQueryDto } from "@common/dto/pagination.dto";

export enum ExpenseReportStatus {
  SUBMITTED = "SUBMITTED",
  APPROVED = "APPROVED",
  REJECTED = "REJECTED",
}

/**
 * Used as a multipart form body — attachments are sent separately via
 * @UseInterceptors(FilesInterceptor) on the controller.
 */
export class CreateExpenseReportDto {
  @ApiProperty()
  @IsString()
  @MinLength(2)
  @MaxLength(160)
  title!: string;

  @ApiProperty({ example: 42.5 })
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  amount!: number;

  @ApiProperty()
  @IsString()
  claimantFirstName!: string;

  @ApiProperty()
  @IsString()
  claimantLastName!: string;

  @ApiProperty()
  @IsString()
  address!: string;

  @ApiProperty()
  @IsString()
  postalCode!: string;

  @ApiProperty()
  @IsString()
  city!: string;

  @ApiProperty()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === "string" ? value.replace(/\s+/g, "").toUpperCase() : value,
  )
  @IsIBAN()
  iban!: string;

  @ApiProperty({
    description:
      "The spending entity the cost is imputed to. The charged org is derived from its parentOrgId server-side, and must be one the submitter may charge (their A&C spaces, plus the UMBRELLA org when they are BDE staff). Required: every account that can submit owns at least one line, so there is always something to pick.",
  })
  @IsUUID()
  spendingEntityId!: string;

  @ApiPropertyOptional({
    description:
      "false pour ne PAS mémoriser ces coordonnées de remboursement dans le profil. Absent = true, parce que le champ est arrivé après les clients qui soumettaient déjà.",
  })
  @IsOptional()
  @BooleanQuery()
  @IsBoolean()
  saveProfile?: boolean;
}

/**
 * The treasurer filing an NDF for someone else (GENERAL-119). No `saveProfile`:
 * these are the beneficiary's coordinates, never the treasurer's to remember.
 */
export class CreateExpenseReportOnBehalfDto extends OmitType(CreateExpenseReportDto, [
  "saveProfile",
] as const) {
  @ApiProperty({
    description:
      "The person reimbursed. Must have a live login: the NDF is filed under it, so it shows in their own 'Mes NDF'.",
  })
  @IsUUID()
  beneficiaryStudentId!: string;
}

/**
 * The treasurer correcting a note de frais before paying it: a wrong amount, a
 * typo in the IBAN, the wrong club charged.
 *
 * Every field optional, and an omitted one is left alone rather than cleared.
 * That matters most for `iban`: the detail response only ever carries its
 * masked form, so a client echoing back what it was shown would otherwise store
 * the mask over the real value. Blank means unchanged.
 */
export class UpdateExpenseReportDto extends PartialType(CreateExpenseReportDto) {}

export class RejectExpenseReportDto {
  @ApiProperty()
  @IsString()
  @MinLength(2)
  @MaxLength(500)
  reason!: string;
}

export class ExpenseReportQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: ExpenseReportStatus })
  @IsOptional()
  @IsEnum(ExpenseReportStatus)
  status?: ExpenseReportStatus;

  @ApiPropertyOptional({
    enum: ["mine", "all"],
    description:
      "When 'mine' (default), only the requester's NDFs are returned. Treasury-WRITE holders (and BDI via bypass) may pass 'all' to see every member's NDFs.",
  })
  @IsOptional()
  @IsIn(["mine", "all"])
  scope?: "mine" | "all";

  @ApiPropertyOptional({
    description:
      "Filter on the reimbursed flag. Combine with status=APPROVED & reimbursed=false for the 'à rembourser' queue.",
  })
  @IsOptional()
  @BooleanQuery()
  @IsBoolean()
  reimbursed?: boolean;

  @ApiPropertyOptional({
    description:
      "true for archived NDFs only, false to leave them out. Absent returns both, so 'Mes NDF' and the A&C pages keep the full history.",
  })
  @IsOptional()
  @BooleanQuery()
  @IsBoolean()
  archived?: boolean;
}

/**
 * The NDF submission kill-switch (stored on the `app_settings` singleton).
 *
 * `blocked` is the toggle on its own: the message and link are kept even while
 * submission is open, so re-closing it does not mean retyping the notice.
 */
export class UpdateNdfSettingsDto {
  @ApiProperty({ description: "true ferme la soumission de nouvelles NDF" })
  @IsBoolean()
  blocked!: boolean;

  @ApiPropertyOptional({
    description: "Texte affiché à la place du formulaire. Vide pour revenir au texte par défaut.",
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  message?: string | null;

  @ApiPropertyOptional({
    description: "Formulaire externe à utiliser pendant la fermeture. Vide pour aucun lien.",
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  url?: string | null;
}
