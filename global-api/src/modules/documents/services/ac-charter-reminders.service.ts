import { BadRequestException, Inject, Injectable, Logger } from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { MailService } from "@common/mail/mail.service";
import { computeCharterStatus, toIsoDate, type CharterStatus } from "@common/auth/charter-access";
import { loadCharterFacts } from "@common/auth/charter-facts";
import { CHARTER_REMINDER, type CharterEventPayload } from "@common/events/charter.events";
import { organizations } from "@modules/organizations/entities/organization.schema";
import { acCharters } from "../entities/ac-charter.schema";
import { acCharterReminders } from "../entities/ac-charter-reminder.schema";
import { CHARTER_ORG_TYPES } from "../dto/ac-charter.dto";

type ReminderKind = "T_MINUS_30" | "T_MINUS_7" | "EXPIRED" | "BLOCKED" | "MANUAL";

export interface SweepResult {
  considered: number;
  sent: number;
  skipped: number;
  /** Associations that are due a reminder and have nowhere to send it. */
  unreachable: string[];
  failed: number;
}

/**
 * Chasing clubs and associations about their charter.
 *
 * EMAIL IS THE ONLY CHANNEL THAT WORKS HERE, and the reason is structural rather
 * than a preference. An A&C is a shared Authentik service account with no device
 * and no push token: `PushSenderService` only exposes `sendToStudents`, and a
 * service account has no `students` row, so a token registered for one would
 * carry a NULL student_id and never match. An in-app notification reaches the
 * dashboard bell, which is exactly where an association that has stopped logging
 * in will never look. So the row and the event are written for when they do come
 * back, and the mail is what actually arrives.
 *
 * Idempotency is a database constraint, not a flag: the partial unique on
 * (org_id, kind, deadline_on) makes a second send for the same deadline a no-op.
 * That is what lets the daily sweep be a plain host timer with no leader
 * election, and makes double-clicking "Relancer" harmless.
 */
@Injectable()
export class AcCharterRemindersService {
  private readonly logger = new Logger(AcCharterRemindersService.name);

  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly mail: MailService,
    private readonly events: EventEmitter2,
  ) {}

  /**
   * One pass over every club and association. Safe to run repeatedly.
   *
   * Called by the daily host timer and by nothing else automatic. Each recipient
   * is wrapped individually because `MailService.send` throws: one organization
   * with a dead contact address must not abort the run for the other twenty.
   *
   * Both types are swept unconditionally. Nothing is sent to a type whose
   * charter the BDE has not published: `computeCharterStatus` returns
   * NOT_APPLICABLE, `dueKind` returns null on `requiresCharter`, and the org is
   * counted as skipped.
   */
  async sweep(now: Date = new Date()): Promise<SweepResult> {
    const orgs = await this.chartered();
    const result: SweepResult = {
      considered: orgs.length,
      sent: 0,
      skipped: 0,
      unreachable: [],
      failed: 0,
    };

    for (const org of orgs) {
      const facts = await loadCharterFacts(this.db, org.id);
      const status = computeCharterStatus(facts, now);
      const kind = this.dueKind(status);
      if (!kind || !status.expiresOn) {
        result.skipped += 1;
        continue;
      }
      if (await this.alreadySent(org.id, kind, status.expiresOn)) {
        result.skipped += 1;
        continue;
      }
      if (!org.contactEmail) {
        // No row is written: the idempotency index excludes errored rows, so one
        // would be retried every day and pile up. The board surfaces the missing
        // address instead, which is the only thing that actually fixes it.
        result.unreachable.push(org.name);
        continue;
      }
      const ok = await this.deliver(org, status, kind, null);
      if (ok) result.sent += 1;
      else result.failed += 1;
    }

    this.logger.log(
      `charter sweep: ${result.sent} sent, ${result.skipped} skipped, ` +
        `${result.failed} failed, ${result.unreachable.length} unreachable`,
    );
    return result;
  }

  /** A BDE member chasing one organization by hand, from the compliance board. */
  async remindOne(orgId: string, userId: string): Promise<{ sent: boolean; to: string }> {
    const [org] = await this.db
      .select({
        id: organizations.id,
        name: organizations.name,
        contactEmail: organizations.contactEmail,
      })
      .from(organizations)
      .where(and(eq(organizations.id, orgId), isNull(organizations.deletedAt)))
      .limit(1);
    if (!org) throw new BadRequestException("Organisation introuvable.");
    if (!org.contactEmail) {
      // A clear refusal rather than a silent success: without this the BDE would
      // tick an association off its list having sent nothing.
      throw new BadRequestException(
        `${org.name} n'a pas d'adresse de contact. Renseigne-la avant de relancer.`,
      );
    }

    const facts = await loadCharterFacts(this.db, orgId);
    const status = computeCharterStatus(facts);
    if (!status.requiresCharter) {
      throw new BadRequestException("Cette organisation n'est pas concernée par la charte.");
    }

    const ok = await this.deliver(org, status, "MANUAL", userId);
    if (!ok) {
      throw new BadRequestException("L'e-mail n'a pas pu être envoyé. Réessaie dans un moment.");
    }
    return { sent: true, to: org.contactEmail };
  }

  /** Every organization that can be subject to a charter. Never the UMBRELLA row. */
  private async chartered() {
    return this.db
      .select({
        id: organizations.id,
        name: organizations.name,
        contactEmail: organizations.contactEmail,
      })
      .from(organizations)
      .where(
        and(
          inArray(organizations.type, [...CHARTER_ORG_TYPES]),
          eq(organizations.status, "ACTIVE"),
          isNull(organizations.deletedAt),
        ),
      );
  }

  /** Which rung of the ladder this status has reached, if any. */
  private dueKind(status: CharterStatus): ReminderKind | null {
    if (!status.requiresCharter) return null;
    if (status.state === "PENDING") return null;
    if (status.writeBlocked) return "BLOCKED";
    if (status.state === "GRACE") return "EXPIRED";
    if (status.daysUntilExpiry === null) return null;
    if (status.daysUntilExpiry <= 7) return "T_MINUS_7";
    if (status.daysUntilExpiry <= 30) return "T_MINUS_30";
    return null;
  }

  private async alreadySent(
    orgId: string,
    kind: ReminderKind,
    deadlineOn: string,
  ): Promise<boolean> {
    const [row] = await this.db
      .select({ id: acCharterReminders.id })
      .from(acCharterReminders)
      .where(
        and(
          eq(acCharterReminders.orgId, orgId),
          eq(acCharterReminders.kind, kind),
          eq(acCharterReminders.deadlineOn, deadlineOn),
          isNull(acCharterReminders.deletedAt),
          isNull(acCharterReminders.error),
        ),
      )
      .limit(1);
    return !!row;
  }

  private async deliver(
    org: { id: string; name: string; contactEmail: string | null },
    status: CharterStatus,
    kind: ReminderKind,
    sentBy: string | null,
  ): Promise<boolean> {
    const to = org.contactEmail!;
    // Today, never "", when no clock is running: `deadline_on` is NOT NULL and
    // part of the idempotency key. An open-ended status has no deadline to key
    // on, so a hand-sent relance keys on the day it went out, which is one mail
    // per org, per kind, per day. The empty string sent the mail and then threw
    // on the insert, losing the audit row and re-sending on every click.
    const deadlineOn = status.expiresOn ?? status.blocksOn ?? toIsoDate(new Date());
    const { subject, text } = this.compose(org.name, status, kind);

    let error: string | null = null;
    try {
      await this.mail.send({ to, subject, text });
    } catch (err) {
      error = (err as Error).message;
      this.logger.warn(`charter reminder to ${org.name} failed: ${error}`);
    }

    const [charter] = await this.db
      .select({ id: acCharters.id })
      .from(acCharters)
      .where(
        and(
          eq(acCharters.orgId, org.id),
          eq(acCharters.status, "ACTIVE"),
          isNull(acCharters.deletedAt),
        ),
      )
      .limit(1);

    await this.db
      .insert(acCharterReminders)
      .values({
        orgId: org.id,
        charterId: charter?.id ?? null,
        kind,
        deadlineOn,
        sentTo: to,
        channel: "EMAIL",
        sentBy,
        error,
      })
      // A concurrent run losing the race on the idempotency index is the index
      // doing its job, not a failure.
      .onConflictDoNothing();

    if (!error) {
      const payload: CharterEventPayload = {
        charterId: charter?.id ?? null,
        orgId: org.id,
        orgName: org.name,
        actorUserId: sentBy ?? "system",
        reminderKind: kind,
        deadlineOn,
      };
      this.events.emit(CHARTER_REMINDER, payload);
    }
    return !error;
  }

  /** French, no em dashes, and always carrying the date and what to do next. */
  private compose(
    orgName: string,
    status: CharterStatus,
    kind: ReminderKind,
  ): { subject: string; text: string } {
    const expires = status.expiresOn ? this.fr(status.expiresOn) : "prochainement";
    const blocks = status.blocksOn ? this.fr(status.blocksOn) : "";
    const sign =
      "Pour la renouveler, connecte-toi au dashboard BDE, rubrique Mes documents, " +
      "télécharge la charte type, fais-la signer par ton président puis dépose le scan. " +
      "Un membre du BDE la validera ensuite.";

    switch (kind) {
      case "BLOCKED":
        return {
          subject: `${orgName} : accès en lecture seule, charte non renouvelée`,
          text:
            `Bonjour,\n\nLa charte de ${orgName} n'a pas été renouvelée depuis le ${expires}. ` +
            `Votre organisation est désormais en lecture seule sur la plateforme : ` +
            `vous pouvez toujours tout consulter, mais plus rien modifier.\n\n${sign}\n\n` +
            `L'accès revient dès le dépôt de la nouvelle charte signée.\n\nLe BDE INSA HdF`,
        };
      case "EXPIRED":
        return {
          subject: `${orgName} : charte expirée`,
          text:
            `Bonjour,\n\nLa charte de ${orgName} a expiré le ${expires}. ` +
            `Sans nouvelle charte validée avant le ${blocks}, votre organisation passera ` +
            `en lecture seule sur la plateforme.\n\n${sign}\n\nLe BDE INSA HdF`,
        };
      case "T_MINUS_7":
        return {
          subject: `${orgName} : charte à renouveler sous 7 jours`,
          text:
            `Bonjour,\n\nLa charte de ${orgName} expire le ${expires}, soit dans moins d'une semaine.` +
            `\n\n${sign}\n\nLe BDE INSA HdF`,
        };
      default:
        return {
          subject: `${orgName} : charte à renouveler`,
          text:
            `Bonjour,\n\nLa charte de ${orgName} expire le ${expires}. ` +
            `Vous pouvez la renouveler dès maintenant, les jours restants sont reportés ` +
            `sur la nouvelle période, dans la limite de 60 jours.\n\n${sign}\n\nLe BDE INSA HdF`,
        };
    }
  }

  private fr(iso: string): string {
    const [y, m, d] = iso.split("-");
    return `${d}/${m}/${y}`;
  }
}
