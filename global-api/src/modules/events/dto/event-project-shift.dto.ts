import {
  ArrayMaxSize,
  IsArray,
  IsDateString,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from "class-validator";
import { ApiProperty, ApiPropertyOptional, PartialType } from "@nestjs/swagger";

export class CreateProjectShiftDto {
  @ApiProperty({ maxLength: 60, description: "Bar, Entrée, HVSS, Vestiaire, Secours, or any role" })
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  role!: string;

  @ApiProperty({ description: "ISO 8601" })
  @IsDateString()
  startsAt!: string;

  @ApiProperty({ description: "ISO 8601, after startsAt" })
  @IsDateString()
  endsAt!: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 1 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  needed?: number;

  @ApiPropertyOptional({ maxLength: 200, nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(200)
  location?: string | null;

  @ApiPropertyOptional({ maxLength: 2000, nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(2000)
  notes?: string | null;

  @ApiPropertyOptional({ type: [String], description: "Student ids; replaces the list on update" })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsUUID("4", { each: true })
  assigneeIds?: string[];
}

export class UpdateProjectShiftDto extends PartialType(CreateProjectShiftDto) {}
