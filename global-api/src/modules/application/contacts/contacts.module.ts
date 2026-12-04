import { Module } from "@nestjs/common";
import { ContactsService } from "./services/contacts.service";
import { ContactsAdminController } from "./controllers/contacts-admin.controller";
import { ContactsPublicController } from "./controllers/contacts-public.controller";

/**
 * Contacts: owns `contact_categories` + `contact_entries` — the "À qui
 * m'adresser ?" help directory. BDE-authored, immediate / unmoderated (the
 * `application` grant), with a student-facing tree feed cached on-device.
 */
@Module({
  providers: [ContactsService],
  controllers: [ContactsAdminController, ContactsPublicController],
  exports: [ContactsService],
})
export class ContactsModule {}
