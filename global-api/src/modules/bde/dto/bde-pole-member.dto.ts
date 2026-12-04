import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsOptional, IsString, IsUUID, Matches } from "class-validator";

const MANDATE_RE = /^\d{4}-\d{4}$/;

export class CreateBdePoleMemberDto {
  @ApiProperty({ description: "Existing student ID" })
  @IsUUID()
  studentId!: string;

  @ApiProperty()
  @IsUUID()
  roleId!: string;

  @ApiProperty({ example: "2026-2027" })
  @IsString()
  @Matches(MANDATE_RE, { message: "L'année de mandat doit être au format AAAA-AAAA." })
  mandateYear!: string;
}

export class UpdateBdePoleMemberDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  roleId?: string;
}

export class BdePoleMemberQueryDto {
  @ApiPropertyOptional({ example: "2026-2027" })
  @IsOptional()
  @IsString()
  mandateYear?: string;
}
