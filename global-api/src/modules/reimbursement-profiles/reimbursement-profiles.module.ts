import { Module } from "@nestjs/common";
import { ReimbursementProfilesService } from "./services/reimbursement-profiles.service";
import { ReimbursementProfilesController } from "./controllers/reimbursement-profiles.controller";

@Module({
  controllers: [ReimbursementProfilesController],
  providers: [ReimbursementProfilesService],
  exports: [ReimbursementProfilesService],
})
export class ReimbursementProfilesModule {}
