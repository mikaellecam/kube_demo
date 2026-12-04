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
import { AuthGroup } from "@common/auth/types";
import { Audit } from "@common/audit/audit.decorator";
import { BdeRolesService } from "../services/bde-roles.service";
import { CreateBdeRoleDto, UpdateBdeRoleDto } from "../dto/bde-role.dto";

@ApiTags("bde")
@ApiBearerAuth()
@Controller("bde/roles")
@AllowGroups(AuthGroup.BDI)
export class BdeRolesController {
  constructor(private readonly roles: BdeRolesService) {}

  @Get()
  @ApiOperation({ summary: "List all BDE roles" })
  list() {
    return this.roles.list();
  }

  @Post()
  @Audit({ entityType: "bde_role" })
  @ApiOperation({ summary: "Create a BDE role" })
  create(@Body() dto: CreateBdeRoleDto) {
    return this.roles.create(dto);
  }

  @Patch(":id")
  @Audit({ entityType: "bde_role", idFrom: "param" })
  @ApiOperation({ summary: "Update a BDE role" })
  update(@Param("id", ParseUUIDPipe) id: string, @Body() dto: UpdateBdeRoleDto) {
    return this.roles.update(id, dto);
  }

  @Delete(":id")
  @HttpCode(204)
  @Audit({ entityType: "bde_role", action: "DELETE", idFrom: "param" })
  @ApiOperation({ summary: "Delete a BDE role (nullifies role on existing members)" })
  async remove(@Param("id", ParseUUIDPipe) id: string) {
    await this.roles.remove(id);
  }
}
