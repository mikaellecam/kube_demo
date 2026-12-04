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
} from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { AuthGroup, type AuthenticatedUser } from "@common/auth/types";
import { EventVendorDealsService } from "../services/event-vendor-deals.service";
import { CreateVendorDealDto, UpdateVendorDealDto } from "../dto/event-vendor.dto";

/**
 * The vendors engaged on a project (GENERAL-171). Same gate as the project;
 * restricted deals are narrowed further in the service on every route. No
 * `@Audit`: the service writes the feed itself.
 */
@ApiTags("events")
@ApiBearerAuth()
@Controller("event-projects/:projectId/vendor-deals")
@AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF)
export class EventVendorDealsController {
  constructor(private readonly deals: EventVendorDealsService) {}

  @Get()
  @ApiOperation({
    summary: "The project's deals the caller may see, and whether they see restricted ones",
  })
  list(
    @Param("projectId", ParseUUIDPipe) projectId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.deals.list(projectId, user);
  }

  @Get("trash")
  @ApiOperation({ summary: "The project's deleted deals the caller may see" })
  trash(
    @Param("projectId", ParseUUIDPipe) projectId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.deals.trash(projectId, user);
  }

  @Post()
  @ApiOperation({ summary: "Engage a vendor on the project" })
  create(
    @Param("projectId", ParseUUIDPipe) projectId: string,
    @Body() dto: CreateVendorDealDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.deals.create(projectId, dto, user);
  }

  @Patch(":dealId")
  @ApiOperation({ summary: "Edit a deal: status, amounts, contract, restriction" })
  update(
    @Param("projectId", ParseUUIDPipe) projectId: string,
    @Param("dealId", ParseUUIDPipe) dealId: string,
    @Body() dto: UpdateVendorDealDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.deals.update(projectId, dealId, dto, user);
  }

  @Delete(":dealId")
  @HttpCode(204)
  @ApiOperation({ summary: "Delete a deal (soft, restorable)" })
  remove(
    @Param("projectId", ParseUUIDPipe) projectId: string,
    @Param("dealId", ParseUUIDPipe) dealId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.deals.remove(projectId, dealId, user);
  }

  @Post(":dealId/restore")
  @ApiOperation({ summary: "Bring a deleted deal back" })
  restore(
    @Param("projectId", ParseUUIDPipe) projectId: string,
    @Param("dealId", ParseUUIDPipe) dealId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.deals.restore(projectId, dealId, user);
  }
}
