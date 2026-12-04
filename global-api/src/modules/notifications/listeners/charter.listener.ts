import { Injectable } from "@nestjs/common";
import { OnEvent } from "@nestjs/event-emitter";
import {
  CHARTER_REJECTED,
  CHARTER_REMINDER,
  CHARTER_SUBMITTED,
  CHARTER_VALIDATED,
  type CharterEventPayload,
} from "@common/events/charter.events";
import { NotificationsService } from "../services/notifications.service";

/** dd/mm/yyyy, the only date format that reads as a deadline to a French reader. */
function fr(iso: string | null | undefined): string {
  if (!iso) return "";
  const [y, m, d] = iso.split("-");
  return `${d}/${m}/${y}`;
}

/**
 * Association charter events turned into in-app notifications.
 *
 * The in-app feed is the SECONDARY channel here, and knowing that matters. An
 * A&C is a shared service account with no device, so it can never be pushed, and
 * the bell only reaches an association that is already logged in. The mail sent
 * by AcCharterRemindersService is what actually arrives; these rows are what is
 * waiting when they next open the dashboard, and what gives the BDE its queue.
 */
@Injectable()
export class CharterNotificationListener {
  constructor(private readonly notifications: NotificationsService) {}

  @OnEvent(CHARTER_SUBMITTED)
  async onSubmitted(p: CharterEventPayload): Promise<void> {
    await this.notifications.create({
      type: "CHARTER_SUBMITTED",
      audience: "CHARTER_VALIDATORS",
      title: "Charte à valider",
      body: `${p.orgName ?? "Une association"} a déposé sa charte signée.`,
      data: { charterId: p.charterId, orgId: p.orgId },
    });
  }

  // Says nothing about who validated: since GENERAL-133 an upload validates
  // itself, and "par le BDE" would be false on every one of them.
  @OnEvent(CHARTER_VALIDATED)
  async onValidated(p: CharterEventPayload): Promise<void> {
    await this.notifications.create({
      type: "CHARTER_VALIDATED",
      recipientOrgId: p.orgId,
      title: "Charte validée",
      body: p.validUntil
        ? `Ta charte a été validée. Elle est valable jusqu'au ${fr(p.validUntil)}.`
        : "Ta charte a été validée.",
      data: { charterId: p.charterId, validUntil: p.validUntil ?? null },
    });
  }

  @OnEvent(CHARTER_REJECTED)
  async onRejected(p: CharterEventPayload): Promise<void> {
    await this.notifications.create({
      type: "CHARTER_REJECTED",
      recipientOrgId: p.orgId,
      title: "Charte refusée",
      body: p.rejectionReason
        ? `Ta charte a été refusée : ${p.rejectionReason}`
        : "Ta charte a été refusée par le BDE.",
      data: { charterId: p.charterId },
    });
  }

  @OnEvent(CHARTER_REMINDER)
  async onReminder(p: CharterEventPayload): Promise<void> {
    const deadline = fr(p.deadlineOn);
    const { type, title, body } = this.reminderCopy(p.reminderKind, deadline);
    await this.notifications.create({
      type,
      recipientOrgId: p.orgId,
      title,
      body,
      data: { charterId: p.charterId, deadlineOn: p.deadlineOn ?? null },
    });
  }

  private reminderCopy(
    kind: CharterEventPayload["reminderKind"],
    deadline: string,
  ): {
    type: "CHARTER_EXPIRING" | "CHARTER_EXPIRED" | "CHARTER_BLOCKED";
    title: string;
    body: string;
  } {
    switch (kind) {
      case "BLOCKED":
        return {
          type: "CHARTER_BLOCKED",
          title: "Organisation en lecture seule",
          body: "Ta charte n'a pas été renouvelée. Dépose la charte signée, l'accès revient dès le dépôt.",
        };
      case "EXPIRED":
        return {
          type: "CHARTER_EXPIRED",
          title: "Charte expirée",
          body: `Ta charte a expiré le ${deadline}. Sans renouvellement, ton organisation passera en lecture seule.`,
        };
      default:
        return {
          type: "CHARTER_EXPIRING",
          title: "Charte à renouveler",
          body: `Ta charte expire le ${deadline}. Tu peux la renouveler dès maintenant.`,
        };
    }
  }
}
