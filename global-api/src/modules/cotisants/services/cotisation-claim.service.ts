import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
} from "@nestjs/common";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { samePhone } from "@common/spreadsheet/phone";
import { students } from "@modules/students/entities/student.schema";
import {
  hasLiveIdentitySql,
  studentIdentities,
} from "@modules/students/entities/student-identity.schema";
import { StudentsService } from "@modules/students/services/students.service";
import { cotisationImports } from "../entities/cotisation-import.schema";
import { cotisationImportRows } from "../entities/cotisation-import-row.schema";

/** Wrong number, no candidate, too many tries: all the same sentence. See below. */
const GENERIC_REFUSAL =
  "Ce numéro ne correspond à aucune cotisation enregistrée à ton nom. Passe voir le BDE.";

/**
 * Failed tries before a line stops answering for good.
 *
 * Low on purpose. A French mobile has eight unknown digits after the 06/07, so
 * this is not really about brute force; it is about the person who already KNOWS
 * a classmate's number. Five tries is generous for a student misremembering
 * which of their numbers they wrote down, and leaves nothing for anyone else.
 */
export const MAX_CLAIM_ATTEMPTS = 5;

/**
 * "Réclamer ma cotisation": a student attaching a paper cotisation to their own
 * account by proving the phone number they wrote at the permanence desk.
 *
 * This exists because fusion is dead. School addresses are gone, so a student who
 * paid on paper and signs up afterwards matches nothing in `match()` and gets a
 * fresh row, leaving their ghost, and their cotisation, stranded. Without a
 * self-service path all ~300 of those become BDI handwork.
 *
 * The phone number is the whole reason this is safe enough to exist. It is on the
 * sheet, it is not in the app (nothing asks students for one), and only the
 * person who wrote it down can reproduce it.
 *
 * ── What this must never do ──────────────────────────────────────────────────
 *
 * NEVER say anything about a candidate before the phone matches. Not the name,
 * not the amount, not the date, not even whether one exists. A "you have a
 * cotisation waiting" response would answer the question "did somebody with this
 * name and promo cotise, and for how much?" for anybody who can type a name at
 * enrolment. That is why every refusal below is the SAME sentence, whether the
 * number was wrong, the tries ran out, or there was never a candidate at all.
 *
 * ── The residual risk, accepted ──────────────────────────────────────────────
 *
 * Somebody who enrols under a victim's exact name AND knows their phone number
 * can take that cotisation. Enrolling under someone else's name is a wider
 * platform problem than this feature; the prize is a discount rather than data;
 * every claim goes through `StudentsService.merge`, which writes both row
 * snapshots to `audit_logs`, so a BDI can see it and undo it; and the whole path
 * is behind the import's `self_claim_enabled` switch, which closes after the
 * rentrée.
 */
@Injectable()
export class CotisationClaimService {
  private readonly logger = new Logger(CotisationClaimService.name);

  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly studentsService: StudentsService,
  ) {}

  async claim(userId: string, phone: string): Promise<{ claimed: true }> {
    const me = await this.myStudent(userId);
    if (!me) {
      throw new BadRequestException(
        "Aucun profil étudiant n'est lié à ce compte. Termine ton inscription d'abord.",
      );
    }

    // One success per account. Checked before anything else so a second attempt
    // cannot be used to probe further rows.
    const [already] = await this.db
      .select({ id: cotisationImportRows.id })
      .from(cotisationImportRows)
      .where(eq(cotisationImportRows.claimedByUserId, userId))
      .limit(1);
    if (already) {
      throw new ForbiddenException("Tu as déjà rattaché une cotisation à ce compte.");
    }

    const candidates = await this.candidatesFor(me);

    // No candidate is refused with the SAME sentence as a wrong number, on
    // purpose. Distinguishing them would turn this into a lookup for who paid.
    for (const candidate of candidates) {
      if (candidate.claimAttempts >= MAX_CLAIM_ATTEMPTS) continue;
      if (!samePhone(phone, candidate.phone)) {
        await this.db
          .update(cotisationImportRows)
          .set({ claimAttempts: candidate.claimAttempts + 1, updatedAt: new Date() })
          .where(eq(cotisationImportRows.id, candidate.rowId));
        continue;
      }

      // Keep the SIGNED-IN record and absorb the ghost, never the other way
      // round: the keeper is the row holding the login. `movePointsToKeeper`
      // re-points the cotisation onto it and `mergeFieldsOnto` fills in whatever
      // the keeper was missing.
      // The merge refuses when both rows hold a live cotisation for the mandate
      // (one ledger entry each, so only a human may cancel one). Its message
      // names the dashboard's register, which is nothing to a student on a
      // phone, so the phone-proved caller gets told what it means for them.
      try {
        await this.studentsService.merge(me.id, [candidate.ghostId], userId);
      } catch (err) {
        const code =
          err instanceof ConflictException
            ? (err.getResponse() as { code?: string })?.code
            : undefined;
        if (code === "DUPLICATE_COTISATION") {
          throw new BadRequestException(
            "Une cotisation est déjà enregistrée sur ton compte pour cette année. Passe voir le BDE si tu penses avoir payé deux fois.",
          );
        }
        throw err;
      }
      await this.db
        .update(cotisationImportRows)
        .set({ claimedByUserId: userId, updatedAt: new Date() })
        .where(eq(cotisationImportRows.id, candidate.rowId));
      this.logger.log(`Cotisation claim: user ${userId} absorbed ghost ${candidate.ghostId}`);
      return { claimed: true };
    }

    throw new BadRequestException(GENERIC_REFUSAL);
  }

  private async myStudent(
    userId: string,
  ): Promise<{ id: string; normalizedFullName: string; promotion: string | null } | null> {
    const [row] = await this.db
      .select({
        id: students.id,
        normalizedFullName: students.normalizedFullName,
        promotion: students.promotion,
      })
      .from(studentIdentities)
      .innerJoin(students, eq(students.id, studentIdentities.studentId))
      .where(
        and(
          eq(studentIdentities.userId, userId),
          isNull(studentIdentities.revokedAt),
          isNull(students.archivedAt),
        ),
      )
      .limit(1);
    return row ?? null;
  }

  /**
   * The unclaimed ghosts this caller could plausibly be.
   *
   * Narrowed by EXACT normalised name, never fuzzily: a near-miss is fine when a
   * BDI is looking at both records side by side, and is not fine as the gate on
   * a self-service path. The promotion narrows further when both sides know it,
   * and is not required, because a student who has not finished onboarding has
   * none yet and is exactly who this is for.
   */
  private async candidatesFor(me: {
    id: string;
    normalizedFullName: string;
    promotion: string | null;
  }): Promise<{ rowId: string; ghostId: string; phone: string | null; claimAttempts: number }[]> {
    return this.db
      .select({
        rowId: cotisationImportRows.id,
        ghostId: students.id,
        // The number the desk wrote down, carried onto the ghost when the import
        // created it. This is the secret being proved.
        phone: students.phone,
        claimAttempts: cotisationImportRows.claimAttempts,
      })
      .from(cotisationImportRows)
      .innerJoin(
        cotisationImports,
        and(
          eq(cotisationImports.id, cotisationImportRows.importId),
          isNull(cotisationImports.deletedAt),
          eq(cotisationImports.selfClaimEnabled, true),
        ),
      )
      .innerJoin(students, eq(students.id, cotisationImportRows.decidedStudentId))
      .where(
        and(
          eq(cotisationImportRows.outcome, "IMPORTED"),
          isNull(cotisationImportRows.claimedByUserId),
          isNull(students.archivedAt),
          // A ghost only. A row somebody can already sign in as is somebody
          // else's account, and merging it would be a takeover, not a claim.
          sql`NOT ${hasLiveIdentitySql}`,
          eq(students.normalizedFullName, me.normalizedFullName),
          // Never the caller's own record.
          sql`${students.id} <> ${me.id}`,
          or(
            isNull(students.promotion),
            me.promotion === null ? sql`true` : eq(students.promotion, me.promotion),
          ),
        ),
      );
  }
}
