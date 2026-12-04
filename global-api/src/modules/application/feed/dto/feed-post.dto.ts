import { IsIn, IsOptional, IsString, IsUUID, MaxLength, MinLength } from "class-validator";
import { IsUploadedMediaPath } from "@common/files/uploaded-media-path.validator";
import { ApiProperty, ApiPropertyOptional, PartialType } from "@nestjs/swagger";
import { PaginationQueryDto } from "@common/dto/pagination.dto";

/** Feed post kinds. Authored posts are always ARTICLE (general "Actus" content);
 *  EVENT_ANNOUNCEMENT is created by the system when an event is cross-posted. */
export const FEED_POST_KINDS = ["ARTICLE", "EVENT_ANNOUNCEMENT"] as const;
export const FEED_POST_STATUSES = ["DRAFT", "PENDING", "APPROVED", "REJECTED"] as const;

export type FeedPostKind = (typeof FEED_POST_KINDS)[number];
export type FeedPostStatus = (typeof FEED_POST_STATUSES)[number];

/** Create a feed post. A&C ⇒ starts as a DRAFT owned by the acting org; BDE ⇒
 *  published immediately. `authorOrgId` is a BDE-only knob (ignored for A&C). */
export class CreateFeedPostDto {
  @ApiProperty({ maxLength: 200 })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  title!: string;

  @ApiPropertyOptional({ description: "Markdown body" })
  @IsOptional()
  @IsString()
  @MaxLength(20000)
  body?: string;

  @ApiPropertyOptional({ description: "Cover image URL (uploaded via the files service)" })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  @IsUploadedMediaPath()
  coverImageUrl?: string;

  @ApiPropertyOptional({ description: "BDE/BDI only — attribute the post to an A&C org" })
  @IsOptional()
  @IsUUID()
  authorOrgId?: string;
}

/** Patch a feed post — only while DRAFT or REJECTED (BDI may bypass). */
export class UpdateFeedPostDto extends PartialType(CreateFeedPostDto) {}

/** Filters for the author "my posts" list. */
export class FeedQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: FEED_POST_STATUSES })
  @IsOptional()
  @IsIn(FEED_POST_STATUSES)
  moderationStatus?: FeedPostStatus;

  @ApiPropertyOptional({ description: "BDE/BDI only — scope to an authoring org" })
  @IsOptional()
  @IsUUID()
  authorOrgId?: string;
}

/** Filters for the BDE moderation queue. */
export class FeedModerationQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: FEED_POST_STATUSES })
  @IsOptional()
  @IsIn(FEED_POST_STATUSES)
  status?: FeedPostStatus;
}

/** Reason required when the BDE rejects a post. */
export class RejectFeedPostDto {
  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  reason!: string;
}
