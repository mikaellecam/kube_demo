import {
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  MinLength,
  ValidateIf,
} from "class-validator";
import { ApiProperty, ApiPropertyOptional, OmitType, PartialType } from "@nestjs/swagger";

/**
 * The BDE vault, and nothing else. Anchored on the trailing slash so neither
 * `vault.sys.insahdf.fr.evil.com` nor `vault.sys.insahdf.fr@evil.com` passes,
 * and the dashboard can render it as a link without a `javascript:` risk.
 */
export const VAULT_URL_RE = /^https:\/\/vault\.sys\.insahdf\.fr\/\S*$/;

export class CreateNoteColumnDto {
  @ApiProperty({ example: "Banque" })
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  title!: string;
}

export class UpdateNoteColumnDto extends PartialType(CreateNoteColumnDto) {
  @ApiPropertyOptional({ description: "Order on the board" })
  @IsOptional()
  @IsNumber({ allowNaN: false, allowInfinity: false })
  position?: number;
}

export class CreateNoteDto {
  @ApiProperty()
  @IsUUID()
  columnId!: string;

  @ApiProperty({ example: "Informations juridiques" })
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  title!: string;

  @ApiPropertyOptional({ description: "Free text; line breaks are kept" })
  @IsOptional()
  @IsString()
  @MaxLength(10000)
  body?: string;

  @ApiPropertyOptional({
    description: "Link to the item in the BDE vault; null or empty removes it",
    nullable: true,
    example: "https://vault.sys.insahdf.fr/#/vault?itemId=…",
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null && v !== "")
  @IsString()
  @MaxLength(500)
  @Matches(VAULT_URL_RE, {
    message: "Le lien doit pointer vers le coffre du BDE (https://vault.sys.insahdf.fr/...).",
  })
  vaultUrl?: string | null;
}

export class UpdateNoteDto extends PartialType(OmitType(CreateNoteDto, ["columnId"])) {
  @ApiPropertyOptional({ description: "Move to this column; lands at the end without a position" })
  @IsOptional()
  @IsUUID()
  columnId?: string;

  @ApiPropertyOptional({ description: "Order in the column" })
  @IsOptional()
  @IsNumber({ allowNaN: false, allowInfinity: false })
  position?: number;
}
