import { ApiPropertyOptional } from "@nestjs/swagger";
import { IsIn, IsOptional } from "class-validator";

export const DELETION_STATUSES = ["PENDING", "DONE", "ALL"] as const;
export type DeletionStatus = (typeof DELETION_STATUSES)[number];

/** `?status=` filter on the admin list (PENDING = not yet deleted in Authentik). */
export class AccountDeletionsQueryDto {
  @ApiPropertyOptional({ enum: DELETION_STATUSES, default: "PENDING" })
  @IsOptional()
  @IsIn(DELETION_STATUSES)
  status?: DeletionStatus;
}

/** One deletion record, as returned to the admin page. */
export interface AccountDeletionDto {
  id: string;
  /** The deleted better-auth user id (dangling). */
  userId: string;
  /** The anonymised student row that was kept, if any. */
  studentId: string | null;
  /**
   * The Authentik OIDC subject. NOT searchable in Authentik — the providers use
   * `sub_mode: hashed_user_id`, so this is a per-provider hash. Kept for the
   * record; use `email` to find the account.
   */
  authentikSubject: string | null;
  /** The address the account signed in with — how an admin locates it in Authentik. */
  email: string | null;
  requestedAt: string;
  /** Set once an admin has deleted the identity in Authentik. */
  authentikDeletedAt: string | null;
}
