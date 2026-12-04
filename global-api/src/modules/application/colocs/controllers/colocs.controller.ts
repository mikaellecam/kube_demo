import {
  Body,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  UploadedFile,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { ApiBearerAuth, ApiConsumes, ApiOperation, ApiTags } from "@nestjs/swagger";
import { AllowStudents } from "@common/auth/decorators/allow-students.decorator";
import { RequireVerifiedStudent } from "@common/auth/decorators/require-verified-student.decorator";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import type { AuthenticatedUser } from "@common/auth/types";
import { Audit } from "@common/audit/audit.decorator";
import { IMAGE_UPLOAD_LIMITS } from "@common/files/upload-limits";
import { ThrottleDirectory, ThrottleUpload } from "@common/throttler/throttling";
import { StudentsService } from "@modules/students/services/students.service";
import { ColocsService } from "../services/colocs.service";
import { ColocOffersService } from "../services/coloc-offers.service";
import { ColocTransfersService } from "../services/coloc-transfers.service";
import {
  ColocContentDto,
  ColocOfferInputDto,
  ColocTransferRequestDto,
  GeocodeQueryDto,
  SetColocVisibilityDto,
} from "../dto/coloc.dto";

/**
 * Colocs in the mobile app (GENERAL-140): the list every student browses, and
 * the owner's own coloc, which they request, edit, show on the map or close.
 * Requests go to the BDE validation queue (colocs-admin.controller.ts).
 */
@ApiTags("application")
@ApiBearerAuth()
@Controller("application/colocs")
export class ColocsController {
  constructor(
    private readonly colocs: ColocsService,
    private readonly offers: ColocOffersService,
    private readonly transfers: ColocTransfersService,
    private readonly students: StudentsService,
  ) {}

  private async studentId(user: AuthenticatedUser): Promise<string> {
    const id = await this.students.findIdByAuthUser(user.sub);
    if (!id) {
      throw new NotFoundException({
        code: "NO_STUDENT_PROFILE",
        message: "Aucun profil étudiant n'est lié à ce compte.",
      });
    }
    return id;
  }

  // ── fixed segments first (the ParseUUIDPipe trap) ──

  @Get()
  @AllowStudents()
  @ApiOperation({ summary: "Approved colocs (address only when the owner shows it)" })
  list() {
    return this.colocs.listPublic();
  }

  @Get("mine")
  @AllowStudents()
  @ApiOperation({ summary: "My coloc, my request in validation, my last refusal" })
  async mine(@CurrentUser() user: AuthenticatedUser) {
    const id = await this.students.findIdByAuthUser(user.sub);
    if (!id) return { coloc: null, pending: null, lastRejection: null };
    return this.colocs.mine(id);
  }

  @Put("mine/request")
  @RequireVerifiedStudent()
  @AllowStudents()
  @Audit({ entityType: "coloc_revision" })
  @ApiOperation({ summary: "Send my coloc (creation or edit) for BDE validation" })
  async submit(@Body() dto: ColocContentDto, @CurrentUser() user: AuthenticatedUser) {
    return this.colocs.submit(await this.studentId(user), dto);
  }

  @Delete("mine/request")
  @AllowStudents()
  @Audit({ entityType: "coloc_revision" })
  @ApiOperation({ summary: "Withdraw my request in validation" })
  async withdraw(@CurrentUser() user: AuthenticatedUser) {
    return this.colocs.withdraw(await this.studentId(user));
  }

  @Patch("mine/visibility")
  @AllowStudents()
  @ApiOperation({ summary: "Show or hide my coloc's pin and address" })
  async setVisibility(@Body() dto: SetColocVisibilityDto, @CurrentUser() user: AuthenticatedUser) {
    return this.colocs.setVisibility(await this.studentId(user), dto.showOnMap);
  }

  @Delete("mine")
  @AllowStudents()
  @Audit({ entityType: "coloc" })
  @ApiOperation({ summary: "Close my coloc" })
  async deleteMine(@CurrentUser() user: AuthenticatedUser) {
    return this.colocs.deleteMine(await this.studentId(user));
  }

  // ── offers (GENERAL-142): structured, so live without validation ──

  @Put("mine/offer")
  @RequireVerifiedStudent()
  @AllowStudents()
  @ApiOperation({ summary: "Publish or edit my coloc's offer (n places from a date)" })
  async upsertOffer(@Body() dto: ColocOfferInputDto, @CurrentUser() user: AuthenticatedUser) {
    const studentId = await this.studentId(user);
    await this.offers.upsert(await this.colocs.requireOwnedColocId(studentId), dto, user.sub);
    return this.colocs.mine(studentId);
  }

  @Delete("mine/offer")
  @AllowStudents()
  @ApiOperation({ summary: "Close my coloc's offer" })
  async closeOffer(@CurrentUser() user: AuthenticatedUser) {
    const studentId = await this.studentId(user);
    await this.offers.close(await this.colocs.requireOwnedColocId(studentId), user.sub);
    return this.colocs.mine(studentId);
  }

  // ── ownership transfer (GENERAL-143) ──

  @Post("mine/transfer")
  @AllowStudents()
  // A typeahead budget, so fixing a typo is never refused. What it can reveal is
  // only whether an address has an account (never whose), and every success
  // sends an email, which the per-coloc daily cap bounds.
  @ThrottleDirectory()
  @Audit({ entityType: "coloc_transfer" })
  @ApiOperation({ summary: "Ask another student, by email, to take my coloc over" })
  async requestTransfer(
    @Body() dto: ColocTransferRequestDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.transfers.request(await this.studentId(user), dto.email);
  }

  @Delete("mine/transfer")
  @AllowStudents()
  @Audit({ entityType: "coloc_transfer" })
  @ApiOperation({ summary: "Cancel my coloc's pending transfer" })
  async cancelTransfer(@CurrentUser() user: AuthenticatedUser) {
    return this.transfers.cancel(await this.studentId(user));
  }

  @Post("transfers/:id/accept")
  @RequireVerifiedStudent()
  @AllowStudents()
  @Audit({ entityType: "coloc_transfer", idFrom: "param" })
  @ApiOperation({ summary: "Take over a coloc someone wants to hand me" })
  async acceptTransfer(
    @Param("id", ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.transfers.accept(id, await this.studentId(user));
  }

  @Post("transfers/:id/refuse")
  @AllowStudents()
  @Audit({ entityType: "coloc_transfer", idFrom: "param" })
  @ApiOperation({ summary: "Refuse a coloc someone wants to hand me" })
  async refuseTransfer(
    @Param("id", ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.transfers.refuse(id, await this.studentId(user));
  }

  @Post("logo")
  @RequireVerifiedStudent()
  @AllowStudents()
  @ThrottleUpload()
  @UseInterceptors(FileInterceptor("file", { limits: IMAGE_UPLOAD_LIMITS }))
  @ApiConsumes("multipart/form-data")
  @ApiOperation({ summary: "Upload a coloc logo; returns its URL (reviewed with the request)" })
  uploadLogo(@UploadedFile() file: Express.Multer.File) {
    return this.colocs.uploadLogo(file);
  }

  @Get("geocode")
  @AllowStudents()
  // A typeahead budget: a few calls per address typed, nowhere near a scrape.
  @ThrottleDirectory()
  @ApiOperation({ summary: "Address suggestions inside the map area" })
  geocode(@Query() query: GeocodeQueryDto) {
    return this.colocs.geocode(query.q);
  }

  // ── parameterized last ──

  @Get(":id")
  @AllowStudents()
  @ApiOperation({ summary: "One approved coloc" })
  findOne(@Param("id", ParseUUIDPipe) id: string) {
    return this.colocs.findPublic(id);
  }
}
