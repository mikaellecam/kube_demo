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
  Query,
} from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { RequireGrant } from "@common/auth/decorators/grant.decorator";
import { AuthGroup, GrantLevel, type AuthenticatedUser } from "@common/auth/types";
import { Audit } from "@common/audit/audit.decorator";
import { CotisantsService } from "../services/cotisants.service";
import {
  CotisantQueryDto,
  CreateCotisantDto,
  UpdateCotisantDto,
  RecordDoublonDto,
  TransferCotisationDto,
  UpdateCotisationDateDto,
  UpgradeCotisationDto,
} from "../dto/cotisant.dto";

/**
 * The cotisant register — BDI + BDE staff, with NO module grant on the reads or
 * on the create.
 *
 * That is deliberate and it is the one place in the API where a grant-less BDE
 * account writes a shared row about a third party. The reason is the permanence:
 * the cotisation stand is held by whoever is free that hour, and a register that
 * needed a hand-issued grant would have to be provisioned to essentially the whole
 * bureau one login at a time — and re-provisioned after every passation, since
 * `POST /api/permissions/reset` clears the table. A `cotisations` module key
 * existed for exactly that plan and has been dropped: it gated nothing, and
 * "everyone anyway" is the honest description of who holds the stand.
 *
 * What bounds it instead:
 * - `@AllowGroups(BDI, BDE_STAFF)` keeps students and A&C service accounts out
 *   entirely (an A&C bypasses the GrantGuard, so groups are the only real gate
 *   for them — see grant.guard.ts).
 * - Every write is audited with the acting login, and `recordedBy` is stamped on
 *   the row itself, so a cotisation always names who took the money.
 * - The amount is stamped server-side from `app_settings`; the DTO carries no
 *   override, so a recorder cannot put an arbitrary sum into the compta line.
 * - The stand can create a student only as a ghost fiche for somebody with no
 *   account yet: no email, no name match, so it can never land on or reveal an
 *   existing record (see CotisantsService.resolveStudentForCreate). A BDI
 *   merges it with the account from the duplicates queue.
 * - Undoing follows recording, but the LEDGER draws the line rather than the
 *   group: `archive` is open to any BDE account while the day's compta batch is
 *   still open, and falls back to the bureau tier or the treasurer once that
 *   batch has been verified or reconciled, because the reversal then posts a
 *   compensating expense into signed-off accounts. The rule is
 *   `canUnwindCotisation` and it is enforced in the service, where the batch is
 *   in scope, not by a decorator here.
 * - PATCH carries no route override either, because it no longer restates
 *   money: `UpdateCotisantDto` is `notes` and nothing else. Correcting a wrong
 *   method, type or year is archive-then-re-record, the only path the batch
 *   model handles correctly. See the doc block on CotisantsService.update.
 * - The payment DATE is the exception: `PATCH :id/date` moves the row between
 *   daily compta lines in place, behind `treasury` WRITE.
 */
@ApiTags("cotisants")
@ApiBearerAuth()
@Controller("cotisants")
@AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF)
export class CotisantsController {
  constructor(private readonly cotisants: CotisantsService) {}

  @Get("years")
  @ApiOperation({ summary: "Distinct school years that have cotisations (any BDE account)" })
  years() {
    return this.cotisants.distinctYears();
  }

  @Get()
  @ApiOperation({ summary: "Paginated cotisant register (any BDE account)" })
  list(@Query() query: CotisantQueryDto) {
    return this.cotisants.list(query);
  }

  @Get(":id")
  @ApiOperation({ summary: "One cotisation (any BDE account)" })
  findOne(@Param("id", ParseUUIDPipe) id: string) {
    return this.cotisants.findById(id);
  }

  @Post()
  @Audit({ entityType: "cotisant" })
  @ApiOperation({
    summary:
      "Record a cotisation (any BDE account, the permanence stand). No studentId = create a ghost fiche.",
  })
  create(@Body() dto: CreateCotisantDto, @CurrentUser() actor: AuthenticatedUser) {
    return this.cotisants.create(dto, actor);
  }

  @Patch(":id")
  @Audit({ entityType: "cotisant", idFrom: "param" })
  @ApiOperation({ summary: "Annotate a cotisation, notes only (any BDE account)" })
  update(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: UpdateCotisantDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.cotisants.update(id, dto, user.sub);
  }

  /**
   * The one grant-gated route in the register: moving a payment's date moves it
   * between compta lines, which is the treasurer's call, not the stand's.
   * `GrantGuard` admits BDI and the bureau tier through its bypass; the class
   * `@AllowGroups` still keeps A&C accounts out, since they bypass the grant.
   */
  @Patch(":id/date")
  @RequireGrant("treasury", GrantLevel.WRITE)
  @Audit({ entityType: "cotisant", idFrom: "param" })
  @ApiOperation({
    summary: "Move a cotisation to its real payment day (treasury WRITE, open batch only)",
  })
  updateDate(@Param("id", ParseUUIDPipe) id: string, @Body() dto: UpdateCotisationDateDto) {
    return this.cotisants.updatePaidDate(id, dto.paidOn);
  }

  /**
   * A demi topped up to full. Open to the stand like recording one, since it is
   * the same counter payment; a stated day is the treasurer's, checked in the
   * service exactly as on create.
   */
  @Post(":id/upgrade")
  @Audit({ entityType: "cotisant", action: "UPDATE", idFrom: "param" })
  @ApiOperation({
    summary:
      "Top a demi cotisation up to full, paying another demi into that day's compta line (any BDE account; a stated day is treasury WRITE)",
  })
  upgrade(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: UpgradeCotisationDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.cotisants.upgrade(id, dto, actor);
  }

  /**
   * A second payment for a cotisation the person already holds (GENERAL-141).
   * Open to the stand like recording one, since it is the same counter payment;
   * a stated day is the treasurer's, checked in the service as on create.
   */
  @Post(":id/payments")
  @Audit({ entityType: "cotisant", action: "UPDATE", idFrom: "param" })
  @ApiOperation({
    summary:
      "Record a double payment on an existing cotisation, into that day's compta line (any BDE account; a stated day is treasury WRITE)",
  })
  recordDoublon(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: RecordDoublonDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.cotisants.recordDoublon(id, dto, actor);
  }

  /**
   * Moves this cotisation's payment onto another one as a double payment, for
   * the "NON DEFINI n" fiches. It reattributes money in lines the treasurer may
   * have signed off, so it is theirs, like the date move.
   */
  @Post(":id/transfer")
  @RequireGrant("treasury", GrantLevel.WRITE)
  @Audit({ entityType: "cotisant", action: "UPDATE", idFrom: "param" })
  @ApiOperation({
    summary:
      "Move this cotisation's payment onto another cotisation as a double payment, leaving its compta line untouched (treasury WRITE)",
  })
  transfer(@Param("id", ParseUUIDPipe) id: string, @Body() dto: TransferCotisationDto) {
    return this.cotisants.transferAsDoublon(id, dto);
  }

  @Delete(":id")
  @HttpCode(204)
  @Audit({ entityType: "cotisant", action: "DELETE", idFrom: "param" })
  @ApiOperation({
    summary:
      "Archive a cotisation, reversing it in the ledger. Any BDE account while the batch is open, bureau or treasurer once it is settled.",
  })
  async archive(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() actor: AuthenticatedUser) {
    await this.cotisants.archive(id, actor);
  }
}
