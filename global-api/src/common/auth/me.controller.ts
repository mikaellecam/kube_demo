import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Inject,
  NotFoundException,
  Patch,
  Post,
  Query,
  Req,
} from "@nestjs/common";
import type { Request } from "express";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import {
  IsDateString,
  IsEmail,
  IsIn,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  MinLength,
  ValidateIf,
} from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { and, eq, isNull, sql } from "drizzle-orm";
import { CurrentUser } from "./decorators/current-user.decorator";
import { AllowGroups } from "./decorators/groups.decorator";
import { AllowStudents } from "./decorators/allow-students.decorator";
import { ownBooks } from "@modules/treasury/scope";
import { AuthGroup, type AuthenticatedUser } from "./types";
import { canStudentInteract } from "./verified-student";
import { splitName } from "./split-name";
import { needsOnboarding as computeNeedsOnboarding } from "./onboarding";
import { MandateService } from "@common/mandate/mandate.service";
import { AuditService } from "@common/audit/audit.service";
import { ThrottleExpensive } from "@common/throttler/throttling";
import { AUTH_INSTANCE } from "./auth.tokens";
import { LINK_CODE_TTL_MINUTES, type BetterAuthInstance } from "./better-auth";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { students } from "@modules/students/entities/student.schema";
import { studentIdentities } from "@modules/students/entities/student-identity.schema";
import { StudentResolverService } from "@modules/students/services/student-resolver.service";
import { StudentsService } from "@modules/students/services/students.service";
import {
  CODE_TTL_MINUTES,
  SchoolEmailVerificationService,
} from "@modules/students/services/school-email-verification.service";
import { FilieresService } from "@modules/ecole/filieres/services/filieres.service";
import { CotisantsService } from "@modules/cotisants/services/cotisants.service";
import { ALL_WRITE, AcAccessService } from "@modules/ac-access/services/ac-access.service";
import { InventoryAccessService } from "@modules/inventory/services/inventory-access.service";
import { SignalementService } from "@modules/application/signalement/services/signalement.service";
import { CreateProblemReportDto } from "@modules/application/signalement/dto/problem-report.dto";
import {
  CompleteOnboardingDto,
  filiereToValidate,
  OnboardingFilieresQueryDto,
  PHONE_INVALID_MESSAGE,
  PHONE_REQUIRED_MESSAGE,
  UpdateMyProfileDto,
} from "@modules/students/dto/onboarding.dto";
import { TYPED_PHONE_RE } from "@common/spreadsheet/phone";

class ConfirmLinkDto {
  @ApiProperty({ description: "The 8-character code shown on the dashboard" })
  @IsString()
  @MinLength(8)
  @MaxLength(8)
  code!: string;
}

class RequestSchoolEmailDto {
  @ApiProperty({ description: "The school address to prove (@insa-hdf.fr / @uphf.fr)" })
  @IsEmail()
  @MaxLength(180)
  email!: string;
}

class ConfirmSchoolEmailDto {
  @ApiProperty({ description: "The 6-digit code from the e-mail" })
  @IsString()
  @Matches(/^\d{6}$/, { message: "Le code doit contenir 6 chiffres." })
  code!: string;
}

/**
 * firstName / lastName are deliberately absent: they are derived server-side
 * from the Authentik session name, exactly as the mobile onboarding does. The
 * BDE member already typed them into the Authentik enrollment prompt, and the
 * dashboard form now renders them read-only rather than asking a second time.
 *
 * `schoolEmail` is absent for a different reason. It used to be required here,
 * @insa-hdf.fr-only, and it was the ONLY automatic join between a BDE login and
 * a person's existing fiche — which made a typo silently produce a second fiche.
 * A BDE member does not need one: `verified-student.guard.ts:46` exempts staff
 * from the whole verification wall, and 284 of 377 fiches already have no school
 * address at all. It is now collected once, PROVEN by a mailed code, at
 * passation: `POST /me/school-email/request` + `/confirm` accept a staff session,
 * and that is what gives the person a durable second identity before their
 * Google account is deactivated.
 *
 * The join for someone who ALREADY uses the app is the link code, which types no
 * address at all. See `LinkWithCodePanel` in the dashboard's onboarding page.
 */
class CompleteProfileDto {
  @ApiProperty()
  @IsString({ message: PHONE_REQUIRED_MESSAGE })
  @MaxLength(30)
  @Matches(TYPED_PHONE_RE, { message: PHONE_INVALID_MESSAGE })
  phone!: string;

  @ApiProperty({ enum: ["1A", "2A", "3A", "4A", "5A", "6A+"] })
  @IsIn(["1A", "2A", "3A", "4A", "5A", "6A+"])
  promotion!: string;

  /** Same rule as the mobile onboarding: required for 3A to 5A only. */
  @ApiPropertyOptional({ description: "Filière id. Required for 3A, 4A and 5A only." })
  @ValidateIf(filiereToValidate)
  @IsUUID("all", { message: "Choisis ta filière." })
  filiereId?: string;

  /**
   * Collected here so the dashboard form asks for everything the mobile
   * onboarding does. Without it `onboardedAt` could not be stamped, and a BDE
   * member who had just filled this in was sent through the whole mobile
   * onboarding again the first time they opened the app.
   */
  @ApiProperty({ description: "Date of birth, ISO date (YYYY-MM-DD)" })
  @IsDateString()
  birthDate!: string;
}

@ApiTags("auth")
@ApiBearerAuth()
@Controller("me")
export class MeController {
  constructor(
    private readonly mandate: MandateService,
    private readonly resolver: StudentResolverService,
    private readonly studentsService: StudentsService,
    private readonly filieres: FilieresService,
    private readonly cotisants: CotisantsService,
    private readonly signalement: SignalementService,
    private readonly schoolEmailVerification: SchoolEmailVerificationService,
    private readonly audit: AuditService,
    private readonly acAccess: AcAccessService,
    private readonly inventoryAccess: InventoryAccessService,
    @Inject(AUTH_INSTANCE) private readonly auth: BetterAuthInstance,
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
  ) {}

  @Get()
  @AllowStudents()
  @ApiOperation({ summary: "Authenticated user with grants + impersonation context" })
  async me(@CurrentUser() user: AuthenticatedUser) {
    // Every login — student or BDE — resolves to its person through
    // `student_identities`. Student logins get theirs from the SessionGuard
    // auto-claim; BDE logins from dashboard onboarding or an explicit link.
    const linkedStudent = await this.findLinkedStudent(user.sub);

    // See `onboarding.ts` for why this is no longer keyed on the group.
    const needsOnboarding = computeNeedsOnboarding(user, linkedStudent);

    const bdeMandate = this.mandate.currentBdeMandate();
    const [{ card, student }, identities, canScanMemberCards, acOrgs, inventory] =
      await Promise.all([
        this.buildProfile(linkedStudent),
        // The person's other logins, so the app can say "ton compte BDE xyz est
        // déjà rattaché" instead of offering to link an account that already is.
        // Their own accounts, so nothing here is somebody else's data.
        linkedStudent ? this.studentsService.identitiesOf(linkedStudent.id) : Promise.resolve([]),
        // Resolved server-side from the PERSON. The app must not re-derive this
        // from `grants`: a BDE member on their phone is signed in with a student
        // login that holds none, which is exactly the case this answers.
        this.studentsService.mayScanMemberCards(user, linkedStudent?.id ?? null),
        // The A&Cs this person may act for on the dashboard (modules/ac-access).
        // A role account is already pinned to its org and never picks one.
        user.isRoleAccount ? Promise.resolve([]) : this.acAccess.orgsFor(user.sub),
        // Same predicate InventoryAccessGuard enforces, asked of the PERSON for
        // the same reason as the scanner: the phone holds a student login.
        // Fails closed rather than failing the endpoint the app's tabs block on.
        this.inventoryAccess
          .accessOf(user, linkedStudent?.id ?? null)
          .catch(() => ({ read: false, write: false, poleId: null })),
      ]);

    // What the CURRENT acting session may do in each module of its org, and
    // whether that org keeps books of its own. Both resolved server-side and
    // never re-derived on the client from `group`/`type`, for the same reason
    // `canScanMemberCards` is: the dashboard would get it subtly wrong, and this
    // decides which whole sections of the sidebar exist.
    const actingOrg = acOrgs.find((o) => o.id === user.orgId);
    const orgOwnBooks = actingOrg ? ownBooks(actingOrg.type) : false;
    // Asked of the same predicate the API enforces, rather than read off the
    // access row: an officer holds write everywhere by role with nothing stored
    // to say so. A session that is not a person (the legacy shared login,
    // impersonation) keeps what it always had: every module but the money.
    const orgLevels =
      user.group === AuthGroup.AC_ACCOUNT && user.orgId
        ? ((await this.acAccess.effectiveLevels(user)) ?? { ...ALL_WRITE, treasury: null })
        : null;

    return {
      user: {
        id: user.sub,
        email: user.email,
        name: user.name,
        groups: user.groups,
        orgId: user.orgId,
        // Surfaced so the dashboard can skip the first-login profile form for a
        // position account. Without it `bdi@` — which has no student profile by
        // design, and is refused if it tries to make one — is redirected to
        // onboarding on every request and locked out of the whole dashboard.
        isRoleAccount: user.isRoleAccount,
        // "Accès complet (bureau)". Raw flag: the dashboard derives authority
        // with its own hasFullAccess(), which also requires BDE_STAFF. Surfaced
        // so the sidebar and route guards stop hiding what the API now allows.
        fullAccess: user.fullAccess,
      },
      group: user.group,
      grants: user.grants,
      // When impersonating, the fields above are the impersonated user's; this
      // carries the real BDI so the dashboard can show "you are X (par <BDI>)".
      impersonator: user.impersonator ?? null,
      studentId: linkedStudent?.id ?? null,
      needsOnboarding,
      currentBdeMandate: bdeMandate,
      currentAcMandate: this.mandate.currentAcMandate(),
      /**
       * Every login that answers for this person, the current one included and
       * flagged. Drives the "Lier un compte BDE" screen, which until now was a
       * write-only form: it offered to link an account with no way of saying one
       * was already linked, so the only feedback a linked member could get was
       * an error on a code they did not need.
       */
      identities: identities.map((identity) => ({
        id: identity.id,
        email: identity.email,
        kind: identity.kind,
        linkedVia: identity.linkedVia,
        isCurrent: identity.userId === user.sub,
      })),
      canScanMemberCards,
      /** BDE inventory access: read (any member), write (`inventory` grant), the person's pôle. */
      inventory,
      /**
       * Dashboard-only. While a person acts for one of these, `group` above reads
       * AC_ACCOUNT and `user.orgId` is that org, with `isRoleAccount` false: that
       * combination is how the dashboard tells a person acting for an org from
       * the org's own shared login. Deliberately NOT in the mobile MeSchema.
       */
      acOrgs,
      orgOwnBooks,
      orgLevels,
      card,
      student,
    };
  }

  @Get("onboarding/filieres")
  @AllowStudents()
  @ApiOperation({ summary: "List active filières for the student onboarding picker" })
  async onboardingFilieres(@Query() query: OnboardingFilieresQueryDto) {
    const rows = await this.filieres.list({
      programType: query.programType,
      includeArchived: false,
    });
    return rows.map((f) => ({
      id: f.id,
      name: f.name,
      code: f.code,
      programType: f.programType,
    }));
  }

  @Post("onboarding")
  @AllowStudents()
  @ApiOperation({ summary: "Student self-service onboarding (filière, promotion, DOB)" })
  async completeOnboarding(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CompleteOnboardingDto,
  ) {
    const student = await this.studentsService.completeOnboarding(user.sub, dto);
    return { studentId: student.id, onboardedAt: student.onboardedAt };
  }

  @Patch("profile")
  @AllowStudents()
  @ApiOperation({ summary: "Student self-service personal-info edit (mobile settings)" })
  async updateMyProfile(@CurrentUser() user: AuthenticatedUser, @Body() dto: UpdateMyProfileDto) {
    const linked = await this.findLinkedStudent(user.sub);
    if (!linked) {
      throw new NotFoundException({
        code: "NO_STUDENT_PROFILE",
        message: "Aucun profil étudiant n'est lié à ce compte.",
      });
    }
    await this.studentsService.updatePersonalInfo(linked.id, dto);
    return { ok: true };
  }

  @Post("problem-reports")
  @AllowStudents()
  @ApiOperation({ summary: "Student submits a problem report (in-DB ticket)" })
  async createProblemReport(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateProblemReportDto,
  ) {
    // Link to the student row (if any) so the BDE can contact them; always
    // record the auth user as the submitter for rate-limiting.
    const linked = await this.findLinkedStudent(user.sub);
    const report = await this.signalement.create({
      reportedBy: user.sub,
      studentId: linked?.id ?? null,
      dto,
    });
    return { id: report.id, status: report.status };
  }

  @Post("complete-profile")
  @AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF)
  @ApiOperation({ summary: "BDE member first-login profile completion" })
  async completeProfile(@CurrentUser() user: AuthenticatedUser, @Body() dto: CompleteProfileDto) {
    // A position account (bdi@, a&c-account) is not a person: it is handed to
    // the next holder each mandate, so linking it would give them the previous
    // holder's card, cotisation and profile. This has already happened once.
    if (user.isRoleAccount) {
      throw new ConflictException({
        code: "ROLE_ACCOUNT_NOT_LINKABLE",
        message:
          "Ce compte est un compte de fonction, pas un compte personnel. " +
          "Connecte-toi avec ton adresse BDE nominative.",
      });
    }

    // A fiche usually EXISTS by the time this runs: SessionGuard auto-claims one
    // for every non-role login, so simply reaching the form means the row is
    // already there. This used to 409 on that, which would now reject every
    // submission. Filling the fiche the caller already answers for is the normal
    // path; creating one is the fallback for a claim that could not run (the
    // auto-claim is best-effort and swallows its errors).
    const existing = await this.findLinkedStudent(user.sub);
    if (existing) {
      await this.db
        .update(students)
        .set(this.onboardingPatch(user, dto))
        .where(eq(students.id, existing.id));
      return { studentId: existing.id };
    }

    // Same source as the mobile auto-claim, through the same helper, so one
    // person signing in on both sides cannot end up with two spellings.
    const { firstName, lastName } = splitName(user.name);
    if (!firstName || !lastName) {
      // `students.first_name` / `last_name` are NOT NULL, so half a name is a
      // refusal rather than a row to write. Reachable only for an account whose
      // Authentik name is a single word; the fix is on the Authentik side.
      throw new BadRequestException({
        code: "NAME_INCOMPLETE",
        message:
          "Ton compte BDE n'a pas de nom complet renseigné. " +
          "Demande à un BDI de le corriger, puis reviens sur cette page.",
      });
    }

    const outcome = await this.resolver.resolveOrCreate({
      firstName,
      lastName,
      phone: dto.phone ?? null,
      filiereId: dto.filiereId ?? null,
      promotion: dto.promotion ?? null,
      // No match key is passed at all any more, so this ALWAYS misses and always
      // inserts a fresh fiche. That is deliberate, and it is the trade for not
      // asking a BDE member to hand-type their school address.
      //
      // `allowNameMatch: false` stays and is now the load-bearing half: left
      // unset, the resolver falls through to matching on name + filière +
      // promotion and would bind the caller to any namesake's fiche, silently.
      // A fresh row is a BDI merge; a wrong bind is invisible.
      allowNameMatch: false,
      createdVia: "ADMIN",
      createdBy: user.sub,
    });

    if (outcome.kind === "ambiguous") {
      throw new ConflictException({
        code: "STUDENT_AMBIGUOUS",
        reason: outcome.reason,
        candidates: outcome.candidates,
      });
    }
    if (outcome.kind === "would-create") {
      throw new ConflictException("Unexpected dryRun outcome");
    }

    // Bind this staff login to the resolved person, and keep bdeEmail as the
    // contact address rendered on the fiche — it is no longer a resolution key.
    await this.db.transaction(async (tx) => {
      await tx.insert(studentIdentities).values({
        studentId: outcome.student.id,
        userId: user.sub,
        kind: "STAFF",
        linkedVia: "ADMIN",
        linkedBy: user.sub,
      });
      await tx
        .update(students)
        .set(this.onboardingPatch(user, dto))
        .where(eq(students.id, outcome.student.id));
    });

    return { studentId: outcome.student.id };
  }

  /**
   * The fields the BDE onboarding form writes, shared by both of its paths so
   * they cannot drift: one fills the fiche SessionGuard already auto-claimed,
   * the other fills one this request just created.
   *
   * Every field coalesces. The row may be an existing person (a cotisation
   * ghost, a roster entry, or an auto-claimed fiche), and the form is
   * self-asserted, so it may only fill blanks and never overwrite.
   */
  private onboardingPatch(user: AuthenticatedUser, dto: CompleteProfileDto) {
    return {
      bdeEmail: user.email.toLowerCase(),
      birthDate: sql`coalesce(${students.birthDate}, ${dto.birthDate})`,
      phone: sql`coalesce(${students.phone}, ${dto.phone})`,
      filiereId: sql`coalesce(${students.filiereId}, ${dto.filiereId ?? null}::uuid)`,
      promotion: sql`coalesce(${students.promotion}, ${dto.promotion})`,
      // This form collects everything the mobile onboarding does, so it counts
      // as onboarding. Stamped once, never reset — it is what stops the app
      // re-running the whole flow when they first sign in there, and it is now
      // also what decides whether the form itself is shown.
      onboardedAt: sql`coalesce(${students.onboardedAt}, now())`,
      updatedAt: new Date(),
    };
  }

  /**
   * Profile payload for the mobile app, in two parts:
   *  - `card`: BDE card display (filière/promotion, DOB, cotisation status + expiry).
   *  - `student`: editable personal info for the settings screen (+ read-only
   *    schoolEmail). Both null/empty when there is no linked student.
   */
  private async buildProfile(
    student: {
      id: string;
      firstName: string;
      lastName: string;
      filiereId: string | null;
      promotion: string | null;
      birthDate: string | null;
      schoolEmail: string | null;
      schoolEmailVerifiedAt: Date | null;
      personalEmail: string | null;
      accessGraceUntil: Date | null;
      phone: string | null;
      emergencyContactPhone: string | null;
      emergencyContactRelation: string | null;
    } | null,
  ) {
    if (!student) {
      return {
        card: {
          promotion: null,
          filiere: null,
          birthDate: null,
          isCotisant: false,
          cotisationExpiresAt: null,
        },
        student: null,
        access: {
          canInteract: false,
          schoolEmailVerifiedAt: null,
          graceUntil: null,
          pendingEmail: null,
        },
      };
    }

    const [filiere, cotisation, verification] = await Promise.all([
      // A soft-deleted filière throws NotFound; treat that as "no filière".
      student.filiereId
        ? this.filieres.findById(student.filiereId).catch(() => null)
        : Promise.resolve(null),
      // Validity is Article 60 of the statuts, not the mandate. See `cotisationValidUntil`.
      this.cotisants.cardStatus(student.id),
      this.schoolEmailVerification.statusFor(student.id),
    ]);
    const filiereDto = filiere
      ? { id: filiere.id, name: filiere.name, code: filiere.code, programType: filiere.programType }
      : null;

    return {
      card: {
        promotion: student.promotion,
        filiere: filiereDto,
        birthDate: student.birthDate,
        isCotisant: cotisation.isCotisant,
        cotisationExpiresAt: cotisation.expiresAt,
      },
      student: {
        firstName: student.firstName,
        lastName: student.lastName,
        schoolEmail: student.schoolEmail,
        personalEmail: student.personalEmail,
        phone: student.phone,
        birthDate: student.birthDate,
        promotion: student.promotion,
        filiere: filiereDto,
        emergencyContactPhone: student.emergencyContactPhone,
        emergencyContactRelation: student.emergencyContactRelation,
      },
      /**
       * Resolved server-side so the app never re-derives the rule. A client
       * that computed "verified OR still in grace" itself would drift the day
       * the rule changes, and the drift would show up as a student being told
       * they can register for an event and then getting a 403.
       */
      access: {
        canInteract: canStudentInteract(student),
        schoolEmailVerifiedAt: student.schoolEmailVerifiedAt?.toISOString() ?? null,
        graceUntil: student.accessGraceUntil?.toISOString() ?? null,
        pendingEmail: verification.pendingEmail,
      },
    };
  }

  @Post("link-code")
  @AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF)
  @ThrottleExpensive()
  @ApiOperation({ summary: "BDE member: mint a code to link this login to their student account" })
  async createLinkCode(@CurrentUser() user: AuthenticatedUser, @Req() req: Request) {
    if (user.isRoleAccount) {
      throw new ConflictException({
        code: "ROLE_ACCOUNT_NOT_LINKABLE",
        message: "Un compte de fonction ne peut pas être rattaché à une personne.",
      });
    }
    const { token } = await this.auth.api.generateOneTimeToken({
      headers: req.headers as unknown as Record<string, string>,
    });
    await this.audit.record({
      userId: user.sub,
      entityType: "student_identity",
      entityId: user.sub,
      action: "CREATE",
      changes: { linkCodeIssued: true },
    });
    return { code: token, expiresInMinutes: LINK_CODE_TTL_MINUTES };
  }

  @Post("link-confirm")
  @AllowStudents()
  @ThrottleExpensive()
  @ApiOperation({ summary: "Student: enter the code from the dashboard to link both accounts" })
  async confirmLink(@CurrentUser() user: AuthenticatedUser, @Body() dto: ConfirmLinkDto) {
    // Resolve the code to the login that minted it. A wrong or expired code
    // throws from better-auth; normalise it to one generic message so this is
    // not an oracle for guessing live codes.
    let issuer: { id: string; email: string };
    try {
      const result = await this.auth.api.verifyOneTimeToken({
        body: { token: dto.code.trim().toUpperCase() },
      });
      issuer = { id: result.user.id, email: result.user.email };
    } catch {
      throw new BadRequestException({
        code: "INVALID_LINK_CODE",
        message: "Ce code est invalide ou expiré. Génère-en un nouveau depuis le dashboard.",
      });
    }

    if (issuer.id === user.sub) {
      throw new BadRequestException({
        code: "SAME_ACCOUNT",
        message: "Ce code vient de ce compte. Génère-le depuis ton compte BDE.",
      });
    }

    const mine = await this.findLinkedStudent(user.sub);
    if (!mine) {
      throw new NotFoundException({
        code: "NO_STUDENT_PROFILE",
        message: "Aucun profil étudiant n'est lié à ce compte.",
      });
    }

    // If the BDE login already answers for somebody else, the two rows are a
    // duplicate of one person — which is a merge, not a link. Merging fuses
    // records, so it stays a BDI action rather than something a code triggers.
    const theirs = await this.findLinkedStudent(issuer.id);
    if (theirs && theirs.id !== mine.id) {
      throw new ConflictException({
        code: "LINK_NEEDS_MERGE",
        message:
          "Ce compte BDE est déjà rattaché à une autre fiche. Un membre du BDI doit fusionner les deux.",
        studentIds: [mine.id, theirs.id],
      });
    }

    await this.resolver.claim(mine.id, issuer.id, undefined, {
      kind: "STAFF",
      linkedVia: "SELF_SERVICE",
      linkedBy: user.sub,
    });

    // Record the BDE address on the fiche too, so linking by code leaves the
    // same record as filling in the onboarding form. Coalesced: an address
    // already set by hand wins over one inferred from the login.
    await this.db
      .update(students)
      .set({
        bdeEmail: sql`coalesce(${students.bdeEmail}, ${issuer.email.toLowerCase()})`,
        updatedAt: new Date(),
      })
      .where(eq(students.id, mine.id));

    return { studentId: mine.id, linkedEmail: issuer.email };
  }

  /**
   * Ask for a code proving a school mailbox.
   *
   * Exempt from the verification gate on purpose: a student whose grace has
   * expired is read-only precisely BECAUSE they have not proven an address, so
   * gating the only route that lets them fix that would be a closed loop.
   */
  @Post("school-email/request")
  @AllowStudents()
  @ThrottleExpensive()
  @ApiOperation({ summary: "Student: mail a 6-digit code to a school address" })
  async requestSchoolEmail(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: RequestSchoolEmailDto,
  ) {
    const student = await this.findLinkedStudent(user.sub);
    if (!student) {
      throw new NotFoundException({
        code: "NO_STUDENT_PROFILE",
        message: "Aucun profil étudiant n'est lié à ce compte.",
      });
    }
    const { email, expiresAt } = await this.schoolEmailVerification.request(student.id, dto.email);
    return { email, expiresAt: expiresAt.toISOString(), expiresInMinutes: CODE_TTL_MINUTES };
  }

  /** Enter the code. Same exemption, same reason. */
  @Post("school-email/confirm")
  @AllowStudents()
  @ThrottleExpensive()
  @ApiOperation({ summary: "Student: confirm the code and prove the school address" })
  async confirmSchoolEmail(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: ConfirmSchoolEmailDto,
  ) {
    const student = await this.findLinkedStudent(user.sub);
    if (!student) {
      throw new NotFoundException({
        code: "NO_STUDENT_PROFILE",
        message: "Aucun profil étudiant n'est lié à ce compte.",
      });
    }
    return this.schoolEmailVerification.confirm(student.id, dto.code);
  }

  /**
   * The person behind this login, resolved through `student_identities`.
   *
   * One human may sign in with several Authentik accounts — a student address
   * on mobile, a BDE address on the dashboard — and every one of them resolves
   * here to the same `students` row. Replaces the old pair of lookups (by
   * `students.user_id`, then by the `bde_email` string): matching on a typed
   * email is what let a staff login bind itself to someone else's record.
   *
   * The partial unique on `(user_id) WHERE revoked_at IS NULL` makes the
   * `limit(1)` deterministic.
   */
  private async findLinkedStudent(userId: string) {
    const [row] = await this.db
      .select({
        id: students.id,
        firstName: students.firstName,
        lastName: students.lastName,
        onboardedAt: students.onboardedAt,
        filiereId: students.filiereId,
        promotion: students.promotion,
        birthDate: students.birthDate,
        schoolEmail: students.schoolEmail,
        schoolEmailVerifiedAt: students.schoolEmailVerifiedAt,
        personalEmail: students.personalEmail,
        accessGraceUntil: students.accessGraceUntil,
        phone: students.phone,
        emergencyContactPhone: students.emergencyContactPhone,
        emergencyContactRelation: students.emergencyContactRelation,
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
}
