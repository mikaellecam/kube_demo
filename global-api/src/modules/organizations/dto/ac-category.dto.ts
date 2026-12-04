import {
  ArrayMaxSize,
  IsArray,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  Min,
  MinLength,
} from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

export enum CategoryListStatus {
  ACTIVE = "ACTIVE",
  ARCHIVED = "ARCHIVED",
  ALL = "ALL",
}

export class CategoryListQueryDto {
  @ApiPropertyOptional({ enum: CategoryListStatus, default: CategoryListStatus.ACTIVE })
  @IsOptional()
  @IsEnum(CategoryListStatus)
  status?: CategoryListStatus;
}

export class CreateAcCategoryDto {
  @ApiProperty()
  @IsString()
  @MinLength(2)
  @MaxLength(80)
  name!: string;

  @ApiPropertyOptional({
    description: "Stable filter key (kebab-case). Auto-derived from the name when omitted.",
  })
  @IsOptional()
  @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, { message: "Le slug doit être en kebab-case" })
  slug?: string;

  @ApiPropertyOptional({ description: "Display order in pickers and the directory filter." })
  @IsOptional()
  @IsInt()
  @Min(0)
  sortOrder?: number;
}

/** Slug is intentionally absent — it is immutable once created. */
export class UpdateAcCategoryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(80)
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(0)
  sortOrder?: number;
}

export class SetOrgCategoriesDto {
  @ApiProperty({
    type: [String],
    description: "Up to 3 ac_category ids. Full replace of the org's themes.",
  })
  @IsArray()
  @ArrayMaxSize(3) // keep in sync with MAX_ORG_CATEGORIES
  @IsUUID("4", { each: true })
  categoryIds!: string[];
}
