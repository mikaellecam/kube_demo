import { Controller, Get, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { RequireGrant } from "@common/auth/decorators/grant.decorator";
import { AuthGroup, GrantLevel } from "@common/auth/types";
import { CashService } from "../services/cash.service";
import { CashMovementsService } from "../services/cash-movements.service";
import { OrganizationsService } from "@modules/organizations/services/organizations.service";
import { bdeScope } from "@modules/treasury/scope";
import { CashMovementQueryDto } from "../dto/cash.dto";

/**
 * The caisse, read only.
 *
 * No route names a register. A set of books has exactly one caisse since 0108,
 * so there is nothing to address by id, nothing to create, rename or archive,
 * and nothing to transfer to. Since the write routes went, there is nothing to
 * record here either: the page is the balance and the history behind it.
 */
@ApiTags("treasury / cash")
@ApiBearerAuth()
@Controller("treasury/cash")
@AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF)
export class CashController {
  constructor(
    private readonly cash: CashService,
    private readonly movements: CashMovementsService,
    private readonly organizations: OrganizationsService,
  ) {}

  /** The BDE's physical cash. An association's caisse lives under `my-org`. */
  private async books() {
    return bdeScope(await this.organizations.umbrellaOrgId());
  }

  @Get()
  @RequireGrant("treasury", GrantLevel.READ)
  @ApiOperation({ summary: "Current caisse balance and last movement date" })
  async summary() {
    return this.cash.summary(await this.books());
  }

  @Get("movements")
  @RequireGrant("treasury", GrantLevel.READ)
  @ApiOperation({ summary: "List cash movements (filterable by date / type)" })
  async listMovements(@Query() query: CashMovementQueryDto) {
    return this.movements.list(query, await this.books());
  }

  /*
    READ ONLY, and that is the whole design.

    Compta détaillée is the single déversoir: every line settled in ESPECES
    writes its own caisse movement through `TransactionCashLegService`, and a
    dépôt or a retrait at the bank is a DEPOT_ESPECES line that does the same.
    There is no longer any cash event that originates in the caisse, so the
    three write routes that used to live here have gone rather than been
    hidden behind a disabled button.

    They were not merely redundant, they were the one way to put the two books
    out of step. A hand-typed movement showed up as an écart on the contrôle
    screen with no ledger line to pair it with. Editing a mirrored movement was
    worse than useless: the next `sync()` of its transaction overwrote the edit.
    Deleting one was worse still, because the source-uniq index is partial on
    `deleted_at IS NULL`, so the next sync inserted a fresh movement and the
    deletion silently undid itself.

    Correcting the caisse therefore means correcting the ledger line behind it.
    A counted discrepancy is its own ESPECES line, which is the honest record
    anyway: it says someone counted and found a difference, rather than quietly
    adjusting the total.
  */
}
