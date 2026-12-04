import { Global, Module } from "@nestjs/common";
import { CryptoService } from "./crypto.service";

/** Global field-encryption service (AES-256-GCM) for at-rest PII. */
@Global()
@Module({
  providers: [CryptoService],
  exports: [CryptoService],
})
export class CryptoModule {}
