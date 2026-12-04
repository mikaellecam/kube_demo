import { IsIn, IsOptional, IsString, MaxLength, MinLength } from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { PaginationQueryDto } from "@common/dto/pagination.dto";

export const REPORT_CATEGORIES = ["BUG", "QUESTION", "AUTRE"] as const;
export const REPORT_STATUSES = ["OPEN", "IN_PROGRESS", "RESOLVED"] as const;

export type ReportCategory = (typeof REPORT_CATEGORIES)[number];
export type ReportStatus = (typeof REPORT_STATUSES)[number];

/** Submitted by a student from the mobile settings (POST /api/me/problem-reports). */
export class CreateProblemReportDto {
  @ApiProperty({ enum: REPORT_CATEGORIES })
  @IsIn(REPORT_CATEGORIES)
  category!: ReportCategory;

  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  message!: string;

  @ApiPropertyOptional({ description: "Optional debug context (app version, platform)" })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  appContext?: string;
}

/** Dashboard triage. */
export class UpdateProblemReportDto {
  @ApiPropertyOptional({ enum: REPORT_STATUSES })
  @IsOptional()
  @IsIn(REPORT_STATUSES)
  status?: ReportStatus;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  handledNotes?: string;
}

export class ProblemReportQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: REPORT_STATUSES })
  @IsOptional()
  @IsIn(REPORT_STATUSES)
  status?: ReportStatus;
}
