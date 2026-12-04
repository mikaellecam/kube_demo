import { Injectable, Logger } from "@nestjs/common";
import { OnEvent } from "@nestjs/event-emitter";
import {
  EVENT_RESULTS_PUBLISHED,
  EVENT_SPOT_GRANTED,
  type EventRegistrationOutcome,
  type EventResultsPublishedPayload,
  type EventSpotGrantedPayload,
} from "@common/events/events.events";
import { PushSenderService } from "../services/push-sender.service";
import { NotificationPreferencesService } from "@modules/subscriptions/services/notification-preferences.service";

/** Push copy per shotgun outcome (mirrors the in-DB notification listener). */
const RESULT_PUSH: Record<
  EventRegistrationOutcome,
  { title: string; body: (t: string) => string }
> = {
  CONFIRMED: {
    title: "Tu as ta place ! 🎉",
    body: (t) => `Ta place pour « ${t} » est confirmée.`,
  },
  WAITLISTED: {
    title: "Liste d'attente",
    body: (t) => `Tu es sur la liste d'attente pour « ${t} ».`,
  },
  REJECTED: {
    title: "Inscription non retenue",
    body: (t) => `Ton inscription à « ${t} » n'a pas été retenue.`,
  },
};

/** Push copy for a spot granted after publication (mirrors the in-DB listener). */
const SPOT_PUSH = {
  title: "Tu as une place ! 🎉",
  body: (t: string) => `Une place s'est libérée pour « ${t} », elle est à toi.`,
};

/**
 * Delivers a push for published shotgun results, in parallel with the existing
 * in-DB `EventsNotificationListener`. Non-blocking so it never slows the publish
 * response (emit is synchronous).
 */
@Injectable()
export class PushResultsListener {
  private readonly logger = new Logger(PushResultsListener.name);

  constructor(
    private readonly pushSender: PushSenderService,
    private readonly preferences: NotificationPreferencesService,
  ) {}

  @OnEvent(EVENT_RESULTS_PUBLISHED)
  onResultsPublished(p: EventResultsPublishedPayload): void {
    void this.deliver(p).catch((err) => this.logger.error("Results push failed", err as Error));
  }

  /**
   * Pushes are gated by the student's SHOTGUNS toggle (default ON); the in-DB
   * results feed (EventsNotificationListener) is unaffected.
   */
  private async deliver(p: EventResultsPublishedPayload): Promise<void> {
    const pushable = new Set(
      await this.preferences.filterPushable(
        p.perStudent.map((s) => s.studentId),
        "SHOTGUNS",
      ),
    );
    const outcomes: EventRegistrationOutcome[] = ["CONFIRMED", "WAITLISTED", "REJECTED"];
    for (const outcome of outcomes) {
      const ids = p.perStudent
        .filter((s) => s.outcome === outcome && pushable.has(s.studentId))
        .map((s) => s.studentId);
      if (ids.length === 0) continue;
      const copy = RESULT_PUSH[outcome];
      await this.pushSender.sendToStudents(ids, {
        title: copy.title,
        body: copy.body(p.eventTitle),
        data: { eventId: p.eventId, outcome },
      });
    }
  }

  /** These students now hold a spot (promotion or swap). Same SHOTGUNS gate. */
  @OnEvent(EVENT_SPOT_GRANTED)
  onSpotGranted(p: EventSpotGrantedPayload): void {
    void this.deliverSpot(p).catch((err) =>
      this.logger.error("Spot granted push failed", err as Error),
    );
  }

  private async deliverSpot(p: EventSpotGrantedPayload): Promise<void> {
    const ids = await this.preferences.filterPushable(p.studentIds, "SHOTGUNS");
    if (ids.length === 0) return;
    await this.pushSender.sendToStudents(ids, {
      title: SPOT_PUSH.title,
      body: SPOT_PUSH.body(p.eventTitle),
      data: { eventId: p.eventId, outcome: "CONFIRMED" },
    });
  }
}
