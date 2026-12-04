import { Global, Module } from "@nestjs/common";
import { PermissionsService } from "./services/permissions.service";
import { PermissionsController } from "./controllers/permissions.controller";

@Global()
@Module({
  providers: [PermissionsService],
  controllers: [PermissionsController],
  exports: [PermissionsService],
})
export class PermissionsModule {}
