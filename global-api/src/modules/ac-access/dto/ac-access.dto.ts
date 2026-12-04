import { ApiProperty } from "@nestjs/swagger";
import { IsIn, IsOptional, IsUUID } from "class-validator";
import { GrantLevel, type AcLevels } from "@common/auth/types";

const LEVELS = [GrantLevel.READ, GrantLevel.WRITE, null];

/** What a person may do per module of the org's space. Missing or null is none. */
export class AcLevelsDto {
  @ApiProperty({ enum: GrantLevel, nullable: true, required: false })
  @IsOptional()
  @IsIn(LEVELS)
  application?: GrantLevel | null;

  @ApiProperty({ enum: GrantLevel, nullable: true, required: false })
  @IsOptional()
  @IsIn(LEVELS)
  events?: GrantLevel | null;

  @ApiProperty({ enum: GrantLevel, nullable: true, required: false })
  @IsOptional()
  @IsIn(LEVELS)
  treasury?: GrantLevel | null;

  @ApiProperty({ enum: GrantLevel, nullable: true, required: false })
  @IsOptional()
  @IsIn(LEVELS)
  organisation?: GrantLevel | null;

  @ApiProperty({ enum: GrantLevel, nullable: true, required: false })
  @IsOptional()
  @IsIn(LEVELS)
  inventory?: GrantLevel | null;
}

export class GrantAcAccessDto extends AcLevelsDto {
  @ApiProperty({ description: "The person (students.id) to give dashboard access to" })
  @IsUUID()
  studentId!: string;
}

/** The DTO as the service takes it: every module named, none left undefined. */
export function toLevels(dto: AcLevelsDto): AcLevels {
  return {
    application: dto.application ?? null,
    events: dto.events ?? null,
    treasury: dto.treasury ?? null,
    organisation: dto.organisation ?? null,
    inventory: dto.inventory ?? null,
  };
}
