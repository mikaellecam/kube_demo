import { Module } from "@nestjs/common";
import { InfoContentService } from "./services/info-content.service";
import { InfoContentAdminController } from "./controllers/info-content-admin.controller";
import { InfoContentPublicController } from "./controllers/info-content-public.controller";
import { InfoContentImagesController } from "./controllers/info-content-images.controller";

/**
 * Info content: owns `info_content_items` — the BDE-authored cards behind the
 * mobile menu sections (Mes avantages BDE, Guides de démarrage, Étudiants
 * internationaux, Les chants de l'INSA HdF). Immediate / unmoderated authoring
 * (the `application` grant), a student-facing read feed, and a public
 * cover-image route.
 */
@Module({
  providers: [InfoContentService],
  controllers: [
    InfoContentAdminController,
    InfoContentPublicController,
    InfoContentImagesController,
  ],
  exports: [InfoContentService],
})
export class InfoContentModule {}
