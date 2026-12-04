import { ConflictException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { and, asc, eq, isNotNull, isNull, type SQL } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { filieres, type Filiere } from "../entities/filiere.schema";
import { CreateFiliereDto, FiliereQueryDto, UpdateFiliereDto } from "../dto/filiere.dto";

@Injectable()
export class FilieresService {
  constructor(@Inject(DATABASE_CONNECTION) private readonly db: Database) {}

  async list(query: FiliereQueryDto): Promise<Filiere[]> {
    const conditions: SQL[] = [isNull(filieres.deletedAt)];
    if (!query.includeArchived) {
      conditions.push(isNull(filieres.archivedAt));
    }
    if (query.programType) {
      conditions.push(eq(filieres.programType, query.programType));
    }

    return this.db
      .select()
      .from(filieres)
      .where(and(...conditions))
      .orderBy(asc(filieres.name), asc(filieres.programType));
  }

  async findById(id: string): Promise<Filiere> {
    const [row] = await this.db
      .select()
      .from(filieres)
      .where(and(eq(filieres.id, id), isNull(filieres.deletedAt)))
      .limit(1);
    if (!row) throw new NotFoundException(`Filière ${id} not found`);
    return row;
  }

  async findByCode(code: string): Promise<Filiere | null> {
    const trimmed = code.trim();
    if (!trimmed) return null;
    const [row] = await this.db
      .select()
      .from(filieres)
      .where(
        and(eq(filieres.code, trimmed), isNull(filieres.deletedAt), isNull(filieres.archivedAt)),
      )
      .limit(1);
    return row ?? null;
  }

  async create(dto: CreateFiliereDto): Promise<Filiere> {
    try {
      const [row] = await this.db
        .insert(filieres)
        .values({
          name: dto.name.trim(),
          code: dto.code?.trim() || null,
          programType: dto.programType,
        })
        .returning();
      return row;
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new ConflictException(
          `A filière named "${dto.name}" already exists for programme ${dto.programType}`,
        );
      }
      throw err;
    }
  }

  async update(id: string, dto: UpdateFiliereDto): Promise<Filiere> {
    await this.findById(id);
    try {
      const [row] = await this.db
        .update(filieres)
        .set({
          ...(dto.name !== undefined && { name: dto.name.trim() }),
          ...(dto.code !== undefined && { code: dto.code?.trim() || null }),
          ...(dto.programType !== undefined && { programType: dto.programType }),
          updatedAt: new Date(),
        })
        .where(and(eq(filieres.id, id), isNull(filieres.deletedAt)))
        .returning();
      return row;
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new ConflictException(
          "Another filière with the same name and programme already exists",
        );
      }
      throw err;
    }
  }

  async archive(id: string): Promise<Filiere> {
    await this.findById(id);
    const [row] = await this.db
      .update(filieres)
      .set({ archivedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(filieres.id, id), isNull(filieres.deletedAt), isNull(filieres.archivedAt)))
      .returning();
    if (!row) throw new ConflictException(`Filière ${id} is already archived`);
    return row;
  }

  async restore(id: string): Promise<Filiere> {
    await this.findById(id);
    const [row] = await this.db
      .update(filieres)
      .set({ archivedAt: null, updatedAt: new Date() })
      .where(and(eq(filieres.id, id), isNull(filieres.deletedAt), isNotNull(filieres.archivedAt)))
      .returning();
    if (!row) throw new ConflictException(`Filière ${id} is not archived`);
    return row;
  }

  /**
   * Validate an FK provided by another module (cotisants, rosters).
   * Returns the resolved row or throws if the id is unknown/archived.
   */
  async assertAssignable(id: string): Promise<Filiere> {
    const row = await this.findById(id);
    if (row.archivedAt) {
      throw new ConflictException(`Filière ${id} is archived and cannot be assigned`);
    }
    return row;
  }
}

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: string }).code === "23505"
  );
}
