import { sql } from "drizzle-orm";
import {
  decimal,
  index,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { user } from "@common/auth/entities/user.schema";
import { cotisantPaymentMethodEnum, cotisants } from "./cotisant.schema";

/**
 * What a payment beyond the cotisation's own one is:
 *
 * - `UPGRADE`: a demi topped up to full (GENERAL-96). It changes the
 *   entitlement, so there is at most one.
 * - `DOUBLON`: the same person paying again for a cotisation they already hold
 *   (GENERAL-141). The money is kept, the entitlement does not change, and it
 *   can happen more than once. Before this it was recorded on a ghost fiche
 *   named "NON DEFINI n" to get past `cotisants_student_mandate_uniq`.
 */
export const cotisationPaymentKindEnum = pgEnum("cotisation_payment_kind", ["UPGRADE", "DOUBLON"]);

/**
 * A further payment attached to a cotisation: the demi-to-full top-up, or a
 * double payment. The table kept its GENERAL-96 name when it took the second
 * kind, because `recompute`, the batch drawer, the archive and the ten-year
 * dump already treat every row of it as "a payment of its own day, in its own
 * compta line"; a sibling table would have needed each of them again.
 *
 * Not a second `cotisants` row: a cotisation stays ONE row per (student,
 * mandate), and the rosters joins, the merge's duplicate check and `cardStatus`
 * all read that table on that assumption. Not an edit of the original either:
 * the payments land in different daily compta lines, and each line is the SUM
 * of what points at it, so each payment needs its own `batch_id`.
 *
 * It lives and dies with its cotisation, so it has no `archived_at`: archiving
 * the cotisation takes every payment out of its line (`CotisantsService.archive`).
 */
export const cotisationUpgrades = pgTable(
  "cotisation_upgrades",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    cotisantId: uuid("cotisant_id")
      .notNull()
      .references(() => cotisants.id, { onDelete: "restrict" }),
    /**
     * Added in migration 0123. The DEFAULT stamps every existing row UPGRADE,
     * which is the truth: the table held nothing else until then.
     */
    kind: cotisationPaymentKindEnum("kind").notNull().default("UPGRADE"),
    paidAt: timestamp("paid_at", { withTimezone: true }).notNull(),
    paymentMethod: cotisantPaymentMethodEnum("payment_method").notNull(),
    /**
     * Snapshotted like `cotisants.amount`: for an UPGRADE the demi price of the
     * day (going full costs another demi), for a DOUBLON the price of the type
     * paid, or the amount of the cotisation it was moved from.
     */
    amount: decimal("amount", { precision: 10, scale: 2 }).notNull(),
    /**
     * The compta détaillée batch this payment rolled up into. FK in SQL only
     * (migration 0111), like `cotisants.batch_id`, to keep this module's schema
     * from importing the treasury one.
     */
    batchId: uuid("batch_id"),
    recordedBy: text("recorded_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    // One upgrade per cotisation: a second would be a third payment for
    // something already full. Double payments are not bounded.
    uniqCotisant: uniqueIndex("cotisation_upgrades_cotisant_uniq")
      .on(table.cotisantId)
      .where(sql`"kind" = 'UPGRADE'`),
    // `recompute` and the batch drawer read members by batch.
    idxBatch: index("cotisation_upgrades_batch_idx").on(table.batchId),
  }),
);

export type CotisationUpgrade = typeof cotisationUpgrades.$inferSelect;
