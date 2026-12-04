import { Module } from "@nestjs/common";
import { StudentsModule } from "@modules/students/students.module";
import { CotisantsModule } from "@modules/cotisants/cotisants.module";
import { PartnersService } from "./services/partners.service";
import { PartnerCategoriesService } from "./services/partner-categories.service";
import { PartnersAdminController } from "./controllers/partners-admin.controller";
import { PartnerCategoriesController } from "./controllers/partner-categories.controller";
import { PartnersPublicController } from "./controllers/partners-public.controller";
import { PartnerImagesController } from "./controllers/partner-images.controller";

/**
 * Partenaires: owns `partners`, `partner_categories`, `partner_category_links` —
 * the BDE's brand partnerships behind the mobile "Partenaires" screen. Immediate
 * / unmoderated authoring (the `partenaires` grant), a student-facing read feed,
 * and a public logo route.
 *
 * Imports StudentsModule + CotisantsModule for one reason only: a partner may be
 * flagged cotisants-only, and deciding whether the caller has paid means
 * resolving their student row and reading its cotisation. That is the same pair
 * `/api/me` uses, so the gate and the card can never disagree.
 */
@Module({
  imports: [StudentsModule, CotisantsModule],
  providers: [PartnersService, PartnerCategoriesService],
  controllers: [
    PartnersAdminController,
    PartnerCategoriesController,
    PartnersPublicController,
    PartnerImagesController,
  ],
  exports: [PartnersService],
})
export class PartnersModule {}
