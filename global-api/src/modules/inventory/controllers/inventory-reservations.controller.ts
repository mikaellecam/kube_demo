import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { AllowStudents } from "@common/auth/decorators/allow-students.decorator";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { AuthGroup, type AuthenticatedUser } from "@common/auth/types";
import { Audit } from "@common/audit/audit.decorator";
import { InventoryAccessGuard } from "../guards/inventory-access.guard";
import { InventoryReservationsService } from "../services/inventory-reservations.service";
import {
  AvailabilityQueryDto,
  CloseReservationDto,
  CreateReservationDto,
  ReservationListQueryDto,
} from "../dto/inventory.dto";

const ENTITY = "inventory_reservation";

/**
 * Reservations of inventory stock (GENERAL-148). Same gate as the rest of the
 * inventory: reading needs BDE membership, reserving, closing and cancelling
 * need the person's `inventory` WRITE grant.
 */
@ApiTags("inventory")
@ApiBearerAuth()
@AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF, AuthGroup.STUDENTS)
@AllowStudents()
@UseGuards(InventoryAccessGuard)
@Controller("inventory/reservations")
export class InventoryReservationsController {
  constructor(private readonly reservations: InventoryReservationsService) {}

  // ── fixed segments first (the ParseUUIDPipe trap) ──

  @Get()
  @ApiOperation({ summary: "Open reservations (ACTIVE, default) or the recent history (ALL)" })
  list(@Query() query: ReservationListQueryDto) {
    return this.reservations.list(query.status);
  }

  @Get("availability")
  @ApiOperation({ summary: "Available quantity of every item over a date range" })
  availability(@Query() query: AvailabilityQueryDto) {
    return this.reservations.availability(new Date(query.startsAt), new Date(query.endsAt));
  }

  @Post()
  @Audit({ entityType: ENTITY })
  @ApiOperation({ summary: "Reserve items over a date range; refused when stock is short" })
  create(@Body() dto: CreateReservationDto, @CurrentUser() user: AuthenticatedUser) {
    return this.reservations.create(dto, user.sub);
  }

  // ── parameterized last ──

  @Get(":id")
  @ApiOperation({ summary: "One reservation" })
  findOne(@Param("id", ParseUUIDPipe) id: string) {
    return this.reservations.findOne(id);
  }

  @Post(":id/close")
  @Audit({ entityType: ENTITY, idFrom: "param" })
  @ApiOperation({ summary: "Close with what was used per line; used units leave the stock" })
  close(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: CloseReservationDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.reservations.close(id, dto, user.sub);
  }

  @Post(":id/cancel")
  @Audit({ entityType: ENTITY, idFrom: "param" })
  @ApiOperation({ summary: "Cancel: release the lock, stock untouched" })
  cancel(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.reservations.cancel(id, user.sub);
  }
}
