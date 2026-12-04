import { ForbiddenException, Inject, Injectable, Logger } from "@nestjs/common";
import { eq } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { notificationCampaigns, type AudienceSpec } from "../entities/notification-campaign.schema";
import { AudienceService } from "./audience.service";
import { PushSenderService, type PushPayload } from "./push-sender.service";
import { NotificationsService } from "@modules/notifications/services/notifications.service";
import { NotificationPreferencesService } from "@modules/subscriptions/services/notification-preferences.service";
import { OrganizationsService } from "@modules/organizations/services/organizations.service";
import {
  AuthGroup,
  GrantLevel,
  effectiveOrgId,
  userHasGrant,
  type AuthenticatedUser,
} from "@common/auth/types";

export interface BroadcastInput {
  title: string;
  body: string;
  category: string;
  data?: Record<string, unknown>;
  audience: AudienceSpec;
}

/** "Nom du club · Titre", the same separator as the event push. A title that
 * already opens with the sender's name (as a whole word) is left alone, so
 * authors who wrote it are not doubled. */
export function withSender(sender: string, title: string): string {
  const t = title.toLocaleLowerCase("fr");
  const s = sender.toLocaleLowerCase("fr");
  const named = t.startsWith(s) && !/[\p{L}\p{N}]/u.test(t.charAt(s.length));
  return named ? title : `${sender} · ${title}`;
}

/**
 * Manual staff broadcasts: resolve an audience → write in-DB notification rows →
 * record a campaign → fire the push **detached** (returns immediately). Authz:
 * an AC account (or a BDI acting as one) is scoped to its own org by the
 * AudienceService; broad senders need the `communications` WRITE grant.
 */
@Injectable()
export class CommunicationsService {
  private readonly logger = new Logger(CommunicationsService.name);

  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly audience: AudienceService,
    private readonly pushSender: PushSenderService,
    private readonly notifications: NotificationsService,
    private readonly preferences: NotificationPreferencesService,
    private readonly organizations: OrganizationsService,
  ) {}

  /** AC → scoped (ok); otherwise require communications WRITE (BDI bypasses). An
   * impersonating BDI is resolved AS the target, so they pass via that user's
   * own group/grants — exactly what the impersonated user could send. */
  private assertCanSend(user: AuthenticatedUser): void {
    // An A&C sends without a grant only because AudienceService confines it to
    // its own org — which requires it to HAVE one. An unbound service account
    // gets no such confinement, so it must not reach the audience layer at all.
    if (user.group === AuthGroup.AC_ACCOUNT) {
      if (!effectiveOrgId(user)) {
        throw new ForbiddenException(
          "Ce compte de service A&C n'est rattaché à aucune organisation.",
        );
      }
      return;
    }
    if (userHasGrant(user, "communications", GrantLevel.WRITE)) return;
    throw new ForbiddenException("Accès refusé pour l'envoi de notifications.");
  }

  async previewCount(spec: AudienceSpec, user: AuthenticatedUser): Promise<{ count: number }> {
    this.assertCanSend(user);
    const ids = await this.audience.resolve(spec, user);
    return { count: ids.length };
  }

  async broadcast(
    input: BroadcastInput,
    user: AuthenticatedUser,
  ): Promise<{ id: string; recipientCount: number }> {
    this.assertCanSend(user);
    // The optional deep-link target ("Lien de la notification") must stay within
    // the sender's scope — an A&C can only link its own org's events.
    const linkedEventId = typeof input.data?.eventId === "string" ? input.data.eventId : undefined;
    await this.audience.assertEventLinkAllowed(linkedEventId, user);
    const studentIds = await this.audience.resolve(input.audience, user);
    // The sender comes from the session's org, never the request body: the A&C's
    // name, or "BDE" for a staff send. Prefixed into the title itself so every
    // installed app shows it without a release. The campaign keeps the raw title.
    const orgId = effectiveOrgId(user);
    const sender = orgId ? (await this.organizations.findById(orgId)).name : "BDE";
    const title = withSender(sender, input.title);

    const [campaign] = await this.db
      .insert(notificationCampaigns)
      .values({
        createdByUserId: user.sub,
        effectiveOrgId: effectiveOrgId(user),
        category: input.category,
        title: input.title,
        body: input.body,
        audienceSpec: input.audience,
        data: input.data ?? null,
        recipientCount: studentIds.length,
        status: "PENDING",
      })
      .returning();

    const data = { ...input.data, campaignId: campaign.id };
    // Everyone in the audience gets the in-app feed item…
    await this.notifications.createMany(
      studentIds.map((studentId) => ({
        type: "ANNOUNCEMENT" as const,
        recipientStudentId: studentId,
        title,
        body: input.body,
        data,
      })),
    );

    // …but the PUSH respects the "Annonces du BDE" toggle for announcements.
    const pushIds =
      input.category === "announcement"
        ? await this.preferences.filterPushable(studentIds, "BDE_ANNOUNCEMENTS")
        : studentIds;

    // Fire-and-forget — keep the request snappy; .catch is mandatory (no queue).
    void this.dispatch(campaign.id, pushIds, { title, body: input.body, data });
    return { id: campaign.id, recipientCount: studentIds.length };
  }

  private async dispatch(
    campaignId: string,
    studentIds: string[],
    payload: PushPayload,
  ): Promise<void> {
    try {
      const { sent, failed } = await this.pushSender.sendToStudents(studentIds, payload);
      const status = failed === 0 ? "SENT" : sent === 0 ? "FAILED" : "PARTIAL";
      await this.db
        .update(notificationCampaigns)
        .set({ pushSentCount: sent, pushFailedCount: failed, status, updatedAt: new Date() })
        .where(eq(notificationCampaigns.id, campaignId));
    } catch (err) {
      this.logger.error(`Broadcast ${campaignId} push dispatch failed`, err as Error);
      await this.db
        .update(notificationCampaigns)
        .set({ status: "FAILED", updatedAt: new Date() })
        .where(eq(notificationCampaigns.id, campaignId))
        .catch(() => undefined);
    }
  }
}
