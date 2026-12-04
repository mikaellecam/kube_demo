/**
 * Association charter lifecycle events.
 *
 * Emitted by the Documents module, consumed by notifications (an in-app row for
 * the org or the BDE queue) and by the reminder sweep. Kept as events rather
 * than direct calls because the emitter does not care what happens next, which
 * is this codebase's rule for a cross-domain side effect.
 */
export const CHARTER_SUBMITTED = "charter.submitted";
export const CHARTER_VALIDATED = "charter.validated";
export const CHARTER_REJECTED = "charter.rejected";
export const CHARTER_RESIGN_REQUIRED = "charter.resign-required";
/** A deadline reminder went out. Carries `reminderKind`. */
export const CHARTER_REMINDER = "charter.reminder";

export interface CharterEventPayload {
  charterId: string | null;
  orgId: string;
  /** Resolved at emit time, so the notification body does not need a join. */
  orgName: string | null;
  actorUserId: string;
  /** Populated on rejection. */
  rejectionReason?: string | null;
  /** Populated on validation, so the org is told how long it now has. */
  validUntil?: string | null;
  /** Populated when a template republish forces every association to re-sign. */
  resignBy?: string | null;
  /** Populated on a reminder: which rung of the ladder. */
  reminderKind?: "T_MINUS_30" | "T_MINUS_7" | "EXPIRED" | "BLOCKED" | "MANUAL";
  /** The deadline the reminder was about. */
  deadlineOn?: string | null;
}
