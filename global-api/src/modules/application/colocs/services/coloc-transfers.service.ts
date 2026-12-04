import { BadRequestException, Inject, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { and, eq, gt, isNull, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { MailService } from "@common/mail/mail.service";
import {
  COLOC_TRANSFER_REQUESTED,
  type ColocTransferRequestedPayload,
} from "@common/events/application.events";
import { students } from "@modules/students/entities/student.schema";
import { studentIdentities } from "@modules/students/entities/student-identity.schema";
import { colocRevisions, colocs } from "../entities/coloc.schema";
import { colocTransfers } from "../entities/coloc-transfer.schema";
import type { ColocTransferDto } from "../dto/coloc.dto";

/** Transfer requests one coloc may send in 24 hours: each one is an email. */
export const MAX_TRANSFERS_PER_DAY = 5;

const fromStudent = alias(students, "from_student");

const fullName = (s: { firstName: string; lastName: string }) => `${s.firstName} ${s.lastName}`;

/**
 * Handing a coloc to another student (GENERAL-143). The owner names the
 * recipient by email; the recipient gets a push and an email telling them to
 * open the app, and the coloc moves only when they accept there.
 */
@Injectable()
export class ColocTransfersService {
  private readonly logger = new Logger(ColocTransfersService.name);

  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly events: EventEmitter2,
    private readonly mail: MailService,
  ) {}

  private async ownedColoc(studentId: string) {
    const [row] = await this.db
      .select({ id: colocs.id, name: colocs.name })
      .from(colocs)
      .where(and(eq(colocs.ownerStudentId, studentId), isNull(colocs.deletedAt)))
      .limit(1);
    return row ?? null;
  }

  /** Students a login can answer for under this address, any of the three. */
  private async studentsByEmail(address: string) {
    return this.db
      .selectDistinct({
        id: students.id,
        firstName: students.firstName,
        lastName: students.lastName,
      })
      .from(students)
      .innerJoin(
        studentIdentities,
        and(eq(studentIdentities.studentId, students.id), isNull(studentIdentities.revokedAt)),
      )
      .where(
        and(
          isNull(students.archivedAt),
          or(
            sql`lower(${students.personalEmail}) = ${address}`,
            sql`lower(${students.schoolEmail}) = ${address}`,
            sql`lower(${students.bdeEmail}) = ${address}`,
          ),
        ),
      );
  }

  async request(fromStudentId: string, email: string): Promise<ColocTransferDto> {
    const coloc = await this.ownedColoc(fromStudentId);
    if (!coloc) throw new NotFoundException("Tu ne gères aucune coloc.");
    const address = email.trim().toLowerCase();

    const [{ sent }] = await this.db
      .select({ sent: sql<number>`count(*)::int` })
      .from(colocTransfers)
      .where(
        and(
          eq(colocTransfers.colocId, coloc.id),
          gt(colocTransfers.createdAt, sql`now() - interval '24 hours'`),
        ),
      );
    if (sent >= MAX_TRANSFERS_PER_DAY) {
      throw new BadRequestException(
        "Trop de demandes de transfert aujourd'hui pour cette coloc. Réessaie demain.",
      );
    }

    const matches = await this.studentsByEmail(address);
    if (matches.length === 0) {
      throw new BadRequestException("Aucun compte ne correspond à cet email.");
    }
    if (matches.length > 1) {
      throw new BadRequestException(
        "Plusieurs comptes correspondent à cet email. Contacte le BDE.",
      );
    }
    const [to] = matches;
    if (to.id === fromStudentId) {
      throw new BadRequestException("C'est déjà toi qui gères cette coloc.");
    }
    if (await this.ownedColoc(to.id)) {
      throw new BadRequestException("Cette personne gère déjà une coloc.");
    }

    let transferId: string;
    let createdAt: Date;
    try {
      const [row] = await this.db
        .insert(colocTransfers)
        .values({ colocId: coloc.id, fromStudentId, toStudentId: to.id, recipientEmail: address })
        .returning({ id: colocTransfers.id, createdAt: colocTransfers.createdAt });
      transferId = row.id;
      createdAt = row.createdAt;
    } catch (err) {
      if ((err as { code?: string }).code === "23505") {
        throw new BadRequestException(
          "Un transfert est déjà en attente pour cette coloc. Annule-le d'abord.",
        );
      }
      throw err;
    }

    const [from] = await this.db
      .select({ firstName: students.firstName, lastName: students.lastName })
      .from(students)
      .where(eq(students.id, fromStudentId))
      .limit(1);
    const fromName = from ? fullName(from) : "Quelqu'un";

    const payload: ColocTransferRequestedPayload = {
      transferId,
      toStudentId: to.id,
      colocName: coloc.name,
      fromName,
    };
    this.events.emit(COLOC_TRANSFER_REQUESTED, payload);
    // Best effort: the push and the in-app card carry the request anyway, and a
    // mail outage must not undo a transfer the owner has already been shown.
    void this.sendNotice(address, to.firstName, fromName, coloc.name).catch((err) =>
      this.logger.warn(`Transfer notice email failed: ${(err as Error).message}`),
    );

    return {
      id: transferId,
      colocId: coloc.id,
      colocName: coloc.name,
      otherName: null,
      recipientEmail: address,
      createdAt: createdAt.toISOString(),
    };
  }

  private sendNotice(to: string, firstName: string, fromName: string, colocName: string) {
    return this.mail.send({
      to,
      subject: `${fromName} veut te transférer une coloc`,
      text:
        `Bonjour ${firstName},\n\n` +
        `${fromName} veut te transférer la gestion de la coloc « ${colocName} » ` +
        `dans l'application du BDE INSA Hauts-de-France.\n\n` +
        `Ouvre l'application, rubrique Colocs, pour accepter ou refuser.\n\n` +
        `Si tu ne t'y attendais pas, ignore simplement ce message.\n\n` +
        `Le BDE INSA Hauts-de-France`,
    });
  }

  /** The owner withdraws the pending transfer of their coloc. */
  async cancel(fromStudentId: string): Promise<{ id: string }> {
    const [row] = await this.db
      .update(colocTransfers)
      .set({ status: "CANCELLED", decidedAt: new Date(), updatedAt: new Date() })
      .where(
        and(
          eq(colocTransfers.fromStudentId, fromStudentId),
          eq(colocTransfers.status, "PENDING"),
          isNull(colocTransfers.deletedAt),
        ),
      )
      .returning({ id: colocTransfers.id });
    if (!row) throw new NotFoundException("Aucun transfert en attente.");
    return row;
  }

  /** My coloc's pending transfer, as its owner sees it. */
  async outgoingFor(fromStudentId: string): Promise<ColocTransferDto | null> {
    const [row] = await this.db
      .select({ t: colocTransfers, colocName: colocs.name })
      .from(colocTransfers)
      .innerJoin(colocs, eq(colocs.id, colocTransfers.colocId))
      .where(
        and(
          eq(colocTransfers.fromStudentId, fromStudentId),
          eq(colocTransfers.status, "PENDING"),
          isNull(colocTransfers.deletedAt),
          isNull(colocs.deletedAt),
        ),
      )
      .limit(1);
    if (!row) return null;
    return {
      id: row.t.id,
      colocId: row.t.colocId,
      colocName: row.colocName,
      otherName: null,
      recipientEmail: row.t.recipientEmail,
      createdAt: row.t.createdAt.toISOString(),
    };
  }

  /** Colocs someone wants to hand me. */
  async incomingFor(toStudentId: string): Promise<ColocTransferDto[]> {
    const rows = await this.db
      .select({ t: colocTransfers, colocName: colocs.name, from: fromStudent })
      .from(colocTransfers)
      .innerJoin(colocs, eq(colocs.id, colocTransfers.colocId))
      .innerJoin(fromStudent, eq(fromStudent.id, colocTransfers.fromStudentId))
      .where(
        and(
          eq(colocTransfers.toStudentId, toStudentId),
          eq(colocTransfers.status, "PENDING"),
          isNull(colocTransfers.deletedAt),
          isNull(colocs.deletedAt),
        ),
      );
    return rows.map((row) => ({
      id: row.t.id,
      colocId: row.t.colocId,
      colocName: row.colocName,
      otherName: fullName(row.from),
      recipientEmail: row.t.recipientEmail,
      createdAt: row.t.createdAt.toISOString(),
    }));
  }

  /** The recipient takes the coloc over. Everything is rechecked under lock. */
  async accept(id: string, toStudentId: string): Promise<{ id: string }> {
    try {
      return await this.db.transaction(async (tx) => {
        const [transfer] = await tx
          .select()
          .from(colocTransfers)
          .where(
            and(
              eq(colocTransfers.id, id),
              eq(colocTransfers.toStudentId, toStudentId),
              eq(colocTransfers.status, "PENDING"),
              isNull(colocTransfers.deletedAt),
            ),
          )
          .for("update")
          .limit(1);
        if (!transfer) throw new NotFoundException("Ce transfert n'existe pas ou plus.");

        const [coloc] = await tx
          .select({ id: colocs.id, ownerStudentId: colocs.ownerStudentId })
          .from(colocs)
          .where(and(eq(colocs.id, transfer.colocId), isNull(colocs.deletedAt)))
          .for("update")
          .limit(1);
        if (!coloc || coloc.ownerStudentId !== transfer.fromStudentId) {
          throw new BadRequestException("Ce transfert n'est plus valable.");
        }

        const [mine] = await tx
          .select({ id: colocs.id })
          .from(colocs)
          .where(and(eq(colocs.ownerStudentId, toStudentId), isNull(colocs.deletedAt)))
          .limit(1);
        if (mine) {
          throw new BadRequestException(
            "Tu gères déjà une coloc. Supprime-la ou transfère-la avant d'en reprendre une autre.",
          );
        }
        // Approving that request would then fail on "one coloc per owner".
        const [creation] = await tx
          .select({ id: colocRevisions.id })
          .from(colocRevisions)
          .where(
            and(
              eq(colocRevisions.studentId, toStudentId),
              eq(colocRevisions.status, "PENDING"),
              isNull(colocRevisions.colocId),
              isNull(colocRevisions.deletedAt),
            ),
          )
          .limit(1);
        if (creation) {
          throw new BadRequestException(
            "Tu as une demande de coloc en cours de validation. Retire-la avant d'accepter.",
          );
        }

        const now = new Date();
        await tx
          .update(colocs)
          .set({ ownerStudentId: toStudentId, updatedAt: now })
          .where(eq(colocs.id, coloc.id));
        // The former owner loses edit rights, so their edit in the queue goes too.
        await tx
          .update(colocRevisions)
          .set({ deletedAt: now, updatedAt: now })
          .where(
            and(
              eq(colocRevisions.colocId, coloc.id),
              eq(colocRevisions.status, "PENDING"),
              isNull(colocRevisions.deletedAt),
            ),
          );
        await tx
          .update(colocTransfers)
          .set({ status: "ACCEPTED", decidedAt: now, updatedAt: now })
          .where(eq(colocTransfers.id, id));
        return { id };
      });
    } catch (err) {
      if ((err as { code?: string }).code === "23505") {
        throw new BadRequestException("Tu gères déjà une coloc.");
      }
      throw err;
    }
  }

  async refuse(id: string, toStudentId: string): Promise<{ id: string }> {
    const [row] = await this.db
      .update(colocTransfers)
      .set({ status: "REFUSED", decidedAt: new Date(), updatedAt: new Date() })
      .where(
        and(
          eq(colocTransfers.id, id),
          eq(colocTransfers.toStudentId, toStudentId),
          eq(colocTransfers.status, "PENDING"),
          isNull(colocTransfers.deletedAt),
        ),
      )
      .returning({ id: colocTransfers.id });
    if (!row) throw new NotFoundException("Ce transfert n'existe pas ou plus.");
    return row;
  }
}
