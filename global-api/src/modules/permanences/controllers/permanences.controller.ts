import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UploadedFile,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { ApiBearerAuth, ApiConsumes, ApiOperation, ApiTags } from "@nestjs/swagger";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { AuthGroup, type AuthenticatedUser } from "@common/auth/types";
import { Audit } from "@common/audit/audit.decorator";
// Reused rather than cloned: the TD list constant is the same 2 MB single
// spreadsheet, sized for the same reason (a few hundred rows of names).
import { SPREADSHEET_IMPORT_UPLOAD_LIMITS } from "@common/files/upload-limits";
import { ThrottleUpload } from "@common/throttler/throttling";
import { PermanencesService } from "../services/permanences.service";
import {
  AddParticipantDto,
  CommitParticipantImportDto,
  ParticipantMappingDto,
  RecordPaymentDto,
  UpdateParticipantDto,
} from "../dto/permanence.dto";

/**
 * Encaissements at an event permanence, BDI + BDE staff, with NO module grant.
 *
 * Same call as the cotisant register next door, for the same reason: the stand
 * is held by whoever is free that hour, so a hand-issued grant would have to go
 * to essentially the whole bureau one login at a time and be re-issued after
 * every passation, since `POST /api/permissions/reset` clears the table. The
 * `cotisations` key that existed for exactly that plan was dropped, and
 * `grant-coverage.spec.ts` pins it as dropped.
 *
 * What bounds it instead:
 * - `@AllowGroups(BDI, BDE_STAFF)` keeps students and A&C service accounts out
 *   entirely. This is not decoration: `GroupsGuard` FAILS OPEN for a controller
 *   declaring no groups, and an A&C bypasses `GrantGuard` outright, so losing
 *   this one line would hand every club's service account the whole money
 *   surface. Nothing else here would notice, which is why
 *   `grant-coverage.spec.ts` asserts on the decorator itself.
 * - Every write is audited with the acting login, and `recordedBy` is stamped on
 *   the payment row, so an encaissement always names who took the money.
 * - **This module creates no students.** An imported line is a name, a surname
 *   and a promo; attaching it to a real record is a separate, deliberate PATCH.
 *   Bulk student creation is what makes `cotisation-import.controller.ts`
 *   `@BdiOnly()`, and a stand surface cannot be that.
 * - Nothing reaches compta détaillée from here. The treasurer imports a closed
 *   session from the treasury module, behind `treasury` WRITE, and sees every
 *   line first. That review is what licenses the amount override, which the
 *   cotisant register deliberately refuses to offer.
 * - Undoing follows the LEDGER rather than the group: `canReopenPermanenceSession`
 *   is open to any BDE account while the session is still the stand's, and falls
 *   back to the bureau tier or the treasurer once the money is in the accounts.
 *   Enforced in the service, where the session is in scope, not by a decorator.
 */
@ApiTags("permanences")
@ApiBearerAuth()
@Controller("permanences")
@AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF)
export class PermanencesController {
  constructor(private readonly permanences: PermanencesService) {}

  // ── Fixed segments first (route-ordering rule) ──────────────────────────

  @Get()
  @ApiOperation({ summary: "Events that have a permanence, with their collection totals" })
  listEvents() {
    return this.permanences.listEvents();
  }

  @Delete("payments/:id")
  @ApiOperation({ summary: "Void a payment, freeing the participant to pay again" })
  @HttpCode(204)
  @Audit({ entityType: "permanence_payment", action: "DELETE", idFrom: "param" })
  async voidPayment(
    @Param("id", ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthenticatedUser,
  ): Promise<void> {
    await this.permanences.voidPayment(id, actor);
  }

  @Post("sessions/:id/close")
  @ApiOperation({ summary: "Close the open permanence by hand" })
  @Audit({ entityType: "permanence_session", action: "UPDATE", idFrom: "param" })
  closeSession(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.permanences.closeSession(id, user);
  }

  @Post("sessions/:id/reopen")
  @ApiOperation({ summary: "Reopen a closed permanence so a payment can be corrected" })
  @Audit({ entityType: "permanence_session", action: "UPDATE", idFrom: "param" })
  reopenSession(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() actor: AuthenticatedUser) {
    return this.permanences.reopenSession(id, actor);
  }

  // ── Parameterized segments last ─────────────────────────────────────────

  @Get(":eventId")
  @ApiOperation({ summary: "The stand's working list: participants, payments and sessions" })
  async detail(@Param("eventId", ParseUUIDPipe) eventId: string) {
    const [event, participants, sessions] = await Promise.all([
      this.permanences.eventHeader(eventId),
      this.permanences.listParticipants(eventId),
      this.permanences.listSessions(eventId),
    ]);
    return { event, participants, sessions };
  }

  @Post(":eventId/import/preview")
  @ThrottleUpload()
  @UseInterceptors(FileInterceptor("file", { limits: SPREADSHEET_IMPORT_UPLOAD_LIMITS }))
  @ApiConsumes("multipart/form-data")
  @HttpCode(200)
  @ApiOperation({
    summary:
      "Inspect an accepted-list upload: sheets, headers, a suggested mapping and the rows it would create. Stores nothing.",
  })
  previewImport(
    @Param("eventId", ParseUUIDPipe) eventId: string,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body() dto: ParticipantMappingDto,
  ) {
    return this.permanences.previewImport(eventId, file, dto);
  }

  @Post(":eventId/import")
  @ThrottleUpload()
  @UseInterceptors(FileInterceptor("file", { limits: SPREADSHEET_IMPORT_UPLOAD_LIMITS }))
  @ApiConsumes("multipart/form-data")
  @ApiOperation({ summary: "Create the participants from the sheet. Creates no student." })
  @Audit({ entityType: "permanence_import", idFrom: "param", paramName: "eventId" })
  commitImport(
    @Param("eventId", ParseUUIDPipe) eventId: string,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body() dto: CommitParticipantImportDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.permanences.commitImport(eventId, file, dto, user);
  }

  @Post(":eventId/participants")
  @ApiOperation({ summary: "Add somebody who was not on the imported sheet" })
  @Audit({ entityType: "permanence_participant" })
  addParticipant(
    @Param("eventId", ParseUUIDPipe) eventId: string,
    @Body() dto: AddParticipantDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.permanences.addParticipant(eventId, dto, user);
  }

  @Patch(":eventId/participants/:id")
  @ApiOperation({ summary: "Correct a participant line, or attach it to a student record" })
  @Audit({ entityType: "permanence_participant", idFrom: "param", paramName: "id" })
  updateParticipant(
    @Param("eventId", ParseUUIDPipe) eventId: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: UpdateParticipantDto,
  ) {
    return this.permanences.updateParticipant(eventId, id, dto);
  }

  @Post(":eventId/payments")
  @ApiOperation({ summary: "Record a student paying for their spot" })
  @Audit({ entityType: "permanence_payment" })
  recordPayment(
    @Param("eventId", ParseUUIDPipe) eventId: string,
    @Body() dto: RecordPaymentDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.permanences.recordPayment(eventId, dto, user);
  }
}
