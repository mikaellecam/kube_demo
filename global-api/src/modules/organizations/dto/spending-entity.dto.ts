import { IsEnum, IsOptional, IsString, IsUUID, MaxLength, MinLength } from "class-validator";
import { ApiProperty, ApiPropertyOptional, PartialType } from "@nestjs/swagger";
import { PaginationQueryDto } from "@common/dto/pagination.dto";

export enum SpendingEntityKind {
  ORG_LINE = "ORG_LINE",
  EVENT = "EVENT",
  AD_HOC = "AD_HOC",
}

export class CreateSpendingEntityDto {
  @ApiProperty()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name!: string;

  @ApiProperty({ enum: SpendingEntityKind })
  @IsEnum(SpendingEntityKind)
  kind!: SpendingEntityKind;

  @ApiProperty({ description: "Real organization this entity rolls up to" })
  @IsUUID()
  parentOrgId!: string;

  @ApiPropertyOptional({
    description:
      "Optional BDE pôle the entity belongs to. Only valid when parentOrgId is the UMBRELLA org.",
  })
  @IsOptional()
  @IsUUID()
  bdePoleId?: string | null;
}

export class UpdateSpendingEntityDto extends PartialType(CreateSpendingEntityDto) {}

export class SpendingEntityQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: SpendingEntityKind })
  @IsOptional()
  @IsEnum(SpendingEntityKind)
  kind?: SpendingEntityKind;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  parentOrgId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  bdePoleId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  search?: string;
}
