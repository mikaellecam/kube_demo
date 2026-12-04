import { Inject, Injectable, NotFoundException } from "@nestjs/common";
import { and, asc, eq, isNull } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { bdeRoles, type BdeRole } from "../entities/bde-role.schema";
import { bdePoleMembers } from "../entities/bde-pole-member.schema";
import { CreateBdeRoleDto, UpdateBdeRoleDto } from "../dto/bde-role.dto";

@Injectable()
export class BdeRolesService {
  constructor(@Inject(DATABASE_CONNECTION) private readonly db: Database) {}

  async list(): Promise<BdeRole[]> {
    return this.db
      .select()
      .from(bdeRoles)
      .where(isNull(bdeRoles.deletedAt))
      .orderBy(bdeRoles.scope, asc(bdeRoles.sortOrder), bdeRoles.name);
  }

  async findById(id: string): Promise<BdeRole> {
    const [row] = await this.db
      .select()
      .from(bdeRoles)
      .where(and(eq(bdeRoles.id, id), isNull(bdeRoles.deletedAt)))
      .limit(1);
    if (!row) throw new NotFoundException(`Role ${id} not found`);
    return row;
  }

  async create(dto: CreateBdeRoleDto): Promise<BdeRole> {
    const [row] = await this.db
      .insert(bdeRoles)
      .values({
        name: dto.name.trim(),
        scope: dto.scope,
        sortOrder: dto.sortOrder ?? 0,
      })
      .returning();
    return row;
  }

  async update(id: string, dto: UpdateBdeRoleDto): Promise<BdeRole> {
    await this.findById(id);
    const [row] = await this.db
      .update(bdeRoles)
      .set({
        ...(dto.name !== undefined && { name: dto.name.trim() }),
        ...(dto.sortOrder !== undefined && { sortOrder: dto.sortOrder }),
        updatedAt: new Date(),
      })
      .where(eq(bdeRoles.id, id))
      .returning();
    return row;
  }

  async remove(id: string): Promise<void> {
    await this.findById(id);
    await this.db
      .update(bdePoleMembers)
      .set({ roleId: null, updatedAt: new Date() })
      .where(eq(bdePoleMembers.roleId, id));
    await this.db
      .update(bdeRoles)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(eq(bdeRoles.id, id));
  }
}
