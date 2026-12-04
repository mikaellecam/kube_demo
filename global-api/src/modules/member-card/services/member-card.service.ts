import { ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { AuthGroup, type AuthenticatedUser } from "@common/auth/types";
import { MandateService } from "@common/mandate/mandate.service";
import { StudentsService } from "@modules/students/services/students.service";
import { FilieresService } from "@modules/ecole/filieres/services/filieres.service";
import { CotisantsService } from "@modules/cotisants/services/cotisants.service";
import { OrgMembershipsService } from "@modules/memberships/services/org-memberships.service";
import { RegistrationsService } from "@modules/events/services/registrations.service";
import { EventCheckInsService } from "@modules/events/services/event-check-ins.service";
import { MemberCardTokenService } from "./member-card-token.service";
import type { CardMembership, ScanRequestDto, ScanResult } from "../dto/member-card.dto";

/**
 * Orchestrates the member card: mints the caller's rotating token, and resolves a
 * scanned token into the card payload. Two scan contexts:
 *  - generic (no eventId): requires BDE MEMBERSHIP → FULL card.
 *  - event (eventId): authorized by event scope → REDUCED door view + eligibility
 *    + an idempotent check-in when the student is ALLOWED.
 *
 * Scanner access is deliberately NOT the `member-card` grant any more: every BDE
 * member may scan and nobody else, so it is resolved from the person (see
 * StudentsService.mayScanMemberCards) rather than from permission_grants.
 * Reuses existing services throughout; owns no tables.
 */
@Injectable()
export class MemberCardService {
  constructor(
    private readonly tokens: MemberCardTokenService,
    private readonly students: StudentsService,
    private readonly filieres: FilieresService,
    private readonly cotisants: CotisantsService,
    private readonly memberships: OrgMembershipsService,
    private readonly mandate: MandateService,
    private readonly registrations: RegistrationsService,
    private readonly checkIns: EventCheckInsService,
  ) {}

  async mintForUser(
    user: AuthenticatedUser,
  ): Promise<{ token: string; expiresAt: Date; refreshInMs: number }> {
    const studentId = await this.students.findIdByAuthUser(user.sub);
    if (!studentId) {
      throw new NotFoundException({
        code: "NO_STUDENT_PROFILE",
        message: "Aucun profil étudiant n'est lié à ce compte.",
      });
    }
    return this.tokens.mint(studentId);
  }

  async scan(dto: ScanRequestDto, user: AuthenticatedUser): Promise<ScanResult> {
    // Resolved once, and about the PERSON rather than this login: a BDE member
    // scanning from their phone is signed in with their `@insa-hdf.fr` student
    // account, which is in the `students` group and holds no grants.
    const staffScanner = await this.students.mayScanMemberCards(user);

    // Refused BEFORE the token is verified, and that order is load-bearing.
    // `@AllowGroups` used to keep every student out of this method entirely; now
    // it has to let them in, because a BDE member at the door is one. Verifying
    // first would hand a student who may never scan an oracle that separates a
    // live token from an expired, forged or malformed one.
    //
    // An A&C service account holds no standing access and is still admitted
    // here: its authority is the event scope, checked once the event is loaded.
    if (!staffScanner && user.group !== AuthGroup.AC_ACCOUNT) {
      throw new ForbiddenException("Accès au scanner réservé aux membres du BDE.");
    }

    const { studentId } = this.tokens.verify(dto.token);

    // ── Generic scan: BDE membership required; full card incl. A&C list. ──
    if (!dto.eventId) {
      if (!staffScanner) {
        throw new ForbiddenException("Accès au scanner réservé aux membres du BDE.");
      }
      return this.buildCard(studentId, { includeMemberships: true });
    }

    // ── Event scan: authorized by event scope; reduced door view. ──
    const event = await this.registrations.loadEventForScan(dto.eventId);
    if (!event) {
      // No event to scope authorization to → require the standing scanner
      // authority to still reveal the identity card; an A&C account with a stale
      // eventId is denied, as it was when this required the member-card grant.
      if (!staffScanner) {
        throw new ForbiddenException("Événement introuvable.");
      }
      const card = await this.buildCard(studentId, { includeMemberships: false });
      return {
        ...card,
        event: {
          eventId: dto.eventId,
          eventTitle: null,
          verdict: "EVENT_NOT_FOUND",
          status: null,
          resultsPublished: false,
          cotisantsOnlyUnmet: false,
          checkIn: null,
        },
      };
    }

    this.registrations.assertEventScanAccess(event, user, staffScanner);

    const cotisation = await this.cotisants.cardStatus(studentId);
    const card = await this.buildCard(studentId, { includeMemberships: false, cotisation });
    const eligibility = await this.registrations.resolveEligibility(
      event,
      studentId,
      cotisation.isCotisant,
    );
    const checkIn =
      eligibility.verdict === "ALLOWED"
        ? await this.checkIns.record(event.id, studentId, user.sub)
        : null;

    return {
      ...card,
      event: { eventId: event.id, eventTitle: event.title, ...eligibility, checkIn },
    };
  }

  private async buildCard(
    studentId: string,
    opts: {
      includeMemberships: boolean;
      cotisation?: { isCotisant: boolean; expiresAt: string | null };
    },
  ): Promise<ScanResult> {
    const student = await this.students.findById(studentId);
    if (student.archivedAt) {
      throw new NotFoundException("Cette carte n'est plus active.");
    }

    const [filiere, cotisation, memberships] = await Promise.all([
      student.filiereId
        ? this.filieres.findById(student.filiereId).catch(() => null)
        : Promise.resolve(null),
      opts.cotisation ? Promise.resolve(opts.cotisation) : this.cotisants.cardStatus(studentId),
      opts.includeMemberships
        ? this.memberships.listForStudent(studentId, this.mandate.currentAcMandate())
        : Promise.resolve<CardMembership[] | undefined>(undefined),
    ]);

    return {
      student: {
        id: student.id,
        firstName: student.firstName,
        lastName: student.lastName,
        promotion: student.promotion,
        filiere: filiere
          ? {
              id: filiere.id,
              name: filiere.name,
              code: filiere.code,
              programType: filiere.programType,
            }
          : null,
        age: ageFromBirthDate(student.birthDate),
      },
      cotisation: { isCotisant: cotisation.isCotisant, expiresAt: cotisation.expiresAt },
      ...(memberships ? { memberships } : {}),
    };
  }
}

/** Whole years from an ISO `YYYY-MM-DD` birth date, or null if absent/implausible. */
export function ageFromBirthDate(birthDate: string | null): number | null {
  if (!birthDate) return null;
  const born = new Date(`${birthDate}T00:00:00Z`);
  if (Number.isNaN(born.getTime())) return null;
  const now = new Date();
  let age = now.getUTCFullYear() - born.getUTCFullYear();
  const monthDelta = now.getUTCMonth() - born.getUTCMonth();
  if (monthDelta < 0 || (monthDelta === 0 && now.getUTCDate() < born.getUTCDate())) age--;
  return age >= 0 && age < 130 ? age : null;
}
