import { Global, Module } from "@nestjs/common";
import { MailService } from "./mail.service";

/** Global outbound-mail service (SMTP / Brevo). */
@Global()
@Module({
  providers: [MailService],
  exports: [MailService],
})
export class MailModule {}
