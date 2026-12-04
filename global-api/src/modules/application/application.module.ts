import { Module } from "@nestjs/common";
import { SignalementModule } from "./signalement/signalement.module";
import { ContentModule } from "./content/content.module";
import { InfoContentModule } from "./info-content/info-content.module";
import { ContactsModule } from "./contacts/contacts.module";
import { FeedModule } from "./feed/feed.module";
import { MenuModule } from "./menu/menu.module";
import { PartnersModule } from "./partners/partners.module";
import { ColocsModule } from "./colocs/colocs.module";

/**
 * Application domain barrel — everything that powers the mobile application:
 *  - signalement: student problem reports (in-DB ticketing)
 *  - content: A&C app content + its moderation (validation) pipeline + the
 *    student-facing A&C directory
 *  - info-content: BDE-authored info cards behind the menu sections (avantages,
 *    guides, étudiants internationaux, chants) — immediate, no moderation
 *  - contacts: the "À qui m'adresser ?" help directory (categories → question
 *    entries with dynamic contact fields) — immediate, no moderation
 *  - feed: the "Actus" news feed (A&C posts moderated, BDE posts immediate,
 *    event cross-posts) — the mobile app's home timeline
 *  - menu: the app's entry points (services hub tiles, Profil rows) — which
 *    screens a student is offered at all, editable without an app release
 *  - partners: the BDE's brand partnerships (logo, categories, promo codes) —
 *    immediate, no moderation, with the codes gated on cotisation
 *  - colocs: student-declared colocations, every request validated by the BDE
 */
@Module({
  imports: [
    SignalementModule,
    ContentModule,
    InfoContentModule,
    ContactsModule,
    FeedModule,
    MenuModule,
    PartnersModule,
    ColocsModule,
  ],
  exports: [
    SignalementModule,
    ContentModule,
    InfoContentModule,
    ContactsModule,
    FeedModule,
    MenuModule,
    PartnersModule,
  ],
})
export class ApplicationModule {}
