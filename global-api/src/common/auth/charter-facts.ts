import { and, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Database } from "@common/database/database.module";
import { organizations } from "@modules/organizations/entities/organization.schema";
import { acMandates } from "@modules/organizations/entities/ac-mandate.schema";
import { acCharterTemplates } from "@modules/documents/entities/ac-charter-template.schema";
import { acCharters } from "@modules/documents/entities/ac-charter.schema";
import { acCharterExtensions } from "@modules/documents/entities/ac-charter-extension.schema";
import { acAccess } from "@modules/ac-access/entities/ac-access.schema";
import { appSettings } from "@modules/settings/entities/app-settings.schema";
import { NO_CHARTER_LIMITS, type CharterFacts, type CharterLimits } from "./charter-access";

/**
 * The template an org's LIVE charter was signed against, which is not
 * necessarily the one in force for its type: an organization's type is editable,
 * so a club that becomes an association arrives holding a club signature.
 * `activeCharterInSeries` needs that org_type to discount it.
 */
const signedTemplate = alias(acCharterTemplates, "signed_template");

/**
 * Load everything `computeCharterStatus` needs, for one organization, in one query.
 *
 * A plain function over a `Database` rather than an injectable service, because
 * both the write-block guard (which lives in this @Global auth module) and the
 * Documents module's status service need it. A service would make the guard
 * depend on a feature module that depends on auth, a cycle that lint, tsc and
 * vitest all pass and that dies on deploy with "Nest can't resolve
 * dependencies". `VerifiedStudentGuard` reads `students` the same way, straight
 * off the schema.
 *
 * Every access is index-backed: `organizations` by primary key,
 * `ac_charter_templates_current_uniq` is a partial unique on `org_type` so the
 * template join cannot fan out, `ac_charters_one_active_uniq` is a partial
 * unique on org_id, and the two correlated aggregates ride
 * `ac_mandates_org_passation_idx` and `ac_charter_extensions_org_idx`. The one
 * exception is the `ac_access` aggregate, which spans revoked rows that no
 * partial index covers; it is a scan of a table holding a handful of rows per
 * organization, and worth an index only if that ever stops being true.
 */
export async function loadCharterFacts(db: Database, orgId: string): Promise<CharterFacts | null> {
  return (await loadCharterFactsForOrgs(db, [orgId])).get(orgId) ?? null;
}

/**
 * The same facts for many organizations, in ONE query.
 *
 * The BDE compliance board needs this for every association at once, and one org
 * at a time meant four queries per row. Only the LOADING is batched: the
 * deciding still goes through `computeCharterStatus`, the same pure function the
 * write-block guard calls, so the page telling the BDE an association is fine
 * and the guard refusing that association's writes cannot drift into being two
 * implementations of one rule.
 *
 * `loadCharterFacts` delegates here rather than keeping a second copy of this
 * query, which is the only way two versions of something this fiddly stay in
 * agreement.
 */
export async function loadCharterFactsForOrgs(
  db: Database,
  orgIds: string[],
): Promise<Map<string, CharterFacts>> {
  const out = new Map<string, CharterFacts>();
  if (orgIds.length === 0) return out;

  // One extra single-row read rather than a join: `app_settings` is a singleton
  // and joining it onto every org row would carry the same three numbers N
  // times. Empty table (nothing ever saved) means every clock is off.
  const [limitsRow] = await db
    .select({
      validityDays: appSettings.charterValidityDays,
      graceDays: appSettings.charterGraceDays,
      onboardingDays: appSettings.charterOnboardingDays,
    })
    .from(appSettings)
    .limit(1);
  const limits: CharterLimits = limitsRow ?? NO_CHARTER_LIMITS;

  const rows = await db
    .select({
      orgId: organizations.id,
      orgType: organizations.type,
      orgCreatedAt: organizations.createdAt,
      templateId: acCharterTemplates.id,
      templatePublishedAt: acCharterTemplates.publishedAt,
      templateResignBy: acCharterTemplates.resignBy,
      charterTemplateId: acCharters.templateId,
      charterTemplateOrgType: signedTemplate.orgType,
      charterValidUntil: acCharters.validUntil,
      charterValidatedAt: acCharters.validatedAt,
      latestPassationRecordedAt: sql<Date | null>`(
        select max(${acMandates.passationRecordedAt})
        from ${acMandates}
        where ${acMandates.orgId} = ${organizations.id}
          and ${acMandates.deletedAt} is null
          and ${acMandates.passationRecordedAt} is not null
      )`,
      extensionUntil: sql<string | null>`(
        select max(${acCharterExtensions.extendedUntil})
        from ${acCharterExtensions}
        where ${acCharterExtensions.orgId} = ${organizations.id}
          and ${acCharterExtensions.deletedAt} is null
      )`,
      // Revoked rows included on purpose: the runway starts the first time the
      // org could act, and taking one person's access away afterwards does not
      // give the org its 60 days back.
      firstAccessAt: sql<Date | null>`(
        select min(${acAccess.createdAt})
        from ${acAccess}
        where ${acAccess.orgId} = ${organizations.id}
      )`,
      hasPendingSubmission: sql<boolean>`exists (
        select 1 from ${acCharters}
        where ${acCharters.orgId} = ${organizations.id}
          and ${acCharters.status} = 'PENDING'
          and ${acCharters.deletedAt} is null
      )`,
    })
    .from(organizations)
    // Joined on TYPE and nothing else: there is at most one template in force
    // per organization type, which the partial unique on `org_type` guarantees,
    // so this picks a club's charter for a club and an association's for an
    // association without fanning the row out. An org whose type has no
    // published template joins to nothing and reads as NOT_APPLICABLE, which is
    // every club until the BDE publishes theirs.
    .leftJoin(
      acCharterTemplates,
      and(
        eq(acCharterTemplates.orgType, organizations.type),
        isNull(acCharterTemplates.deletedAt),
        isNotNull(acCharterTemplates.publishedAt),
        isNull(acCharterTemplates.supersededAt),
      ),
    )
    // Predicates in ON, not WHERE: in WHERE, an association with no active
    // charter would drop out of the result entirely and read as "org not found"
    // rather than "never signed".
    .leftJoin(
      acCharters,
      and(
        eq(acCharters.orgId, organizations.id),
        eq(acCharters.status, "ACTIVE"),
        isNull(acCharters.deletedAt),
      ),
    )
    // A primary key lookup, and only for orgs that have a live charter at all.
    // Not filtered on deleted_at: a template row is never deleted, and reading
    // the series of a signature must not depend on the blank document's own
    // lifecycle.
    .leftJoin(signedTemplate, eq(signedTemplate.id, acCharters.templateId))
    .where(and(inArray(organizations.id, orgIds), isNull(organizations.deletedAt)));

  for (const row of rows) {
    out.set(row.orgId, {
      orgType: row.orgType,
      orgCreatedAt: row.orgCreatedAt,
      template: row.templateId
        ? {
            id: row.templateId,
            publishedAt: row.templatePublishedAt!,
            resignBy: row.templateResignBy,
          }
        : null,
      activeCharter: row.charterTemplateId
        ? {
            templateId: row.charterTemplateId,
            templateOrgType: row.charterTemplateOrgType,
            validUntil: row.charterValidUntil,
            validatedAt: row.charterValidatedAt,
          }
        : null,
      firstAccessAt: row.firstAccessAt,
      hasPendingSubmission: row.hasPendingSubmission,
      latestPassationRecordedAt: row.latestPassationRecordedAt,
      extensionUntil: row.extensionUntil,
      limits,
    });
  }
  return out;
}
