import { Injectable } from "@nestjs/common";
import { OnEvent } from "@nestjs/event-emitter";
import {
  TREASURY_REQUEST_APPROVED,
  TREASURY_REQUEST_REJECTED,
  TREASURY_REQUEST_SUBMITTED,
  type TreasuryRequestEventPayload,
} from "@common/events/treasury.events";
import { NotificationsService } from "../services/notifications.service";

/** FR-locale € for notification bodies (the dashboard formats its own figures). */
const EUR = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" });

/** `SPEND_REQUEST` is legacy: nothing creates one, but a stale row can still be
 *  reviewed, so the copy stays. */
const KIND_LABEL: Record<string, string> = {
  INCOME_DECLARATION: "déclaration de recette",
  SPEND_REQUEST: "demande de dépense",
};

/**
 * Turns A&C treasury requests into in-app notifications:
 *  - submitted → the treasurer's queue (something to decide)
 *  - approved / rejected → the requesting org (outcome + reason)
 *
 * The approval copy differs per kind on purpose: an approved income declaration
 * has already changed the club's ledger, while an approved (legacy) spend
 * request only granted permission. Telling a club "c'est validé" for both would
 * leave them unsure whether the money moved.
 */
@Injectable()
export class TreasuryRequestNotificationListener {
  constructor(private readonly notifications: NotificationsService) {}

  @OnEvent(TREASURY_REQUEST_SUBMITTED)
  async onSubmitted(p: TreasuryRequestEventPayload): Promise<void> {
    const label = KIND_LABEL[p.kind] ?? "demande";
    await this.notifications.create({
      type: "TREASURY_REQUEST_SUBMITTED",
      audience: "TREASURY_VALIDATORS",
      title: "Nouvelle demande de trésorerie",
      body: `${p.orgName ?? "Une association"} a soumis une ${label} de ${EUR.format(p.amount)} — « ${p.label} ».`,
      data: { requestId: p.requestId, orgId: p.orgId, kind: p.kind },
    });
  }

  @OnEvent(TREASURY_REQUEST_APPROVED)
  async onApproved(p: TreasuryRequestEventPayload): Promise<void> {
    const isIncome = p.kind === "INCOME_DECLARATION";
    await this.notifications.create({
      type: "TREASURY_REQUEST_APPROVED",
      recipientOrgId: p.orgId,
      title: isIncome ? "Recette validée" : "Dépense autorisée",
      body: isIncome
        ? `Ta déclaration « ${p.label} » (${EUR.format(p.amount)}) a été validée et figure désormais dans ta trésorerie.`
        : `Ta demande « ${p.label} » (${EUR.format(p.amount)}) est autorisée. Fais une note de frais une fois la dépense avancée.`,
      data: { requestId: p.requestId, kind: p.kind },
    });
  }

  @OnEvent(TREASURY_REQUEST_REJECTED)
  async onRejected(p: TreasuryRequestEventPayload): Promise<void> {
    const label = KIND_LABEL[p.kind] ?? "demande";
    await this.notifications.create({
      type: "TREASURY_REQUEST_REJECTED",
      recipientOrgId: p.orgId,
      title: "Demande refusée",
      body: p.rejectionReason
        ? `Ta ${label} « ${p.label} » a été refusée : ${p.rejectionReason}`
        : `Ta ${label} « ${p.label} » a été refusée par le BDE.`,
      data: { requestId: p.requestId, kind: p.kind },
    });
  }
}
