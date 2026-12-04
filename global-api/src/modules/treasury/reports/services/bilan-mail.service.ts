import {
  BadRequestException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from "@nestjs/common";
import { buffer } from "node:stream/consumers";
import { MailService } from "@common/mail/mail.service";
import { OrganizationsService } from "@modules/organizations/services/organizations.service";
import type { TreasuryScope } from "@modules/treasury/scope";
import { AccountStatementService } from "./account-statement.service";
import { AccountStatementExportService } from "./account-statement-export.service";
import type { BilanMailResponse, BilanMailResult, SendBilanMailDto } from "../dto/reports.dto";

const A_AND_C = new Set(["CLUB", "ASSOCIATION"]);

/** First and last calendar day of a `YYYY-MM` month. */
export function monthRange(month: string): { from: string; to: string } {
  const [y, m] = month.split("-").map(Number);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(lastDay).padStart(2, "0")}` };
}

/**
 * GENERAL-237: the treasurer mails each selected A&C its relevé for one month,
 * the same PDF the bilan page downloads for that org.
 *
 * Recipients are independent. An org with no contact address is reported and
 * skipped, and an SMTP failure on one is reported without stopping the rest:
 * the treasurer sends to everyone reachable and fixes the others afterwards.
 */
@Injectable()
export class BilanMailService {
  private readonly logger = new Logger(BilanMailService.name);

  constructor(
    private readonly orgs: OrganizationsService,
    private readonly statement: AccountStatementService,
    private readonly exporter: AccountStatementExportService,
    private readonly mail: MailService,
  ) {}

  async send(dto: SendBilanMailDto, books: TreasuryScope): Promise<BilanMailResponse> {
    // Up front, or an unconfigured environment would report every org as failed.
    if (!this.mail.isConfigured) {
      throw new ServiceUnavailableException({
        code: "MAIL_NOT_CONFIGURED",
        message: "L'envoi d'e-mails n'est pas disponible pour le moment.",
      });
    }

    // Validate the whole selection before sending anything, so a bad id never
    // leaves the treasurer with half the clubs mailed.
    const orgs = await Promise.all(
      dto.orgIds.map((id) => this.orgs.findById(id).catch(() => null)),
    );
    orgs.forEach((org, i) => {
      if (!org || !A_AND_C.has(org.type)) {
        throw new BadRequestException(
          `L'organisation ${dto.orgIds[i]} est introuvable ou n'est ni un club ni une association.`,
        );
      }
    });

    const { from, to } = monthRange(dto.month);
    const results: BilanMailResult[] = [];
    // Sequential on purpose: a few dozen orgs, and Brevo throttles bursts.
    for (const org of orgs as NonNullable<(typeof orgs)[number]>[]) {
      const address = org.contactEmail?.trim();
      if (!address) {
        results.push({ orgId: org.id, orgName: org.name, status: "no_email" });
        continue;
      }
      const fill = (text: string) => text.replaceAll("{club}", org.name);
      try {
        const computed = await this.statement.compute({ orgId: org.id, from, to }, books);
        const pdf = await this.exporter.toPdf(computed);
        await this.mail.send({
          to: address,
          subject: fill(dto.subject),
          text: fill(dto.body),
          attachments: [
            {
              filename: pdf.filename.replace(/\.pdf$/, `-${dto.month}.pdf`),
              content: await buffer(pdf.stream),
            },
          ],
        });
        results.push({ orgId: org.id, orgName: org.name, status: "sent" });
      } catch (err) {
        this.logger.error(`Bilan mail for org ${org.id} failed: ${(err as Error).message}`);
        results.push({ orgId: org.id, orgName: org.name, status: "failed" });
      }
    }
    return { month: dto.month, results };
  }
}
