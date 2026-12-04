import { Global, Module } from "@nestjs/common";
import { MandateService } from "./mandate.service";

@Global()
@Module({
  providers: [MandateService],
  exports: [MandateService],
})
export class MandateModule {}
