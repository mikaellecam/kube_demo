import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
} from "@nestjs/common";
import { and, count, desc, eq, gt, isNull, ne } from "drizzle-orm";
import { createHash, randomInt, timingSafeEqual } from "node:crypto";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { AuditService } from "@common/audit/audit.service";
import { MailService } from "@common/mail/mail.service";
import { isSchoolEmail, schoolEmailDomains } from "@common/mail/school-domains";
import { envInt } from "@common/config/env";
import { students } from "../entities/student.schema";
import { emailVerifications } from "../entities/email-verification.schema";

const CODE_LENGTH = 6;
export const CODE_TTL_MINUTES = 15;
const MAX_ATTEMPTS = 5;

/**
 * Send windows. Every one of these is a HARD ceiling rather than a soft nudge,
 * because Brevo scales the plan automatically on overage: an unbounded sender
 * here does not fail loudly, it bills quietly.
 */
const PER_STUDENT_PER_HOUR = 3;
const PER_STUDENT_PER_DAY = 10;
/** Keyed on the ADDRESS, so many accounts cannot combine to flood one mailbox. */
const PER_TARGET_PER_HOUR = 3;
const PER_TARGET_PER_DAY = 10;

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/**
 * Proving that a student can read the `@insa-hdf.fr` / `@uphf.fr` mailbox they
 * claim.
 *
 * The problem this solves: 1A and 3A entrants have no school mailbox at the
 * rentrée, so they enroll with a personal address. That proves they read THAT
 * mailbox and says nothing about INSA membership. Rather than let them assert a
 * school address (which would be worse than useless — `students.school_email` is
 * a matching key, so an asserted value there lets one person's login attach to
 * another person's record), they claim it and confirm a code mailed to it.
 *
 * The confirmation IS the proof. Someone who enters an address that is not
 * theirs simply never receives the code; there is no branch to get that wrong.
 */
@Injectable()
export class SchoolEmailVerificationService {
  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly mail: MailService,
    private readonly audit: AuditService,
  ) {}

  /**
   * Mail a fresh code to `rawEmail` for this person.
   *
   * A re-request generates a NEW code and retires the previous one rather than
   * re-sending the old one. The stored value is a hash, so the old digits are
   * not recoverable to re-send anyway — and a student who never received the
   * first mail needs a working "renvoyer" more than the system needs code
   * stability. The send windows, not code reuse, are what bound this.
   */
  async request(studentId: string, rawEmail: string): Promise<{ email: string; expiresAt: Date }> {
    const email = rawEmail.trim().toLowerCase();

    // Static rule, checked before anything else: no send, no lookup, so it
    // cannot be used to probe for anything.
    if (!isSchoolEmail(email)) {
      throw new BadRequestException({
        code: "NOT_A_SCHOOL_EMAIL",
        message: `Utilise ton adresse école (${schoolEmailDomains()
          .map((d) => `@${d}`)
          .join(" ou ")}).`,
      });
    }

    // Deliberately NO "this address is already taken" check here. Refusing at
    // this point would turn the endpoint into an oracle: anyone could ask it
    // which school addresses already have an account. The collision is handled
    // at confirm time, which only somebody who read the mailbox can reach.
    await this.assertWithinSendLimits(studentId, email);

    const code = generateCode();
    const expiresAt = new Date(Date.now() + CODE_TTL_MINUTES * 60 * 1000);

    const inserted = await this.db.transaction(async (tx) => {
      // Retire any live code for this person first: two valid codes at once
      // means the older mail keeps working after they asked for a new one,
      // which is exactly the confusion a resend is meant to end.
      await tx
        .update(emailVerifications)
        .set({ consumedAt: new Date() })
        .where(
          and(eq(emailVerifications.studentId, studentId), isNull(emailVerifications.consumedAt)),
        );
      const [row] = await tx
        .insert(emailVerifications)
        .values({ studentId, email, codeHash: hashCode(studentId, code), expiresAt })
        .returning();
      return row;
    });

    try {
      await this.mail.send({
        to: email,
        subject: "Ton code de confirmation BDE",
        text: codeEmailBody(code),
      });
    } catch (err) {
      // The row is removed rather than left behind, so a send that never
      // happened does not consume anybody's quota — including the global daily
      // cap, which is counted from this table.
      await this.db.delete(emailVerifications).where(eq(emailVerifications.id, inserted.id));
      throw err;
    }

    return { email, expiresAt };
  }

  /**
   * Check the code and, on success, promote the address to the proven column.
   */
  async confirm(studentId: string, rawCode: string): Promise<{ schoolEmail: string }> {
    const code = rawCode.trim();

    const [pending] = await this.db
      .select()
      .from(emailVerifications)
      .where(
        and(
          eq(emailVerifications.studentId, studentId),
          isNull(emailVerifications.consumedAt),
          gt(emailVerifications.expiresAt, new Date()),
        ),
      )
      .orderBy(desc(emailVerifications.createdAt))
      .limit(1);

    // One generic message for "no pending code", "expired", "too many
    // attempts" and "wrong digits". Distinguishing them tells a guesser which
    // of their assumptions was right; the same convention the link-code flow
    // already follows.
    if (!pending || pending.attempts >= MAX_ATTEMPTS || !codeMatches(studentId, code, pending)) {
      if (pending && pending.attempts < MAX_ATTEMPTS) {
        await this.db
          .update(emailVerifications)
          .set({ attempts: pending.attempts + 1 })
          .where(eq(emailVerifications.id, pending.id));
      }
      throw new BadRequestException({
        code: "INVALID_VERIFICATION_CODE",
        message: "Ce code est invalide ou expiré. Demande un nouveau code.",
      });
    }

    await this.assertAddressFree(pending.email, studentId);

    await this.db.transaction(async (tx) => {
      await tx
        .update(emailVerifications)
        .set({ consumedAt: new Date() })
        .where(eq(emailVerifications.id, pending.id));
      await tx
        .update(students)
        .set({
          schoolEmail: pending.email,
          schoolEmailVerifiedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(students.id, studentId));
    });

    await this.audit.record({
      userId: studentId,
      entityType: "student",
      entityId: studentId,
      action: "UPDATE",
      changes: { schoolEmailVerified: pending.email },
    });

    return { schoolEmail: pending.email };
  }

  /**
   * Refuse when the proven address already answers for somebody else.
   *
   * They just proved they read that mailbox, so the two records are almost
   * certainly one human — which makes this a MERGE, not an update. Merging
   * fuses cotisations, cards and roster rows, so it stays a BDI action rather
   * than something a six-digit code can trigger. Same shape and same reasoning
   * as LINK_NEEDS_MERGE on `/api/me/link-confirm`.
   */
  private async assertAddressFree(email: string, studentId: string): Promise<void> {
    const [clash] = await this.db
      .select({ id: students.id })
      .from(students)
      .where(
        and(
          eq(students.schoolEmail, email),
          isNull(students.archivedAt),
          ne(students.id, studentId),
        ),
      )
      .limit(1);
    if (clash) {
      throw new ConflictException({
        code: "VERIFY_NEEDS_MERGE",
        message:
          "Cette adresse est déjà rattachée à une autre fiche. Un membre du BDI doit fusionner les deux.",
        studentIds: [studentId, clash.id],
      });
    }
  }

  /** Per-student, per-target and global send windows. */
  private async assertWithinSendLimits(studentId: string, email: string): Promise<void> {
    const now = Date.now();
    const hourAgo = new Date(now - HOUR_MS);
    const dayAgo = new Date(now - DAY_MS);

    const [studentHour, studentDay, targetHour, targetDay, globalDay] = await Promise.all([
      this.countSince(hourAgo, eq(emailVerifications.studentId, studentId)),
      this.countSince(dayAgo, eq(emailVerifications.studentId, studentId)),
      this.countSince(hourAgo, eq(emailVerifications.email, email)),
      this.countSince(dayAgo, eq(emailVerifications.email, email)),
      this.countSince(dayAgo),
    ]);

    const verdict = exceededSendLimit(
      { studentHour, studentDay, targetHour, targetDay, globalDay },
      envInt("MAIL_DAILY_CAP", DEFAULT_DAILY_CAP),
    );
    if (verdict) throw tooManyRequests(verdict);
  }

  private async countSince(since: Date, extra?: ReturnType<typeof eq>): Promise<number> {
    const where = extra
      ? and(gt(emailVerifications.createdAt, since), extra)
      : gt(emailVerifications.createdAt, since);
    const [row] = await this.db.select({ n: count() }).from(emailVerifications).where(where);
    return Number(row?.n ?? 0);
  }

  /** Current state for `GET /api/me`. */
  async statusFor(studentId: string): Promise<{ pendingEmail: string | null }> {
    const [pending] = await this.db
      .select({ email: emailVerifications.email })
      .from(emailVerifications)
      .where(
        and(
          eq(emailVerifications.studentId, studentId),
          isNull(emailVerifications.consumedAt),
          gt(emailVerifications.expiresAt, new Date()),
        ),
      )
      .orderBy(desc(emailVerifications.createdAt))
      .limit(1);
    return { pendingEmail: pending?.email ?? null };
  }
}

export interface SendCounts {
  studentHour: number;
  studentDay: number;
  targetHour: number;
  targetDay: number;
  globalDay: number;
}

export const DEFAULT_DAILY_CAP = 300;

/**
 * The send-limit decision, pure so every window can be tested without a
 * database. Returns the refusal body, or null to allow.
 *
 * All three windows are HARD ceilings rather than soft nudges. Brevo scales the
 * plan automatically on overage, so going over does not fail loudly, it bills
 * quietly — which makes an unbounded sender a financial bug rather than an
 * availability one, and those are the ones nobody notices for a month.
 */
export function exceededSendLimit(
  counts: SendCounts,
  dailyCap: number,
): { code: string; message: string } | null {
  const perStudent =
    counts.studentHour >= PER_STUDENT_PER_HOUR || counts.studentDay >= PER_STUDENT_PER_DAY;

  // The per-TARGET window is keyed on the mailbox, not the caller, so several
  // accounts cannot combine to flood one address. That is the nuisance case
  // when somebody types an address that is not theirs: the owner gets the mail.
  const perTarget =
    counts.targetHour >= PER_TARGET_PER_HOUR || counts.targetDay >= PER_TARGET_PER_DAY;

  // Deliberately the SAME refusal for both. Telling the caller that the limit
  // they hit belongs to the address rather than to them would confirm that
  // somebody else is also asking about that mailbox.
  if (perStudent || perTarget) {
    return {
      code: "VERIFICATION_RATE_LIMITED",
      message: "Trop de demandes. Réessaie dans une heure.",
    };
  }

  // The circuit breaker, and the only ceiling that bounds the TOTAL. The two
  // windows above are per-key, so a few hundred accounts each staying politely
  // under their own limit still add up to a bill nobody approved.
  if (counts.globalDay >= dailyCap) {
    return {
      code: "VERIFICATION_UNAVAILABLE",
      message: "La confirmation par e-mail est momentanément indisponible. Réessaie demain.",
    };
  }

  return null;
}

/**
 * 429 with a structured body. Nest 10 ships no `TooManyRequestsException`, and
 * the dashboard/mobile interceptors read `code` off the body, so a bare
 * `HttpException(string, 429)` would surface as an untyped toast.
 */
function tooManyRequests(body: { code: string; message: string }): HttpException {
  return new HttpException(body, HttpStatus.TOO_MANY_REQUESTS);
}

/** Six digits, uniformly drawn. `Math.random` is not acceptable for a token. */
function generateCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(CODE_LENGTH, "0");
}

/**
 * Salted with the student id so one stolen table cannot be reversed with a
 * single precomputed table of the million possible codes. The real defence
 * against guessing is `attempts` plus the fifteen-minute window; this only
 * keeps a live code out of plain sight in the database.
 */
function hashCode(studentId: string, code: string): string {
  return createHash("sha256").update(`${studentId}:${code}`).digest("hex");
}

function codeMatches(studentId: string, code: string, row: { codeHash: string }): boolean {
  if (!/^\d{6}$/.test(code)) return false;
  const a = Buffer.from(hashCode(studentId, code), "hex");
  const b = Buffer.from(row.codeHash, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * The plain-text body.
 *
 * The help line is not filler. `MAIL_FROM` is a no-reply address, so a student
 * whose code never arrives or never works has nowhere to answer, and the one
 * thing they will try first is replying to this mail.
 *
 * It points at the BDI mailbox rather than the in-app report form on purpose:
 * the people most likely to need it are the ones who cannot get past this step,
 * and telling them the answer is inside the app they are stuck outside of is no
 * answer at all. The sign-off matches the `MAIL_FROM` display name so the two
 * mails a student receives read as one sender.
 */
function codeEmailBody(code: string): string {
  return [
    "Salut !",
    "",
    `Ton code de confirmation est : ${code}`,
    "",
    `Il est valable ${CODE_TTL_MINUTES} minutes. Saisis-le dans l'application BDE pour confirmer ton adresse école.`,
    "",
    "Si tu n'as rien demandé, ignore ce message : personne ne peut utiliser ce code sans y avoir accès.",
    "",
    "Cette adresse ne reçoit pas de réponse. Un souci ? Écris-nous à bdi@bde-insa-hdf.com.",
    "",
    "BDE INSA HDF",
  ].join("\n");
}
