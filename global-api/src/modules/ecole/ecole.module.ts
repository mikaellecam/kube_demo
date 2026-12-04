import { Module } from "@nestjs/common";
import { FilieresModule } from "./filieres/filieres.module";
import { FilieresService } from "./filieres/services/filieres.service";

/**
 * École domain — school-level reference data managed by BDI.
 * V0: only filières. Future: address book, school contacts, etc.
 *
 * The barrel re-exports only the services other domains may consume.
 */
@Module({
  imports: [FilieresModule],
  exports: [FilieresModule],
})
export class EcoleModule {}

export { FilieresService };
