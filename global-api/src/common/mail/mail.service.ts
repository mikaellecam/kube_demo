import { Injectable, Logger, ServiceUnavailableException } from "@nestjs/common";
import { createTransport, type Transporter } from "nodemailer";
import { envInt, envOptional } from "@common/config/env";

/**
 * A file carried by the message. With a `cid` it is an inline image referenced
 * from `html` as `cid:<cid>` (inline beats a URL for logos: most clients block
 * remote images by default, and the API's image routes are not reachable from
 * every mailbox). Without one it is a regular attachment, like a bilan PDF.
 */
export interface MailAttachment {
  /** Extension decides the Content-Type nodemailer declares. */
  filename: string;
  content: Buffer;
  cid?: string;
}

export interface MailMessage {
  to: string;
  subject: string;
  /** Plain-text body. Always sent; `html` is an optional richer alternative. */
  text: string;
  html?: string;
  attachments?: MailAttachment[];
}

/**
 * Outbound mail over SMTP (Brevo in every deployed environment).
 *
 * This is the first outbound-mail capability the API has ever had, and it was
 * added for exactly one reason: proving that a student holds the INSA mailbox
 * they claim. Treat every new caller as a decision, not a convenience — the
 * Brevo plan scales automatically on overage, so an unbounded sender does not
 * fail, it bills.
 *
 * DEGRADES rather than crashes when unconfigured. Local development has no SMTP
 * credentials and must still boot; the endpoints that need mail surface a clear
 * 503 instead. Same shape as `PushSenderService` and its optional
 * `EXPO_ACCESS_TOKEN`.
 */
@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);
  private readonly transporter: Transporter | null;
  private readonly from: string;

  constructor() {
    const host = envOptional("SMTP_HOST");
    const user = envOptional("SMTP_USER");
    const pass = envOptional("SMTP_PASS");
    const from = envOptional("MAIL_FROM");

    if (!host || !user || !pass || !from) {
      this.transporter = null;
      this.from = "";
      this.logger.warn(
        "SMTP is not configured (SMTP_HOST/SMTP_USER/SMTP_PASS/MAIL_FROM) — " +
          "outbound mail is disabled and school-email verification will return 503.",
      );
      return;
    }

    const port = envInt("SMTP_PORT", 587);
    this.from = from;
    this.transporter = createTransport({
      host,
      port,
      // Brevo's 587 is STARTTLS, which nodemailer negotiates when `secure` is
      // false. Only the implicit-TLS port is `secure`.
      secure: port === 465,
      auth: { user, pass },
    });
  }

  /** Whether mail can actually be sent in this environment. */
  get isConfigured(): boolean {
    return this.transporter !== null;
  }

  /**
   * Send one message. THROWS on failure, deliberately.
   *
   * The verification flow records a code and then sends it; if a silent failure
   * were possible the student would hold a code that never arrived and, because
   * a re-request reuses the live code, they would have no way to trigger a
   * second attempt. A caller that genuinely does not care can catch.
   */
  async send(message: MailMessage): Promise<void> {
    if (!this.transporter) {
      throw new ServiceUnavailableException({
        code: "MAIL_NOT_CONFIGURED",
        message: "L'envoi d'e-mails n'est pas disponible pour le moment.",
      });
    }
    try {
      await this.transporter.sendMail({
        from: this.from,
        to: message.to,
        subject: message.subject,
        text: message.text,
        ...(message.html ? { html: message.html } : {}),
        ...(message.attachments?.length
          ? {
              attachments: message.attachments.map((a) => ({
                ...a,
                contentDisposition: a.cid ? ("inline" as const) : ("attachment" as const),
              })),
            }
          : {}),
      });
    } catch (err) {
      // The address is logged because a delivery problem is almost always
      // specific to one domain or one mailbox, and without it the only symptom
      // is a student saying "je n'ai rien reçu".
      this.logger.error(`SMTP send failed for ${message.to}: ${(err as Error).message}`);
      throw new ServiceUnavailableException({
        code: "MAIL_SEND_FAILED",
        message: "L'e-mail n'a pas pu être envoyé. Réessaie dans quelques minutes.",
      });
    }
  }
}
