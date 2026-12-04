import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { relations, sql } from "drizzle-orm";
import { baseColumns } from "@common/database/base-columns";
import { organizations } from "@modules/organizations/entities/organization.schema";
import { bdePoles } from "@modules/bde/entities/bde-pole.schema";
import { spendingEntities } from "@modules/organizations/entities/spending-entity.schema";
import { eventProjects } from "./event-project.schema";

/**
 * Registration mode. OPEN = unlimited ("libre"); SHOTGUN = limited spots + a
 * waitlist. The mode is implied by `capacity` (NULL ⇔ OPEN) but stored
 * explicitly so the student list / Bilan can filter and badge it cleanly.
 */
export const eventRegistrationModeEnum = pgEnum("event_registration_mode", ["OPEN", "SHOTGUN"]);

/**
 * BDE moderation lifecycle — the gate on whether an event is visible to
 * students. Mirrors `app_submission_status`; an event reaches the app only once
 * APPROVED. Orthogonal to the publication axis below.
 */
export const eventModerationStatusEnum = pgEnum("event_moderation_status", [
  "DRAFT",
  "PENDING",
  "APPROVED",
  "REJECTED",
]);

/**
 * Shotgun results publication axis — independent of moderation. Allocation stays
 * sealed (NOT_PUBLISHED) until the owning org publishes the results; only then
 * are students told whether they got a spot.
 */
export const eventPublicationStatusEnum = pgEnum("event_publication_status", [
  "NOT_PUBLISHED",
  "PUBLISHED",
]);

/**
 * A per-event custom registration form (the Google-Forms-style question
 * builder). Stored as jsonb, so the field-type union grows without a migration;
 * answers are validated against it at registration time (see
 * `services/form-schema.ts`). Empty (`{version:1,fields:[]}`) ⇒ no questionnaire.
 */
export type EventFieldType =
  | "SHORT_TEXT"
  | "LONG_TEXT"
  | "NUMBER"
  | "MULTIPLE_CHOICE"
  | "CHECKBOXES"
  | "DROPDOWN";

/** Choice types carry a non-empty `options[]`; text/number types ignore it. */
export const EVENT_CHOICE_FIELD_TYPES: EventFieldType[] = [
  "MULTIPLE_CHOICE",
  "CHECKBOXES",
  "DROPDOWN",
];

export interface EventFormField {
  id: string;
  type: EventFieldType;
  label: string;
  required: boolean;
  options?: string[];
}
export interface EventFormSchema {
  version: number;
  fields: EventFormField[];
}

/**
 * An event — the single object students register to. Registration is a mode on
 * the event, not a separate entity: `capacity` NULL ⇒ OPEN (unlimited), a
 * positive number ⇒ SHOTGUN (spot cap + waitlist); `opensAt` NULL ⇒
 * informational event (no signup at all — the zero-config small-club case).
 *
 * Two orthogonal lifecycles live here as separate columns: `moderationStatus`
 * (the BDE content gate) and `publicationStatus` (the owner-controlled shotgun
 * results reveal). They never collapse into one field.
 */
export const events = pgTable(
  "events",
  {
    ...baseColumns,
    /** Owning org/A&C — the author. */
    ownerOrgId: uuid("owner_org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    /** Set when a BDE pôle owns the event (parallels spending_entities.bdePoleId). */
    ownerPoleId: uuid("owner_pole_id").references(() => bdePoles.id, { onDelete: "set null" }),
    /** Treasury reporting link, created/attached on BDE approval. */
    spendingEntityId: uuid("spending_entity_id").references(() => spendingEntities.id, {
      onDelete: "set null",
    }),
    /** The BDE project this app event belongs to (GENERAL-161); NULL for A&C and older events. */
    projectId: uuid("project_id").references(() => eventProjects.id, { onDelete: "set null" }),
    title: text("title").notNull(),
    /** Long body (markdown), mirrors the A&C detail payload. */
    description: text("description"),
    location: text("location"),
    coverImageUrl: text("cover_image_url"),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }),
    registrationMode: eventRegistrationModeEnum("registration_mode").notNull().default("OPEN"),
    /** NULL ⇒ OPEN (unlimited); a positive number ⇒ SHOTGUN spot cap. */
    capacity: integer("capacity"),
    /** NULL ⇒ informational event (no registration window). */
    opensAt: timestamp("opens_at", { withTimezone: true }),
    closesAt: timestamp("closes_at", { withTimezone: true }),
    moderationStatus: eventModerationStatusEnum("moderation_status").notNull().default("DRAFT"),
    publicationStatus: eventPublicationStatusEnum("publication_status")
      .notNull()
      .default("NOT_PUBLISHED"),
    /** Only students with a current cotisation may register (`RegistrationsService.register`). */
    cotisantsOnly: boolean("cotisants_only").notNull().default(false),
    /** Shotgun only: show a waitlisted student their place in line. Off unless the organiser opts in. */
    showWaitlistRank: boolean("show_waitlist_rank").notNull().default(false),
    /** Owner opted to also cross-post this event to the "Actus" news feed. */
    alsoPostToFeed: boolean("also_post_to_feed").notNull().default(false),
    /** Custom registration questions (questionnaire builder); defaults to an empty form. */
    formSchema: jsonb("form_schema")
      .$type<EventFormSchema>()
      .notNull()
      .default({ version: 1, fields: [] }),
    submittedBy: text("submitted_by"),
    submittedAt: timestamp("submitted_at", { withTimezone: true }),
    reviewedBy: text("reviewed_by"),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    rejectionReason: text("rejection_reason"),
    publishedBy: text("published_by"),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    createdBy: text("created_by").notNull(),
  },
  (t) => ({
    idxOwner: index("events_owner_idx").on(t.ownerOrgId),
    idxModeration: index("events_moderation_idx").on(t.moderationStatus),
    idxVisible: index("events_visible_idx").on(t.moderationStatus, t.startsAt),
    idxPole: index("events_pole_idx").on(t.ownerPoleId),
    idxProject: index("events_project_idx").on(t.projectId),
    capacityPositive: check("events_capacity_positive", sql`"capacity" IS NULL OR "capacity" > 0`),
    modeCapacityConsistent: check(
      "events_mode_capacity_consistent",
      sql`("registration_mode" = 'SHOTGUN') = ("capacity" IS NOT NULL)`,
    ),
  }),
);

export const eventsRelations = relations(events, ({ one }) => ({
  ownerOrg: one(organizations, {
    fields: [events.ownerOrgId],
    references: [organizations.id],
  }),
  ownerPole: one(bdePoles, {
    fields: [events.ownerPoleId],
    references: [bdePoles.id],
  }),
  spendingEntity: one(spendingEntities, {
    fields: [events.spendingEntityId],
    references: [spendingEntities.id],
  }),
  project: one(eventProjects, {
    fields: [events.projectId],
    references: [eventProjects.id],
  }),
}));

export type Event = typeof events.$inferSelect;
export type NewEvent = typeof events.$inferInsert;
