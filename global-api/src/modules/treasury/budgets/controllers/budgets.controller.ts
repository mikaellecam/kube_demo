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
import { RequireGrant } from "@common/auth/decorators/grant.decorator";
import { AuthGroup, GrantLevel } from "@common/auth/types";
import { Audit } from "@common/audit/audit.decorator";
import { BudgetsService } from "../services/budgets.service";
import { BudgetQueryDto, CreateBudgetDto, UpdateBudgetDto } from "../dto/budget.dto";

@ApiTags("treasury / budgets")
@ApiBearerAuth()
@Controller("treasury/budgets")
@AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF)
export class BudgetsController {
  constructor(private readonly budgets: BudgetsService) {}

  @Get()
  @RequireGrant("treasury", GrantLevel.READ)
  @ApiOperation({ summary: "List budget allocations" })
  list(@Query() query: BudgetQueryDto) {
    return this.budgets.list(query);
  }

  @Get("mandate-years")
  @RequireGrant("treasury", GrantLevel.READ)
  @ApiOperation({ summary: "Distinct mandate years used in allocations so far" })
  listMandateYears() {
    return this.budgets.listMandateYears();
  }

  @Post()
  @RequireGrant("treasury", GrantLevel.WRITE)
  @Audit({ entityType: "budget_allocation" })
  create(@Body() dto: CreateBudgetDto) {
    return this.budgets.create(dto);
  }

  @Patch(":id")
  @RequireGrant("treasury", GrantLevel.WRITE)
  @Audit({ entityType: "budget_allocation", idFrom: "param" })
  update(@Param("id", ParseUUIDPipe) id: string, @Body() dto: UpdateBudgetDto) {
    return this.budgets.update(id, dto);
  }

  @Delete(":id")
  @RequireGrant("treasury", GrantLevel.WRITE)
  @HttpCode(204)
  @Audit({ entityType: "budget_allocation", action: "DELETE", idFrom: "param" })
  async archive(@Param("id", ParseUUIDPipe) id: string) {
    await this.budgets.archive(id);
  }
}
