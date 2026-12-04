import { Inject, Injectable, NotFoundException } from "@nestjs/common";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import {
  treasuryNoteColumns,
  treasuryNotes,
  type TreasuryNote,
  type TreasuryNoteColumn,
} from "../entities/treasury-note.schema";
import {
  CreateNoteColumnDto,
  CreateNoteDto,
  UpdateNoteColumnDto,
  UpdateNoteDto,
} from "../dto/treasury-note.dto";

export type NoteView = Omit<TreasuryNote, "deletedAt">;
export interface NoteColumnView extends Omit<TreasuryNoteColumn, "deletedAt"> {
  notes: NoteView[];
}

/**
 * Owns `treasury_note_columns` and `treasury_notes` (GENERAL-205): one board,
 * shared by the BDE treasurers. Access is the controller's (treasury READ to
 * read, WRITE to edit); there is no per-note ownership.
 */
@Injectable()
export class TreasuryNotesService {
  constructor(@Inject(DATABASE_CONNECTION) private readonly db: Database) {}

  async board(): Promise<NoteColumnView[]> {
    const [columns, notes] = await Promise.all([
      this.db
        .select()
        .from(treasuryNoteColumns)
        .where(isNull(treasuryNoteColumns.deletedAt))
        .orderBy(asc(treasuryNoteColumns.position), asc(treasuryNoteColumns.createdAt)),
      this.db
        .select()
        .from(treasuryNotes)
        .where(isNull(treasuryNotes.deletedAt))
        .orderBy(asc(treasuryNotes.position), asc(treasuryNotes.createdAt)),
    ]);
    // A note of a deleted column was deleted with it, so every live note has a live column.
    return columns.map((column) => ({
      ...withoutDeletedAt(column),
      notes: notes.filter((n) => n.columnId === column.id).map(withoutDeletedAt),
    }));
  }

  async createColumn(dto: CreateNoteColumnDto): Promise<NoteColumnView> {
    const [{ max }] = await this.db
      .select({ max: sql<number | null>`max(${treasuryNoteColumns.position})` })
      .from(treasuryNoteColumns)
      .where(isNull(treasuryNoteColumns.deletedAt));
    const [row] = await this.db
      .insert(treasuryNoteColumns)
      .values({ title: dto.title.trim(), position: (max ?? 0) + 1 })
      .returning();
    return { ...withoutDeletedAt(row), notes: [] };
  }

  async updateColumn(
    id: string,
    dto: UpdateNoteColumnDto,
  ): Promise<Omit<TreasuryNoteColumn, "deletedAt">> {
    await this.requireColumn(id);
    const patch: Partial<typeof treasuryNoteColumns.$inferInsert> = { updatedAt: new Date() };
    if (dto.title !== undefined) patch.title = dto.title.trim();
    if (dto.position !== undefined) patch.position = dto.position;
    const [row] = await this.db
      .update(treasuryNoteColumns)
      .set(patch)
      .where(eq(treasuryNoteColumns.id, id))
      .returning();
    return withoutDeletedAt(row);
  }

  /** Deletes the column and every note in it. */
  async removeColumn(id: string): Promise<void> {
    await this.requireColumn(id);
    const now = new Date();
    await this.db.transaction(async (tx) => {
      await tx
        .update(treasuryNotes)
        .set({ deletedAt: now, updatedAt: now })
        .where(and(eq(treasuryNotes.columnId, id), isNull(treasuryNotes.deletedAt)));
      await tx
        .update(treasuryNoteColumns)
        .set({ deletedAt: now, updatedAt: now })
        .where(eq(treasuryNoteColumns.id, id));
    });
  }

  async createNote(dto: CreateNoteDto): Promise<NoteView> {
    await this.requireColumn(dto.columnId);
    const [row] = await this.db
      .insert(treasuryNotes)
      .values({
        columnId: dto.columnId,
        title: dto.title.trim(),
        body: dto.body ?? "",
        vaultUrl: dto.vaultUrl || null,
        position: await this.endOfColumn(dto.columnId),
      })
      .returning();
    return withoutDeletedAt(row);
  }

  async updateNote(id: string, dto: UpdateNoteDto): Promise<NoteView> {
    const existing = await this.requireNote(id);
    const patch: Partial<typeof treasuryNotes.$inferInsert> = { updatedAt: new Date() };
    if (dto.title !== undefined) patch.title = dto.title.trim();
    if (dto.body !== undefined) patch.body = dto.body;
    if (dto.vaultUrl !== undefined) patch.vaultUrl = dto.vaultUrl || null;
    if (dto.position !== undefined) patch.position = dto.position;
    if (dto.columnId !== undefined && dto.columnId !== existing.columnId) {
      await this.requireColumn(dto.columnId);
      patch.columnId = dto.columnId;
      // Moved to another column without a position: it lands at the end there.
      if (dto.position === undefined) patch.position = await this.endOfColumn(dto.columnId);
    }
    const [row] = await this.db
      .update(treasuryNotes)
      .set(patch)
      .where(eq(treasuryNotes.id, id))
      .returning();
    return withoutDeletedAt(row);
  }

  async removeNote(id: string): Promise<void> {
    await this.requireNote(id);
    const now = new Date();
    await this.db
      .update(treasuryNotes)
      .set({ deletedAt: now, updatedAt: now })
      .where(eq(treasuryNotes.id, id));
  }

  private async requireColumn(id: string): Promise<TreasuryNoteColumn> {
    const [row] = await this.db
      .select()
      .from(treasuryNoteColumns)
      .where(and(eq(treasuryNoteColumns.id, id), isNull(treasuryNoteColumns.deletedAt)));
    if (!row) throw new NotFoundException("Colonne introuvable.");
    return row;
  }

  private async requireNote(id: string): Promise<TreasuryNote> {
    const [row] = await this.db
      .select()
      .from(treasuryNotes)
      .where(and(eq(treasuryNotes.id, id), isNull(treasuryNotes.deletedAt)));
    if (!row) throw new NotFoundException("Note introuvable.");
    return row;
  }

  private async endOfColumn(columnId: string): Promise<number> {
    const [{ max }] = await this.db
      .select({ max: sql<number | null>`max(${treasuryNotes.position})` })
      .from(treasuryNotes)
      .where(and(eq(treasuryNotes.columnId, columnId), isNull(treasuryNotes.deletedAt)));
    return (max ?? 0) + 1;
  }
}

function withoutDeletedAt<T extends { deletedAt: Date | null }>(row: T): Omit<T, "deletedAt"> {
  const { deletedAt: _, ...rest } = row;
  return rest;
}
