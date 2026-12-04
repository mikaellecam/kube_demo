import { ApiPropertyOptional } from "@nestjs/swagger";
import { IsIn, IsOptional, IsUUID } from "class-validator";
import type { AssemblyKind } from "@modules/documents/dto/ac-assembly.dto";

export const TIMELINE_SOURCES = ["MEETING", "EVENT"] as const;
export type TimelineSource = (typeof TIMELINE_SOURCES)[number];

export class TimelineQueryDto {
  @ApiPropertyOptional({ description: "Target org. Required for BDE staff, ignored for an A&C." })
  @IsOptional()
  @IsUUID()
  orgId?: string;

  @ApiPropertyOptional({ enum: TIMELINE_SOURCES })
  @IsOptional()
  @IsIn(TIMELINE_SOURCES)
  source?: TimelineSource;
}

/**
 * One item on the spine, from either side.
 *
 * The instant is split into `day` + `time` rather than carried as one timestamp
 * because the two sources are genuinely different types. A meeting at 18h30 in
 * the club's room is a wall clock reading with no offset; an event carries a
 * real `timestamptz`. Collapsing the meeting into an instant would require
 * inventing a timezone, and collapsing the event into a naive string is done
 * once, explicitly, in Europe/Paris.
 */
export interface TimelineItemDto {
  source: TimelineSource;
  id: string;
  title: string;
  /** YYYY-MM-DD. */
  day: string;
  /** HH:MM, or null when only the day is known. */
  time: string | null;
  location: string | null;
  /** Meetings only. */
  kind: AssemblyKind | null;
  poleName: string | null;
  documentCount: number | null;
  /** Whether the meeting carries a quorum rule at all; the verdict is on the detail page. */
  hasQuorumRule: boolean;
  /** Events only. */
  moderationStatus: string | null;
  registrationMode: string | null;
}
