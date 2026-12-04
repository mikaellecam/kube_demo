import {
  pgTable,
  text,
  uuid,
  date,
  decimal,
  pgEnum,
  timestamp,
  index,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { relations, sql } from "drizzle-orm";
import { baseColumns } from "@common/database/base-columns";
import { organizations } from "@modules/organizations/entities/organization.schema";

/**
 * `BANQUE` is the odd one out and the only type with no compta détaillée line
 * behind it: cash physically deposited at, or drawn from, the LCL account. That
 * movement is not a recette or a dépense, it is the same euros changing
 * container, so the ledger stays silent and only the two balances move. Every
 * other type mirrors a ledger line paid in ESPECES.
 *
 * `TRANSFER` is legacy and unreachable. It meant a move between two caisses,
 * and since migration 0108 a set of books has exactly one. It is still listed
 * because it is still a value of the live Postgres type: dropping one requires
 * recreating the type and every column that uses it, and the transfers 0108
 * archived still carry it. Nothing writes it and no DTO offers it.
 */
export const cashMovementTypeEnum = pgEnum("cash_movement_type", [
  "INITIAL",
  "DEPOSIT",
  "WITHDRAWAL",
  "TRANSFER",
  "COTISATION",
  "PERMANENCE",
  "BANQUE",
]);

/**
 * The caisse. Exactly one row per set of books, created on first use.
 *
 * It carries no name: with one caisse per books there is nothing to tell apart,
 * and the column only ever held the v0 Excel's "Grosse Caisse" / "Petite
 * Caisse". The table survives the collapse because it is where `owner_org_id`
 * lives, and `cash_movements` scopes through it.
 */
export const cashRegisters = pgTable(
  "cash_registers",
  {
    ...baseColumns,
    /** Whose cash this is. See `transactions.ownerOrgId`. */
    ownerOrgId: uuid("owner_org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
  },
  (table) => ({
    idxOwner: index("cash_registers_owner_idx").on(table.ownerOrgId),
    // What makes a second caisse impossible, and what makes creating one on
    // first use race-safe: two concurrent ESPECES lines on books that have none
    // yet cannot both insert. Partial, so the surplus registers 0108 archived
    // do not violate it.
    uniqOwner: uniqueIndex("cash_registers_owner_uniq")
      .on(table.ownerOrgId)
      .where(sql`"deleted_at" IS NULL`),
  }),
);

/**
 * Deliberately has NO `ownerOrgId`. A movement belongs to whoever owns its
 * register, and `cashRegisterId` is already NOT NULL, so a second owner column
 * could disagree with the register's and nothing would enforce agreement.
 * Queries scope through the parent instead:
 *   cash_register_id IN (SELECT id FROM cash_registers WHERE owner_org_id = $1)
 * Same reasoning for `transaction_attachments` and `budget_allocations`.
 */
export const cashMovements = pgTable(
  "cash_movements",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    cashRegisterId: uuid("cash_register_id")
      .references(() => cashRegisters.id)
      .notNull(),
    date: date("date").notNull(),
    description: text("description").notNull(),
    type: cashMovementTypeEnum("type").notNull(),
    amountIn: decimal("amount_in", { precision: 10, scale: 2 }).notNull().default("0"),
    amountOut: decimal("amount_out", { precision: 10, scale: 2 }).notNull().default("0"),
    createdBy: text("created_by"),
    /** Last person to edit the movement (migration 0099). */
    updatedBy: text("updated_by"),
    /**
     * Provenance for movements created by a listener rather than a human, and
     * the idempotency key that stops a retry crediting the caisse twice. That is
     * the one number checked against physical banknotes, so it gets the same
     * partial-unique treatment as `transactions_source_uniq`.
     */
    sourceType: text("source_type"),
    sourceId: uuid("source_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
    // Soft delete, as everywhere else in treasury. This table used to hard
    // delete, so a mistyped movement left no row and therefore no date.
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (table) => ({
    idxRegisterDate: index("cash_movements_register_date_idx").on(table.cashRegisterId, table.date),
    // Migration 0071: every read path filters on `deleted_at IS NULL`.
    idxLiveRegisterDate: index("cash_movements_live_register_date_idx")
      .on(table.cashRegisterId, table.date)
      .where(sql`"deleted_at" IS NULL`),
    uniqSource: uniqueIndex("cash_movements_source_uniq")
      .on(table.sourceType, table.sourceId)
      .where(sql`"source_type" IS NOT NULL AND "source_id" IS NOT NULL AND "deleted_at" IS NULL`),
  }),
);

export const cashRegistersRelations = relations(cashRegisters, ({ many }) => ({
  movements: many(cashMovements),
}));

export const cashMovementsRelations = relations(cashMovements, ({ one }) => ({
  register: one(cashRegisters, {
    fields: [cashMovements.cashRegisterId],
    references: [cashRegisters.id],
  }),
}));

export type CashRegister = typeof cashRegisters.$inferSelect;
export type NewCashRegister = typeof cashRegisters.$inferInsert;
export type CashMovement = typeof cashMovements.$inferSelect;
export type NewCashMovement = typeof cashMovements.$inferInsert;
