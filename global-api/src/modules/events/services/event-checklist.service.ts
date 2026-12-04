import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  BadRequestException,
} from "@nestjs/common";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { eventCharacteristics } from "../entities/event-project.schema";
import { eventChecklistItems, type EventChecklistItem } from "../entities/event-checklist.schema";
import { CreateChecklistItemDto, UpdateChecklistItemDto } from "../dto/event-checklist.dto";

export interface CharacteristicRef {
  id: string;
  name: string;
}

/**
 * Owns `event_characteristics` and `event_checklist_items` (GENERAL-168): the
 * vocabulary of what an event involves, and the regulatory library built on
 * it. Every BDE member edits both; the controllers' groups are the gate.
 * Turning library items into a project's tasks is `EventProjectTasksService`'s
 * job, since tasks are its table.
 */
@Injectable()
export class EventChecklistService {
  constructor(@Inject(DATABASE_CONNECTION) private readonly db: Database) {}

  // ── characteristics ───────────────────────────────────────────────────────

  listCharacteristics(): Promise<CharacteristicRef[]> {
    return this.db
      .select({ id: eventCharacteristics.id, name: eventCharacteristics.name })
      .from(eventCharacteristics)
      .where(isNull(eventCharacteristics.deletedAt))
      .orderBy(asc(eventCharacteristics.name));
  }

  async createCharacteristic(name: string): Promise<CharacteristicRef> {
    const clean = await this.freeName(name);
    const [row] = await this.db
      .insert(eventCharacteristics)
      .values({ name: clean })
      .returning({ id: eventCharacteristics.id, name: eventCharacteristics.name });
    return row;
  }

  async renameCharacteristic(id: string, name: string): Promise<CharacteristicRef> {
    await this.requireCharacteristic(id);
    const clean = await this.freeName(name, id);
    const [row] = await this.db
      .update(eventCharacteristics)
      .set({ name: clean, updatedAt: new Date() })
      .where(eq(eventCharacteristics.id, id))
      .returning({ id: eventCharacteristics.id, name: eventCharacteristics.name });
    return row;
  }

  /** Soft: projects that ticked it keep it ticked, and items keep requiring it. */
  async removeCharacteristic(id: string): Promise<void> {
    await this.requireCharacteristic(id);
    await this.db
      .update(eventCharacteristics)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(eq(eventCharacteristics.id, id));
  }

  /** Names by id, deleted ones included: a past change can name one deleted since. */
  async characteristicNames(ids: string[]): Promise<Map<string, string>> {
    if (ids.length === 0) return new Map();
    const rows = await this.db
      .select({ id: eventCharacteristics.id, name: eventCharacteristics.name })
      .from(eventCharacteristics)
      .where(inArray(eventCharacteristics.id, ids));
    return new Map(rows.map((r) => [r.id, r.name]));
  }

  /** Refuses ids that are not live characteristics, so a typo cannot be ticked. */
  async assertLiveCharacteristics(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    const rows = await this.db
      .select({ id: eventCharacteristics.id })
      .from(eventCharacteristics)
      .where(and(inArray(eventCharacteristics.id, ids), isNull(eventCharacteristics.deletedAt)));
    if (rows.length !== new Set(ids).size) {
      throw new BadRequestException("Une des caractéristiques n'existe pas ou a été supprimée.");
    }
  }

  // ── library ───────────────────────────────────────────────────────────────

  listItems(): Promise<EventChecklistItem[]> {
    return this.db
      .select()
      .from(eventChecklistItems)
      .where(isNull(eventChecklistItems.deletedAt))
      .orderBy(asc(eventChecklistItems.sortOrder), asc(eventChecklistItems.title));
  }

  async createItem(dto: CreateChecklistItemDto): Promise<EventChecklistItem> {
    const required = [...new Set(dto.requiredCharacteristicIds ?? [])];
    await this.assertLiveCharacteristics(required);
    const [row] = await this.db
      .insert(eventChecklistItems)
      .values({
        title: dto.title.trim(),
        instructions: dto.instructions?.trim() || null,
        dueOffsetDays: dto.dueOffsetDays ?? null,
        requiredCharacteristicIds: required,
        requiresDocument: dto.requiresDocument ?? false,
        sortOrder: dto.sortOrder ?? 0,
      })
      .returning();
    return row;
  }

  async updateItem(id: string, dto: UpdateChecklistItemDto): Promise<EventChecklistItem> {
    const existing = await this.requireItem(id);
    const patch: Partial<typeof eventChecklistItems.$inferInsert> = { updatedAt: new Date() };
    if (dto.title !== undefined) patch.title = dto.title.trim();
    if (dto.instructions !== undefined) patch.instructions = dto.instructions?.trim() || null;
    if (dto.dueOffsetDays !== undefined) patch.dueOffsetDays = dto.dueOffsetDays;
    if (dto.requiresDocument !== undefined) patch.requiresDocument = dto.requiresDocument;
    if (dto.sortOrder !== undefined) patch.sortOrder = dto.sortOrder;
    if (dto.requiredCharacteristicIds !== undefined) {
      const required = [...new Set(dto.requiredCharacteristicIds)];
      // Only newly required ones must be live: an item may keep requiring a
      // characteristic deleted since, as projects keep it ticked.
      await this.assertLiveCharacteristics(
        required.filter((c) => !existing.requiredCharacteristicIds.includes(c)),
      );
      patch.requiredCharacteristicIds = required;
    }
    const [row] = await this.db
      .update(eventChecklistItems)
      .set(patch)
      .where(eq(eventChecklistItems.id, id))
      .returning();
    return row;
  }

  /** Soft: tasks it created stay on their projects, as copies. */
  async removeItem(id: string): Promise<void> {
    await this.requireItem(id);
    await this.db
      .update(eventChecklistItems)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(eq(eventChecklistItems.id, id));
  }

  /**
   * The live items that apply to a project with these characteristics ticked:
   * every characteristic an item requires is among them (`<@`), and an item
   * requiring none applies everywhere.
   */
  applicableItems(characteristicIds: string[]): Promise<EventChecklistItem[]> {
    return this.db
      .select()
      .from(eventChecklistItems)
      .where(
        and(
          isNull(eventChecklistItems.deletedAt),
          sql`${eventChecklistItems.requiredCharacteristicIds} <@ ${sql.param(characteristicIds)}::uuid[]`,
        ),
      )
      .orderBy(asc(eventChecklistItems.sortOrder), asc(eventChecklistItems.title));
  }

  /** Items by id, deleted ones included, for reading tasks they created. */
  async itemsByIds(ids: string[]): Promise<Map<string, EventChecklistItem>> {
    if (ids.length === 0) return new Map();
    const rows = await this.db
      .select()
      .from(eventChecklistItems)
      .where(inArray(eventChecklistItems.id, ids));
    return new Map(rows.map((r) => [r.id, r]));
  }

  // ── internals ─────────────────────────────────────────────────────────────

  private async requireCharacteristic(id: string): Promise<void> {
    const [row] = await this.db
      .select({ id: eventCharacteristics.id })
      .from(eventCharacteristics)
      .where(and(eq(eventCharacteristics.id, id), isNull(eventCharacteristics.deletedAt)))
      .limit(1);
    if (!row) throw new NotFoundException("Caractéristique introuvable.");
  }

  private async requireItem(id: string): Promise<EventChecklistItem> {
    const [row] = await this.db
      .select()
      .from(eventChecklistItems)
      .where(and(eq(eventChecklistItems.id, id), isNull(eventChecklistItems.deletedAt)))
      .limit(1);
    if (!row) throw new NotFoundException("Élément de checklist introuvable.");
    return row;
  }

  /** The unique index would refuse it too; this gives the BDE a sentence, not a 500. */
  private async freeName(name: string, exceptId?: string): Promise<string> {
    const clean = name.trim();
    if (!clean) throw new BadRequestException("Le nom est vide.");
    const [clash] = await this.db
      .select({ id: eventCharacteristics.id })
      .from(eventCharacteristics)
      .where(
        and(
          sql`lower(${eventCharacteristics.name}) = lower(${clean})`,
          isNull(eventCharacteristics.deletedAt),
        ),
      )
      .limit(1);
    if (clash && clash.id !== exceptId)
      throw new ConflictException("Cette caractéristique existe déjà.");
    return clean;
  }
}

/** Whether an item still applies to a project (pure, for reading tasks). */
export function itemApplies(
  item: Pick<EventChecklistItem, "requiredCharacteristicIds">,
  ticked: string[],
): boolean {
  return item.requiredCharacteristicIds.every((id) => ticked.includes(id));
}
