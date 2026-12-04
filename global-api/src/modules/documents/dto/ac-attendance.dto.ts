import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { ArrayMaxSize, IsArray, IsIn, IsOptional, IsUUID, ValidateNested } from "class-validator";
import type { QuorumOutcome } from "../services/quorum";

/**
 * Being represented is NOT a status: it is the separate `representedBy` field.
 * "Absent excusé, pouvoir donné à X" has to be expressible in one line.
 */
export const ATTENDANCE_STATUSES = ["PRESENT", "ABSENT", "EXCUSE"] as const;
export type AttendanceStatus = (typeof ATTENDANCE_STATUSES)[number];

export class AttendanceLineDto {
  @ApiProperty({ description: "A roster row of the meeting's own mandate." })
  @IsUUID()
  membershipId!: string;

  @ApiProperty({ enum: ATTENDANCE_STATUSES })
  @IsIn(ATTENDANCE_STATUSES)
  status!: AttendanceStatus;

  @ApiPropertyOptional({
    description: "The member holding the pouvoir. Refused when status is PRESENT.",
  })
  @IsOptional()
  @IsUUID()
  representedByMembershipId?: string;
}

/**
 * The whole sheet in one call. Sending the full set rather than one line at a
 * time is what lets the service diff it against the roster and delete the lines
 * that were cleared, in a single transaction, so the quorum can never be read
 * against a half-saved sheet.
 */
export class RecordAttendanceDto {
  @ApiProperty({ type: [AttendanceLineDto] })
  @IsArray()
  @ArrayMaxSize(2000)
  @ValidateNested({ each: true })
  @Type(() => AttendanceLineDto)
  lines!: AttendanceLineDto[];
}

export interface AttendanceRowDto {
  membershipId: string;
  studentId: string;
  firstName: string;
  lastName: string;
  /** Null until somebody records this member's présence. */
  status: AttendanceStatus | null;
  /** True when this row is no longer on the live roster but was recorded here. */
  archived: boolean;
  representedByMembershipId: string | null;
  representedByName: string | null;
}

export interface AttendanceSheetDto {
  assemblyId: string;
  mandateYear: string;
  rows: AttendanceRowDto[];
  quorum: QuorumOutcome | null;
  /** How many lines are actually recorded, so the UI can tell "tout absent" from "pas encore rempli". */
  recordedCount: number;
}
