import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Param,
  Post,
  Put,
  Query,
  UploadedFile,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { IMAGE_UPLOAD_LIMITS } from "@common/files/upload-limits";
import { ApiBearerAuth, ApiConsumes, ApiOperation, ApiTags } from "@nestjs/swagger";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { AllowWhileCharterBlocked } from "@common/auth/decorators/allow-while-charter-blocked.decorator";
import {
  AuthGroup,
  effectiveOrgId,
  hasFullAccess,
  type AuthenticatedUser,
} from "@common/auth/types";
import { Audit } from "@common/audit/audit.decorator";
import { AppSubmissionsService } from "../services/app-submissions.service";
import { AcDetailPayloadDto, AcProfilePayloadDto } from "../dto/app-submission.dto";
import type { AppSubmissionKind } from "../dto/app-submission.dto";
import { ThrottleUpload } from "@common/throttler/throttling";
import { AcModule } from "@common/auth/decorators/ac-module.decorator";

/**
 * Which org an authoring request targets: an AC_ACCOUNT is hard-scoped to its
 * own org; a non-impersonating BDI may target any org via ?orgId=. A BDI
 * impersonating an A&C is resolved AS that A&C (group AC_ACCOUNT) and authors
 * that org directly. Mirrors the rosters scoping.
 */
function resolveAuthoringOrg(user: AuthenticatedUser, requestedOrgId?: string): string {
  const effective = effectiveOrgId(user);
  // The bureau full-access tier takes this branch too: it is BDE_STAFF with no
  // bound org, so `effective` is null and it must name the org with ?orgId=,
  // exactly like a non-impersonating BDI. Kept AHEAD of the AC_ACCOUNT branch so
  // an impersonated A&C still falls through to its own hard scoping.
  if (hasFullAccess(user)) {
    if (effective) return effective;
    if (!requestedOrgId) throw new BadRequestException("BDI doit préciser ?orgId=…");
    return requestedOrgId;
  }
  if (user.group === AuthGroup.AC_ACCOUNT) {
    if (!effective) {
      throw new ForbiddenException("Votre compte de service n'a pas d'organisation associée");
    }
    if (requestedOrgId && requestedOrgId !== effective) {
      throw new ForbiddenException("Un compte A&C ne peut gérer que sa propre organisation");
    }
    return effective;
  }
  throw new ForbiddenException("Réservé aux comptes BDI et A&C");
}

/** Editor section → submission kind. */
function sectionToKind(section: string): AppSubmissionKind {
  if (section === "card") return "AC_PROFILE";
  if (section === "detail") return "AC_DETAIL";
  throw new BadRequestException("Section inconnue (card | detail).");
}

/**
 * A&C authoring of its mobile fiche — two sections, each its own draft → submit
 * → validate lifecycle: the **card** (AC_PROFILE: logo + short description, shown
 * in the Assos & Clubs list) and the **detail** page (AC_DETAIL: carousel images
 * + body text). Own-org scoped; BDI may target any org via ?orgId=.
 */
@ApiTags("application")
@ApiBearerAuth()
@Controller("application/fiche")
@AllowGroups(AuthGroup.BDI, AuthGroup.AC_ACCOUNT)
@AcModule("application")
export class FicheController {
  constructor(private readonly submissions: AppSubmissionsService) {}

  @Get("mine")
  @ApiOperation({ summary: "Fiche state (card + detail): live, working draft, last rejection" })
  mine(@Query("orgId") orgId: string | undefined, @CurrentUser() user: AuthenticatedUser) {
    return this.submissions.getFicheState(resolveAuthoringOrg(user, orgId));
  }

  @Put("card")
  @Audit({ entityType: "app_submission" })
  @ApiOperation({ summary: "Save the working card draft (logo + short description)" })
  saveCard(
    @Query("orgId") orgId: string | undefined,
    @Body() dto: AcProfilePayloadDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.submissions.saveDraft(
      resolveAuthoringOrg(user, orgId),
      "AC_PROFILE",
      {
        logoUrl: dto.logoUrl ?? null,
        shortDescription: dto.shortDescription ?? null,
        links: dto.links ?? [],
      },
      user.sub,
    );
  }

  @Put("detail")
  @Audit({ entityType: "app_submission" })
  @ApiOperation({ summary: "Save the working detail draft (carousel images + body text)" })
  saveDetail(
    @Query("orgId") orgId: string | undefined,
    @Body() dto: AcDetailPayloadDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.submissions.saveDraft(
      resolveAuthoringOrg(user, orgId),
      "AC_DETAIL",
      { images: dto.images ?? [], mainText: dto.mainText ?? "", coverUrl: dto.coverUrl ?? null },
      user.sub,
    );
  }

  @Post(":section/submit")
  @Audit({ entityType: "app_submission" })
  @ApiOperation({
    summary: "Publish a section (card | detail), no BDE validation since GENERAL-110",
  })
  submit(
    @Param("section") section: string,
    @Query("orgId") orgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    // GENERAL-110: was `this.submissions.submit` (→ PENDING, BDE queue). Swap back to restore review.
    return this.submissions.publish(
      resolveAuthoringOrg(user, orgId),
      sectionToKind(section),
      user.sub,
    );
  }

  @Post(":section/withdraw")
  @AllowWhileCharterBlocked()
  @Audit({ entityType: "app_submission" })
  @ApiOperation({ summary: "Withdraw a pending section (card | detail) back to draft" })
  withdraw(
    @Param("section") section: string,
    @Query("orgId") orgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.submissions.withdraw(resolveAuthoringOrg(user, orgId), sectionToKind(section));
  }

  @Post("image")
  @ThrottleUpload()
  @UseInterceptors(FileInterceptor("file", { limits: IMAGE_UPLOAD_LIMITS }))
  @ApiConsumes("multipart/form-data")
  @ApiOperation({ summary: "Upload an image (logo or carousel); returns its URL" })
  uploadImage(@UploadedFile() file: Express.Multer.File) {
    return this.submissions.uploadAcImage(file);
  }
}
