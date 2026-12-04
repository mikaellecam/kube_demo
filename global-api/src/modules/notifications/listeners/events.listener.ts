import { Injectable } from "@nestjs/common";
import { OnEvent } from "@nestjs/event-emitter";
import {
  EVENT_APPROVED,
  EVENT_REJECTED,
  EVENT_RESULTS_PUBLISHED,
  EVENT_SUBMITTED,
  EVENT_SPOT_GRANTED,
  type EventModerationEventPayload,
  type EventResultsPublishedPayload,
  type EventSpotGrantedPayload,
} from "@common/events/events.events";
import { NotificationsService } from "../services/notifications.service";
import { SubscriptionsService } from "@modules/subscriptions/services/subscriptions.service";

/** Per-outcome notification copy for a published shotgun. */
const RESULT_NOTIFICATION = {
  CONFIRMED: {
    type: "EVENT_RESULT_CONFIRMED" as const,
    title: "Tu as ta place ! 🎉",
    body: (title: string) => `Bonne nouvelle : ta place pour « ${title} » est confirmée.`,
  },
  WAITLISTED: {
    type: "EVENT_RESULT_WAITLISTED" as const,
    title: "Liste d'attente",
    body: (title: string) => `Tu es sur la liste d'attente pour « ${title} ».`,
  },
  REJECTED: {
    type: "EVENT_RESULT_REJECTED" as const,
    title: "Inscription non retenue",
    body: (title: string) => `Ton inscription à « ${title} » n'a pas été retenue.`,
  },
};

/** Copy for a spot granted after publication (a freed spot, or a swap). */
const SPOT_NOTIFICATION = {
  title: "Tu as une place ! 🎉",
  body: (title: string) => `Une place s'est libérée pour « ${title} », elle est à toi.`,
};

/**
 * Turns events-domain lifecycle events into in-app notifications:
 *  - submitted → the BDE event-validator feed (something to review)
 *  - approved / rejected → the owner org feed (outcome + reason)
 *  - results published → one notification per student (confirmed / waitlist / out)
 *  - spot granted → each student who got a spot after publication
 */
@Injectable()
export class EventsNotificationListener {
  constructor(
    private readonly notifications: NotificationsService,
    private readonly subscriptions: SubscriptionsService,
  ) {}

  @OnEvent(EVENT_SUBMITTED)
  async onSubmitted(p: EventModerationEventPayload): Promise<void> {
    await this.notifications.create({
      type: "EVENT_SUBMITTED",
      audience: "EVENT_VALIDATORS",
      title: "Nouvel événement à valider",
      body: `${p.ownerOrgName ?? "Une association"} a soumis « ${p.eventTitle} » pour validation.`,
      data: { eventId: p.eventId, ownerOrgId: p.ownerOrgId },
    });
  }

  @OnEvent(EVENT_APPROVED)
  async onApproved(p: EventModerationEventPayload): Promise<void> {
    // The owner org learns its event is live…
    await this.notifications.create({
      type: "EVENT_APPROVED",
      recipientOrgId: p.ownerOrgId,
      // Neutral since GENERAL-110: the org usually published it itself.
      title: "Événement en ligne",
      body: `« ${p.eventTitle} » est maintenant visible sur l'application.`,
      data: { eventId: p.eventId },
    });

    // …and every student who follows that org gets it in their feed (push is
    // sent separately by the push module's EventSubscriptionsPushListener).
    const subscriberIds = await this.subscriptions.listSubscriberStudentIds(p.ownerOrgId);
    if (subscriberIds.length > 0) {
      const orgName = p.ownerOrgName ?? "Une association";
      await this.notifications.createMany(
        subscriberIds.map((studentId) => ({
          type: "EVENT_PUBLISHED" as const,
          recipientStudentId: studentId,
          title: "Nouvel événement",
          body: `${orgName} organise « ${p.eventTitle} ».`,
          data: { eventId: p.eventId, ownerOrgId: p.ownerOrgId },
        })),
      );
    }
  }

  @OnEvent(EVENT_REJECTED)
  async onRejected(p: EventModerationEventPayload): Promise<void> {
    await this.notifications.create({
      type: "EVENT_REJECTED",
      recipientOrgId: p.ownerOrgId,
      title: "Événement à revoir",
      body: `« ${p.eventTitle} » a été refusé${p.rejectionReason ? ` : ${p.rejectionReason}` : ""}.`,
      data: { eventId: p.eventId },
    });
  }

  @OnEvent(EVENT_RESULTS_PUBLISHED)
  async onResultsPublished(p: EventResultsPublishedPayload): Promise<void> {
    for (const { studentId, outcome } of p.perStudent) {
      const copy = RESULT_NOTIFICATION[outcome];
      if (!copy) continue;
      await this.notifications.create({
        type: copy.type,
        recipientStudentId: studentId,
        title: copy.title,
        body: copy.body(p.eventTitle),
        data: { eventId: p.eventId, outcome },
      });
    }
  }

  /** Same type as a confirmed result: the outcome is a confirmed spot either way. */
  @OnEvent(EVENT_SPOT_GRANTED)
  async onSpotGranted(p: EventSpotGrantedPayload): Promise<void> {
    await this.notifications.createMany(
      p.studentIds.map((studentId) => ({
        type: "EVENT_RESULT_CONFIRMED" as const,
        recipientStudentId: studentId,
        title: SPOT_NOTIFICATION.title,
        body: SPOT_NOTIFICATION.body(p.eventTitle),
        data: { eventId: p.eventId, outcome: "CONFIRMED" },
      })),
    );
  }
}
