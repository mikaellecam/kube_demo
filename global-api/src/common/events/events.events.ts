/**
 * Events-domain event constants + payload contracts.
 *
 * Used with `@nestjs/event-emitter`. `EventsService` emits; the notifications
 * module declares `@OnEvent(...)` and writes in-app notifications (BDE
 * validators on submit; the owner org on approve/reject; individual students on
 * results publication).
 */

export const EVENT_SUBMITTED = "events.event.submitted" as const;
export const EVENT_APPROVED = "events.event.approved" as const;
export const EVENT_REJECTED = "events.event.rejected" as const;
export const EVENT_RESULTS_PUBLISHED = "events.results.published" as const;
export const EVENT_SPOT_GRANTED = "events.registration.spot-granted" as const;

/** Submit / approve / reject of an event's content (the BDE moderation gate). */
export interface EventModerationEventPayload {
  eventId: string;
  eventTitle: string;
  ownerOrgId: string;
  /** Resolved at emit time for the notification body. */
  ownerOrgName: string | null;
  /** Submitter (on submitted) or reviewer (on approved/rejected). */
  actorUserId: string;
  /** Set only on the rejected event. */
  rejectionReason?: string | null;
  /** Owner opted to cross-post the event to the news feed (consumed on approval). */
  alsoPostToFeed?: boolean;
  /** Event cover, denormalized into the feed cross-post card. */
  coverImageUrl?: string | null;
}

/** Per-student outcome of a published shotgun. */
export type EventRegistrationOutcome = "CONFIRMED" | "WAITLISTED" | "REJECTED";

/** Owner published a shotgun's sealed results — notify each affected student. */
export interface EventResultsPublishedPayload {
  eventId: string;
  eventTitle: string;
  perStudent: { studentId: string; outcome: EventRegistrationOutcome }[];
}

/**
 * After publication, these students now hold a spot: a freed spot went to them
 * from the waitlist, or an organiser swapped them in. Tell each of them.
 */
export interface EventSpotGrantedPayload {
  eventId: string;
  eventTitle: string;
  studentIds: string[];
}
