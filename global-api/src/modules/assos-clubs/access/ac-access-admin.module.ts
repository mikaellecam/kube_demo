import { Module } from "@nestjs/common";
import { AcAccessAdminController } from "./controllers/ac-access-admin.controller";

/** BDE-side access management. Owns no tables; AcAccessService is global. */
@Module({
  controllers: [AcAccessAdminController],
})
export class AcAccessAdminModule {}
