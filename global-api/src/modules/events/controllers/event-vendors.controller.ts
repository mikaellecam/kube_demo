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
import { Audit } from "@common/audit/audit.decorator";
import { EventVendorsService } from "../services/event-vendors.service";
import { EventVendorDealsService } from "../services/event-vendor-deals.service";
import { CreateVendorDto, UpdateVendorDto } from "../dto/event-vendor.dto";

const ENTITY = "event_vendor";

/** The shared vendor directory (GENERAL-171), edited by every BDE member; same gate as projects. */
@ApiTags("events")
@ApiBearerAuth()
@Controller("event-vendors")
@AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF)
export class EventVendorsController {
  constructor(
    private readonly vendors: EventVendorsService,
    private readonly deals: EventVendorDealsService,
  ) {}

  // ── Fixed segments first (route-ordering rule) ─────────────────────────────

  @Get()
  @ApiOperation({ summary: "Every live vendor, by name, with how many deals they have" })
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.vendors.list(user);
  }

  @Get("categories")
  @ApiOperation({ summary: "Vendor categories already used, for suggestions" })
  categories() {
    return this.vendors.categories();
  }

  @Post()
  @Audit({ entityType: ENTITY })
  @ApiOperation({ summary: "Add a vendor to the directory" })
  create(@Body() dto: CreateVendorDto, @CurrentUser() user: AuthenticatedUser) {
    return this.vendors.create(dto, user);
  }

  // ── Parameterized ──────────────────────────────────────────────────────────

  @Get(":id")
  @ApiOperation({ summary: "A vendor and their deals across projects the caller may see" })
  async findOne(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    const [vendor, history] = await Promise.all([
      this.vendors.findOne(id, user),
      this.deals.historyForVendor(id, user),
    ]);
    return { ...vendor, history };
  }

  @Patch(":id")
  @Audit({ entityType: ENTITY, idFrom: "param" })
  @ApiOperation({ summary: "Edit a vendor" })
  update(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: UpdateVendorDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.vendors.update(id, dto, user);
  }

  @Delete(":id")
  @HttpCode(204)
  @Audit({ entityType: ENTITY, idFrom: "param" })
  @ApiOperation({ summary: "Delete a vendor; deals that name them keep them" })
  remove(@Param("id", ParseUUIDPipe) id: string) {
    return this.vendors.remove(id);
  }
}
