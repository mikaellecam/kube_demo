import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsOptional, IsString, IsUUID, MaxLength } from "class-validator";
import type { CheckInResult } from "@modules/events/services/event-check-ins.service";
import type { EventEligibility } from "@modules/events/services/registrations.service";

export class ScanRequestDto {
  @ApiProperty({ description: "The scanned member-card token (base64url.base64url)." })
  @IsString()
  // Hard cap before any decoding — the token is ~170 chars; reject oversized
  // input up front so a staffer can't feed a multi-MB string to the parser.
  @MaxLength(512)
  token!: string;

  @ApiPropertyOptional({ description: "Event id — switches to the reduced door view + check-in." })
  @IsOptional()
  @IsUUID()
  eventId?: string;
}

export interface CardFiliere {
  id: string;
  name: string;
  code: string | null;
  programType: string;
}

export interface CardMembership {
  orgId: string;
  name: string;
  slug: string;
  type: string;
  roleInOrg: string | null;
}

/** The scan result. `memberships` is present only on the full (generic) scan; the
 *  reduced event-door view omits it. `event` is present only on an event scan. */
export interface ScanResult {
  student: {
    id: string;
    firstName: string;
    lastName: string;
    promotion: string | null;
    filiere: CardFiliere | null;
    age: number | null;
  };
  cotisation: { isCotisant: boolean; expiresAt: string | null };
  memberships?: CardMembership[];
  event?: EventScanBlock;
}

export interface EventScanBlock extends EventEligibility {
  eventId: string;
  eventTitle: string | null;
  /** Attendance record — set only when the verdict is ALLOWED. */
  checkIn: CheckInResult | null;
}
