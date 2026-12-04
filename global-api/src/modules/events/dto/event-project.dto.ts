import {
  ArrayMaxSize,
  ArrayNotEmpty,
  IsArray,
  IsDateString,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
  ValidateIf,
} from "class-validator";
import { ApiProperty, ApiPropertyOptional, OmitType, PartialType } from "@nestjs/swagger";
import { eventProjectStatusEnum, type EventProjectStatus } from "../entities/event-project.schema";

const STATUSES = eventProjectStatusEnum.enumValues;

export class CreateEventProjectDto {
  @ApiProperty({ maxLength: 200 })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  title!: string;

  @ApiPropertyOptional({ description: "A live row of /event-project-types; none until chosen" })
  @IsOptional()
  @IsUUID()
  typeId?: string;

  @ApiPropertyOptional({ enum: STATUSES, default: "PREPARATION" })
  @IsOptional()
  @IsIn(STATUSES)
  status?: EventProjectStatus;

  @ApiPropertyOptional({
    description: "Internal start (setup), ISO 8601; null while unknown",
    nullable: true,
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsDateString()
  startsAt?: string | null;

  @ApiPropertyOptional({ description: "Internal end (teardown), ISO 8601", nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsDateString()
  endsAt?: string | null;

  @ApiPropertyOptional({ maxLength: 300, nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(300)
  location?: string | null;

  @ApiPropertyOptional({ maxLength: 20000, nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(20000)
  description?: string | null;

  @ApiPropertyOptional({
    type: [String],
    description:
      "Characteristics ticked at creation; the type's defaults when omitted (GENERAL-168)",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsUUID("4", { each: true })
  characteristicIds?: string[];

  @ApiPropertyOptional({
    type: [String],
    description: "Student ids, the creator when omitted on create; replaces the list on update",
  })
  @IsOptional()
  @IsArray()
  @ArrayNotEmpty({ message: "Il faut au moins un·e responsable." })
  @ArrayMaxSize(20)
  @IsUUID("4", { each: true })
  responsableIds?: string[];
}

/** Characteristics change through their own route, which also updates the checklist. */
export class UpdateEventProjectDto extends PartialType(
  OmitType(CreateEventProjectDto, ["characteristicIds"] as const),
) {}

export class EventProjectQueryDto {
  @ApiPropertyOptional({ enum: STATUSES })
  @IsOptional()
  @IsIn(STATUSES)
  status?: EventProjectStatus;
}

export class EventProjectTypeDto {
  @ApiProperty({ maxLength: 60 })
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  name!: string;

  @ApiPropertyOptional({ type: [String], description: "Ticked on a new project of this type" })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsUUID("4", { each: true })
  defaultCharacteristicIds?: string[];
}

export class UpdateEventProjectTypeDto extends PartialType(EventProjectTypeDto) {}

/** The bilan's debrief (GENERAL-174); `null` or blank clears a field. */
export class SaveDebriefDto {
  @ApiPropertyOptional({ maxLength: 8000, nullable: true, description: "Ce qui a marché" })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(8000)
  worked?: string | null;

  @ApiPropertyOptional({ maxLength: 8000, nullable: true, description: "Ce qu'il faut changer" })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(8000)
  improve?: string | null;
}
