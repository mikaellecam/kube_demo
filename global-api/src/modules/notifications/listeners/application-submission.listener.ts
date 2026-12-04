import { Injectable } from "@nestjs/common";
import { OnEvent } from "@nestjs/event-emitter";
import {
  APPLICATION_SUBMISSION_APPROVED,
  APPLICATION_SUBMISSION_REJECTED,
  APPLICATION_SUBMISSION_SUBMITTED,
  type AppSubmissionEventPayload,
} from "@common/events/application.events";
import { NotificationsService } from "../services/notifications.service";

/** Human label per submission kind, for the notification body. */
const KIND_LABEL: Record<string, string> = {
  AC_PROFILE: "fiche A&C",
  AC_DETAIL: "page détaillée A&C",
};

/**
 * Turns A&C content moderation events into in-app notifications:
 *  - submitted → the BDE validator feed (something to review)
 *  - approved / rejected → the A&C org feed (outcome + reason)
 */
@Injectable()
export class ApplicationSubmissionNotificationListener {
  constructor(private readonly notifications: NotificationsService) {}

  @OnEvent(APPLICATION_SUBMISSION_SUBMITTED)
  async onSubmitted(p: AppSubmissionEventPayload): Promise<void> {
    const label = KIND_LABEL[p.kind] ?? "contenu";
    await this.notifications.create({
      type: "AC_SUBMISSION_SUBMITTED",
      audience: "APP_VALIDATORS",
      title: "Nouveau contenu à valider",
      body: `${p.orgName ?? "Une association"} a soumis sa ${label} pour validation.`,
      data: { submissionId: p.submissionId, orgId: p.orgId, kind: p.kind },
    });
  }

  @OnEvent(APPLICATION_SUBMISSION_APPROVED)
  async onApproved(p: AppSubmissionEventPayload): Promise<void> {
    if (!p.orgId) return;
    const label = KIND_LABEL[p.kind] ?? "contenu";
    await this.notifications.create({
      type: "AC_SUBMISSION_APPROVED",
      recipientOrgId: p.orgId,
      title: "Contenu validé",
      body: `Ta ${label} a été validée par le BDE et est maintenant visible sur l'application.`,
      data: { submissionId: p.submissionId, kind: p.kind },
    });
  }

  @OnEvent(APPLICATION_SUBMISSION_REJECTED)
  async onRejected(p: AppSubmissionEventPayload): Promise<void> {
    if (!p.orgId) return;
    const label = KIND_LABEL[p.kind] ?? "contenu";
    await this.notifications.create({
      type: "AC_SUBMISSION_REJECTED",
      recipientOrgId: p.orgId,
      title: "Contenu à revoir",
      body: `Ta ${label} a été refusée${p.rejectionReason ? ` : ${p.rejectionReason}` : ""}.`,
      data: { submissionId: p.submissionId, kind: p.kind },
    });
  }
}
