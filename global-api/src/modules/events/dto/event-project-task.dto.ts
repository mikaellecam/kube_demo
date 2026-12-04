import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from "class-validator";
import { Type } from "class-transformer";
import { ApiProperty, ApiPropertyOptional, PartialType } from "@nestjs/swagger";
import {
  eventTaskPriorityEnum,
  eventTaskStatusEnum,
  type EventTaskPriority,
  type EventTaskStatus,
} from "../entities/event-project-task.schema";

const STATUSES = eventTaskStatusEnum.enumValues;
const PRIORITIES = eventTaskPriorityEnum.enumValues;

export class EventTaskChecklistItemDto {
  @ApiProperty({ description: "Client-generated, stable across edits" })
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  id!: string;

  @ApiProperty({ maxLength: 300 })
  @IsString()
  @MinLength(1)
  @MaxLength(300)
  text!: string;

  @ApiProperty()
  @IsBoolean()
  done!: boolean;
}

export class CreateEventTaskDto {
  @ApiProperty({ maxLength: 200 })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  title!: string;

  @ApiPropertyOptional({ maxLength: 20000, nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(20000)
  description?: string | null;

  @ApiPropertyOptional({ enum: STATUSES, default: "TODO" })
  @IsOptional()
  @IsIn(STATUSES)
  status?: EventTaskStatus;

  @ApiPropertyOptional({ enum: PRIORITIES, default: "NONE" })
  @IsOptional()
  @IsIn(PRIORITIES)
  priority?: EventTaskPriority;

  @ApiPropertyOptional({
    description: "Days from the project's start day: -30 is J-30. Null clears the due date.",
    nullable: true,
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsInt()
  @Min(-3650)
  @Max(3650)
  dueOffsetDays?: number | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isMilestone?: boolean;

  @ApiPropertyOptional({ type: [String], maxItems: 10 })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  @MaxLength(40, { each: true })
  labels?: string[];

  @ApiPropertyOptional({ type: [EventTaskChecklistItemDto], maxItems: 50 })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => EventTaskChecklistItemDto)
  checklist?: EventTaskChecklistItemDto[];

  @ApiPropertyOptional({ type: [String], description: "Student ids; replaces the list on update" })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsUUID("4", { each: true })
  assigneeIds?: string[];

  @ApiPropertyOptional({
    description: "Order in the column; omitted on create, appended at the end",
  })
  @IsOptional()
  @IsNumber({ allowNaN: false, allowInfinity: false })
  position?: number;

  @ApiPropertyOptional({
    description: "The vendor deal this task is a deadline of (GENERAL-177); null unlinks it",
    nullable: true,
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsUUID()
  vendorDealId?: string | null;
}

export class UpdateEventTaskDto extends PartialType(CreateEventTaskDto) {
  @ApiPropertyOptional({
    description: "A project document backing the task (GENERAL-168); null unlinks it",
    nullable: true,
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsUUID()
  documentId?: string | null;
}
