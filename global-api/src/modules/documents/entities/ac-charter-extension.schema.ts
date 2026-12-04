import { date, index, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { baseColumns } from "@common/database/base-columns";
import { organizations } from "@modules/organizations/entities/organization.schema";

/**
 * A BDE member pushing one association's write-block date back, with a reason.
 *
 * The escape hatch that keeps the rule enforceable. Without it the only ways out
 * of an unusual situation are to validate a charter that should not be validated
 * or to edit the database by hand, and both are worse than an audited row saying
 * who granted what and why.
 *
 * Append-only and additive: the active extension is `max(extendedUntil)` among
 * live rows, and the block date is `max(natural, extension)`, so an extension
 * can only ever be generous. Revoking one is a soft delete, which is why the
 * fold takes a max rather than reading a single mutable column.
 */
export const acCharterExtensions = pgTable(
  "ac_charter_extensions",
  {
    ...baseColumns,
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    /** The new date on which writes stop, if later than the computed one. */
    extendedUntil: date("extended_until").notNull(),
    reason: text("reason").notNull(),
    grantedBy: text("granted_by").notNull(),
  },
  (t) => ({
    idxOrg: index("ac_charter_extensions_org_idx").on(t.orgId, t.extendedUntil),
  }),
);

export type AcCharterExtension = typeof acCharterExtensions.$inferSelect;
export type NewAcCharterExtension = typeof acCharterExtensions.$inferInsert;
