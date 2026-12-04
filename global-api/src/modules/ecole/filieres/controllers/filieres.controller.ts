import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { AuthGroup } from "@common/auth/types";
import { Audit } from "@common/audit/audit.decorator";
import { FilieresService } from "../services/filieres.service";
import { CreateFiliereDto, FiliereQueryDto, UpdateFiliereDto } from "../dto/filiere.dto";

@ApiTags("ecole / filieres")
@ApiBearerAuth()
@Controller("ecole/filieres")
// Writes are BDI-only (class default). Reads are reference data needed across
// the dashboard (roster, cotisants, students…) — opened per-method below so an
// A&C account (incl. an impersonating BDI) can render member filière labels.
@AllowGroups(AuthGroup.BDI)
export class FilieresController {
  constructor(private readonly filieres: FilieresService) {}

  @Get()
  @AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF, AuthGroup.AC_ACCOUNT)
  @ApiOperation({ summary: "List filières (any dashboard account)" })
  list(@Query() query: FiliereQueryDto) {
    return this.filieres.list(query);
  }

  @Get(":id")
  @AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF, AuthGroup.AC_ACCOUNT)
  @ApiOperation({ summary: "Get one filière by id (any dashboard account)" })
  findOne(@Param("id", ParseUUIDPipe) id: string) {
    return this.filieres.findById(id);
  }

  @Post()
  @Audit({ entityType: "filiere" })
  @ApiOperation({ summary: "Create a filière (BDI only)" })
  create(@Body() dto: CreateFiliereDto) {
    return this.filieres.create(dto);
  }

  @Patch(":id")
  @Audit({ entityType: "filiere", idFrom: "param" })
  @ApiOperation({ summary: "Update a filière (BDI only)" })
  update(@Param("id", ParseUUIDPipe) id: string, @Body() dto: UpdateFiliereDto) {
    return this.filieres.update(id, dto);
  }

  @Post(":id/archive")
  @Audit({ entityType: "filiere", action: "UPDATE", idFrom: "param" })
  @ApiOperation({ summary: "Archive a filière (hides it from new assignments)" })
  archive(@Param("id", ParseUUIDPipe) id: string) {
    return this.filieres.archive(id);
  }

  @Post(":id/restore")
  @Audit({ entityType: "filiere", action: "UPDATE", idFrom: "param" })
  @ApiOperation({ summary: "Restore a previously archived filière" })
  restore(@Param("id", ParseUUIDPipe) id: string) {
    return this.filieres.restore(id);
  }
}
