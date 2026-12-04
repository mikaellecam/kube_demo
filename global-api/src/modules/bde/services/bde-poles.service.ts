import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { and, eq, isNotNull, isNull, desc, type SQL } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { FilesService } from "@common/files/files.service";
import { bdePoles, type BdePole } from "../entities/bde-pole.schema";
import { BdePoleListStatus, CreateBdePoleDto, UpdateBdePoleDto } from "../dto/bde-pole.dto";
import { SpendingEntitiesService } from "@modules/organizations/services/spending-entities.service";

const ALLOWED_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];

function slugify(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

@Injectable()
export class BdePolesService {
  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly spendingEntities: SpendingEntitiesService,
    private readonly files: FilesService,
  ) {}

  async list(status: BdePoleListStatus = BdePoleListStatus.ACTIVE): Promise<BdePole[]> {
    const conditions: SQL[] = [];
    if (status === BdePoleListStatus.ACTIVE) conditions.push(isNull(bdePoles.deletedAt));
    if (status === BdePoleListStatus.ARCHIVED) conditions.push(isNotNull(bdePoles.deletedAt));
    return this.db
      .select()
      .from(bdePoles)
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(desc(bdePoles.isBureau), bdePoles.name);
  }

  async findById(id: string): Promise<BdePole> {
    const [row] = await this.db
      .select()
      .from(bdePoles)
      .where(and(eq(bdePoles.id, id), isNull(bdePoles.deletedAt)))
      .limit(1);
    if (!row) throw new NotFoundException(`Pôle ${id} not found`);
    return row;
  }

  async create(dto: CreateBdePoleDto, userId: string): Promise<BdePole> {
    const slug = dto.slug ?? slugify(dto.name);
    if (!slug) throw new BadRequestException("Could not derive a slug from name");
    const [row] = await this.db
      .insert(bdePoles)
      .values({ name: dto.name.trim(), slug })
      .returning();
    if (!row.isBureau) {
      await this.spendingEntities.createOrgLineForPole(row.id, row.name, userId);
    }
    return row;
  }

  async update(id: string, dto: UpdateBdePoleDto): Promise<BdePole> {
    const existing = await this.findById(id);
    if (existing.isBureau && dto.name) {
      throw new ForbiddenException("Cannot rename the bureau");
    }
    const slug = dto.slug ?? (dto.name ? slugify(dto.name) : undefined);
    const [row] = await this.db
      .update(bdePoles)
      .set({
        ...(dto.name !== undefined && { name: dto.name.trim() }),
        ...(slug !== undefined && { slug }),
        updatedAt: new Date(),
      })
      .where(eq(bdePoles.id, id))
      .returning();
    return row;
  }

  async archive(id: string, userId: string): Promise<void> {
    const existing = await this.findById(id);
    if (existing.isBureau) {
      throw new ForbiddenException("The bureau cannot be archived");
    }
    await this.db
      .update(bdePoles)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(eq(bdePoles.id, id));
    await this.spendingEntities.archiveOrgLineForPole(id, userId);
  }

  async restore(id: string, userId: string): Promise<BdePole> {
    const [row] = await this.db
      .update(bdePoles)
      .set({ deletedAt: null, updatedAt: new Date() })
      .where(eq(bdePoles.id, id))
      .returning();
    if (!row) throw new NotFoundException(`Pôle ${id} not found`);
    await this.spendingEntities.restoreOrgLineForPole(id, userId);
    return row;
  }

  /** Set (or clear, with `null`) a pôle's team photo. */
  async setPhoto(id: string, photoUrl: string | null): Promise<BdePole> {
    await this.findById(id);
    const [row] = await this.db
      .update(bdePoles)
      .set({ photoUrl, updatedAt: new Date() })
      .where(and(eq(bdePoles.id, id), isNull(bdePoles.deletedAt)))
      .returning();
    return row;
  }

  /** Validate + store a team photo. Returns its relative public URL. */
  async uploadPhoto(file: Express.Multer.File): Promise<{ url: string }> {
    if (!file) throw new BadRequestException("Aucun fichier reçu.");
    if (!ALLOWED_IMAGE_TYPES.includes(file.mimetype)) {
      throw new BadRequestException("Format non supporté (PNG, JPEG, WEBP ou GIF).");
    }
    const stored = await this.files.saveFile("bde-team", file, "image");
    return { url: `/api/application/team-images/${stored.filename}` };
  }
}
