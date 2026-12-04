/**
 * Application-domain event constants + payload contracts for the A&C content
 * moderation pipeline.
 *
 * Used with `@nestjs/event-emitter`. `AppSubmissionsService` emits; the
 * notifications module declares `@OnEvent(...)` and writes in-app notifications
 * (BDE validators on submit; the A&C org on approve/reject).
 */

export const APPLICATION_SUBMISSION_SUBMITTED = "application.submission.submitted" as const;
export const APPLICATION_SUBMISSION_APPROVED = "application.submission.approved" as const;
export const APPLICATION_SUBMISSION_REJECTED = "application.submission.rejected" as const;

export interface AppSubmissionEventPayload {
  submissionId: string;
  /** AppSubmissionKind, e.g. "AC_PROFILE". */
  kind: string;
  orgId: string | null;
  /** Resolved at emit time for the notification body. */
  orgName: string | null;
  /** Submitter (on submitted) or reviewer (on approved/rejected). */
  actorUserId: string;
  /** Set only on the rejected event. */
  rejectionReason?: string | null;
}

/**
 * A coloc owner asked to hand their coloc to another student (GENERAL-143).
 * `ColocTransfersService` emits; the push module tells the recipient, who
 * answers in the app. The notice email is sent by the emitter itself.
 */
export const COLOC_TRANSFER_REQUESTED = "application.coloc.transfer-requested" as const;

export interface ColocTransferRequestedPayload {
  transferId: string;
  toStudentId: string;
  colocName: string;
  fromName: string;
}
