import { Module } from "@nestjs/common";
import { OrganizationsModule } from "@modules/organizations/organizations.module";
import { CashService } from "./services/cash.service";
import { CashMovementsService } from "./services/cash-movements.service";
import { CashController } from "./controllers/cash.controller";

@Module({
  imports: [OrganizationsModule],
  providers: [CashService, CashMovementsService],
  controllers: [CashController],
  exports: [CashService, CashMovementsService],
})
export class CashModule {}
