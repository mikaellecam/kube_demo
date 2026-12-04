import {
  ArrayMaxSize,
  ArrayNotEmpty,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from "class-validator";
import { IsUploadedMediaPath } from "@common/files/uploaded-media-path.validator";
import { Type } from "class-transformer";
import { ApiProperty, ApiPropertyOptional, OmitType, PartialType } from "@nestjs/swagger";
import { PaginationQueryDto } from "@common/dto/pagination.dto";
import { EVENT_CHOICE_FIELD_TYPES, type EventFieldType } from "../entities/event.schema";

export const EVENT_REGISTRATION_MODES = ["OPEN", "SHOTGUN"] as const;
export const EVENT_MODERATION_STATUSES = ["DRAFT", "PENDING", "APPROVED", "REJECTED"] as const;
export type EventRegistrationMode = (typeof EVENT_REGISTRATION_MODES)[number];
export type EventModerationStatus = (typeof EVENT_MODERATION_STATUSES)[number];

/** The custom-question field types the builder offers (Google-Forms-style). */
export const EVENT_FIELD_TYPES = [
  "SHORT_TEXT",
  "LONG_TEXT",
  "NUMBER",
  "MULTIPLE_CHOICE",
  "CHECKBOXES",
  "DROPDOWN",
] as const satisfies readonly EventFieldType[];

/** One custom registration question. */
export class EventFormFieldDto {
  @ApiProperty({ description: "Stable field id — answers are keyed by it" })
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  id!: string;

  @ApiProperty({ enum: EVENT_FIELD_TYPES })
  @IsIn(EVENT_FIELD_TYPES)
  type!: EventFieldType;

  @ApiProperty({ maxLength: 200 })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  label!: string;

  @ApiProperty()
  @IsBoolean()
  required!: boolean;

  @ApiPropertyOptional({
    description: "Options — required & non-empty for choice fields, ignored otherwise",
  })
  @ValidateIf((o: EventFormFieldDto) => EVENT_CHOICE_FIELD_TYPES.includes(o.type))
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MinLength(1, { each: true })
  @MaxLength(200, { each: true })
  options?: string[];
}

/** The per-event questionnaire served to students on registration. */
export class EventFormSchemaDto {
  @ApiProperty()
  @IsInt()
  version!: number;

  @ApiProperty({ type: [EventFormFieldDto] })
  @IsArray()
  @ArrayMaxSize(30)
  @ValidateNested({ each: true })
  @Type(() => EventFormFieldDto)
  fields!: EventFormFieldDto[];
}

/** Create an event (starts as a DRAFT owned by the acting org). */
export class CreateEventDto {
  @ApiProperty({ maxLength: 200 })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  title!: string;

  @ApiPropertyOptional({ description: "Body text / description (markdown)" })
  @IsOptional()
  @IsString()
  @MaxLength(10000)
  description?: string;

  @ApiPropertyOptional({ maxLength: 300 })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  location?: string;

  @ApiPropertyOptional({ description: "Cover image URL (uploaded via the files service)" })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  @IsUploadedMediaPath()
  coverImageUrl?: string;

  @ApiProperty({ example: "2026-09-25T13:00:00.000Z" })
  @IsDateString()
  startsAt!: string;

  @ApiPropertyOptional({ example: "2026-09-25T17:00:00.000Z" })
  @IsOptional()
  @IsDateString()
  endsAt?: string;

  @ApiProperty({ enum: EVENT_REGISTRATION_MODES })
  @IsIn(EVENT_REGISTRATION_MODES)
  registrationMode!: EventRegistrationMode;

  @ApiPropertyOptional({
    description: "Spot cap — required for SHOTGUN, ignored for OPEN",
    minimum: 1,
  })
  @ValidateIf((o: CreateEventDto) => o.registrationMode === "SHOTGUN")
  @Type(() => Number)
  @IsInt()
  @Min(1)
  capacity?: number;

  @ApiPropertyOptional({
    description: "Registration opens at — omit for an informational event (no signup)",
  })
  @IsOptional()
  @IsDateString()
  opensAt?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  closesAt?: string;

  @ApiPropertyOptional({
    description: "BDE/BDI only — owning org. AC accounts always use their own org.",
  })
  @IsOptional()
  @IsUUID()
  ownerOrgId?: string;

  @ApiPropertyOptional({ description: "Owning BDE pôle (for pôle-run events under the umbrella)" })
  @IsOptional()
  @IsUUID()
  ownerPoleId?: string;

  @ApiPropertyOptional({
    description:
      "BDE event project this app event is drafted from (GENERAL-161). Set only at creation; " +
      "linking later goes through /event-projects/:id/app-events.",
  })
  @IsOptional()
  @IsUUID()
  projectId?: string;

  @ApiPropertyOptional({ description: "Only students with a current cotisation may register" })
  @IsOptional()
  @IsBoolean()
  cotisantsOnly?: boolean;

  @ApiPropertyOptional({
    description: "Shotgun only: show waitlisted students their place in line (default off)",
  })
  @IsOptional()
  @IsBoolean()
  showWaitlistRank?: boolean;

  @ApiPropertyOptional({ description: "Also cross-post this event to the « Actus » news feed" })
  @IsOptional()
  @IsBoolean()
  alsoPostToFeed?: boolean;

  @ApiPropertyOptional({
    type: EventFormSchemaDto,
    description: "Custom registration questionnaire (Google-Forms-style)",
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => EventFormSchemaDto)
  formSchema?: EventFormSchemaDto;
}

/** Patch an event. The project link is not patchable here: it belongs to `EventProjectsService`. */
export class UpdateEventDto extends PartialType(OmitType(CreateEventDto, ["projectId"] as const)) {}

/** Filters for the organizer "my events" list. */
export class EventQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: EVENT_MODERATION_STATUSES })
  @IsOptional()
  @IsIn(EVENT_MODERATION_STATUSES)
  moderationStatus?: EventModerationStatus;

  @ApiPropertyOptional({ description: "BDE/BDI only — scope to an owning org" })
  @IsOptional()
  @IsUUID()
  ownerOrgId?: string;
}

/** Filters for the BDE moderation queue. */
export class EventModerationQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: EVENT_MODERATION_STATUSES })
  @IsOptional()
  @IsIn(EVENT_MODERATION_STATUSES)
  status?: EventModerationStatus;
}

/** Reason required when the BDE rejects an event. */
export class RejectEventDto {
  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  reason!: string;
}

/** Owner adjustment of a registration, before or after publishing results. */
export class AdjustRegistrationDto {
  @ApiProperty({
    description:
      "true ⇒ exclude (REJECTED); false ⇒ re-include (REGISTERED before publication, back on the waitlist after it)",
  })
  @IsBoolean()
  exclude!: boolean;
}

/** Give a confirmed student's spot to another student (published shotguns only). */
export class SwapRegistrationDto {
  @ApiProperty({
    description: "The CONFIRMED registration that gives up its spot (it is excluded)",
  })
  @IsUUID()
  outRegistrationId!: string;

  @ApiProperty({
    description: "The student who takes the spot: waitlisted, excluded or not registered at all",
  })
  @IsUUID()
  inStudentId!: string;
}

/** Student registration body: answers to the event's custom questions, if any. */
export class RegisterEventDto {
  @ApiPropertyOptional({
    description: "Answers to the event's custom questions, keyed by field id",
  })
  @IsOptional()
  @IsObject()
  answers?: Record<string, string | string[]>;
}
