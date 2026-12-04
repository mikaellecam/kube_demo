import { Inject, Injectable } from "@nestjs/common";
import { and, eq, isNull } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { MandateService } from "@common/mandate/mandate.service";
import { orgMemberships } from "@modules/memberships/entities/org-membership.schema";
import { acMandates } from "@modules/organizations/entities/ac-mandate.schema";
import { AcMandatesService } from "@modules/organizations/services/ac-mandates.service";
import type { AcMandateYearOptionDto } from "../dto/ac-structure.dto";

/**
 * The years to offer in a mandate selector.
 *
 * The union of two sources, and both halves are needed. `ac_mandates` is the
 * authority, but organizations have roster rows for years predating the mandate
 * table entirely, and dropping those would make their history unreachable from
 * the selector. The current year is always offered even when neither source has
 * it, so a brand new org has something to select.
 *
 * This replaces a free-text mandate input on the roster page. That input was not
 * merely ugly: the page derived the duplicate-mandate source from it with
 * `mandate.split("-").map(Number)`, so an empty box POSTed "NaN-NaN" and a typo
 * silently rendered an empty roster.
 */
@Injectable()
export class AcMandateYearsService {
  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly mandates: AcMandatesService,
    private readonly mandate: MandateService,
  ) {}

  async list(orgId: string): Promise<AcMandateYearOptionDto[]> {
    const [mandateRows, rosterRows, current] = await Promise.all([
      this.db
        .select({ mandateYear: acMandates.mandateYear })
        .from(acMandates)
        .where(and(eq(acMandates.orgId, orgId), isNull(acMandates.deletedAt))),
      this.db
        .selectDistinct({ mandateYear: orgMemberships.mandateYear })
        .from(orgMemberships)
        .where(and(eq(orgMemberships.orgId, orgId), isNull(orgMemberships.archivedAt))),
      this.mandates.currentFor(orgId),
    ]);

    const withMandate = new Set(mandateRows.map((r) => r.mandateYear));
    const years = new Set<string>([
      ...withMandate,
      ...rosterRows.map((r) => r.mandateYear),
      current?.mandateYear ?? this.mandate.currentAcMandate(),
    ]);

    return [...years]
      .sort((a, b) => b.localeCompare(a))
      .map((mandateYear) => ({
        mandateYear,
        hasMandate: withMandate.has(mandateYear),
        isCurrent: current ? current.mandateYear === mandateYear : false,
      }));
  }
}
