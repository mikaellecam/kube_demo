import { Module } from "@nestjs/common";
import { FilieresService } from "./services/filieres.service";
import { FilieresController } from "./controllers/filieres.controller";

@Module({
  providers: [FilieresService],
  controllers: [FilieresController],
  exports: [FilieresService],
})
export class FilieresModule {}
