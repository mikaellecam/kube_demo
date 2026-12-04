import { Module } from "@nestjs/common";
import { VaultReconController } from "./controllers/vault-recon.controller";
import { VaultReconService } from "./services/vault-recon.service";

/**
 * The coffres report: who is in each Vaultwarden organization versus who is on
 * the matching association's current roster.
 *
 * Imports nothing. `DatabaseModule` and `MandateModule` are both `@Global`, and
 * the rosters are read by joining their tables rather than by calling into the
 * memberships module, because this is a reporting sweep over every organization
 * at once and the per-org service would mean one query per association.
 *
 * Exported so the standalone script can resolve the service from an application
 * context. Nothing else consumes it.
 */
@Module({
  providers: [VaultReconService],
  controllers: [VaultReconController],
  exports: [VaultReconService],
})
export class VaultModule {}
