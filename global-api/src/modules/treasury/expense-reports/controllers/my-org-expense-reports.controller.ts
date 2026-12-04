import { Body, Controller, Param, ParseUUIDPipe, Post } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { AuthGroup, type AuthenticatedUser } from "@common/auth/types";
import { Audit } from "@common/audit/audit.decorator";
import { ExpenseReportsService } from "../services/expense-reports.service";
import { RejectExpenseReportDto } from "../dto/expense-report.dto";
import { AcModule } from "@common/auth/decorators/ac-module.decorator";

/**
 * An association deciding the notes de frais IT pays.
 *
 * A separate controller rather than widening the BDE's own routes, for two
 * reasons that pull the same way. `grant-coverage.spec.ts` pins those routes as
 * carrying `@AllowGroups(BDI, BDE_STAFF)` and would have to be loosened to admit
 * an A&C, weakening a check that exists precisely to stop a club approving the
 * NDFs charged to itself. And the URL then says which authority acted, which is
 * what the audit log should show a year later.
 *
 * It mirrors the split this module already has between
 * `my-org-treasury-requests.controller.ts` and its admin counterpart.
 *
 * No `@RequireGrant`: the `treasury` grant governs the BDE's books. The real
 * gate is `ExpenseReportsService.assertMayDecide`, which follows the money —
 * whoever's account pays is whoever may say yes — and refuses both directions,
 * so this controller cannot reach a BDE-paid NDF any more than the BDE's can
 * reach an association's.
 */
@ApiTags("treasury / my-org")
@ApiBearerAuth()
@Controller("my-org/treasury/expense-reports")
@AllowGroups(AuthGroup.AC_ACCOUNT)
@AcModule("treasury")
export class MyOrgExpenseReportsController {
  constructor(private readonly service: ExpenseReportsService) {}

  @Post(":id/reject")
  @Audit({ entityType: "expense_report", action: "UPDATE", idFrom: "param" })
  reject(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: RejectExpenseReportDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.reject(id, dto, user);
  }

  @Post(":id/reimbursed")
  @Audit({ entityType: "expense_report", action: "UPDATE", idFrom: "param" })
  @ApiOperation({
    summary: "Approve and pay it, completing the expense in the org's own ledger",
  })
  reimbursed(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.service.markReimbursed(id, user);
  }
}
