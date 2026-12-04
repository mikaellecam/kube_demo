import { ApiProperty, ApiPropertyOptional, OmitType, PartialType } from "@nestjs/swagger";
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  NotEquals,
  ValidateIf,
  ValidateNested,
} from "class-validator";
import { Type } from "class-transformer";
import { IsUploadedMediaPath } from "@common/files/uploaded-media-path.validator";

export const INVENTORY_PHOTO_PREFIX = "/api/inventory/photos/";
/** An A&C's photos, served by its own route (GENERAL-186). */
export const AC_INVENTORY_PHOTO_PREFIX = "/api/my-org/inventory/photos/";

/** One format of an item as sent on creation: its label and starting quantity. */
export class InventoryVariantInputDto {
  @ApiPropertyOptional({ maxLength: 40, example: "1,5 L", nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  label?: string | null;

  @ApiProperty({ minimum: 0 })
  @IsInt()
  @Min(0)
  @Max(1_000_000)
  quantity!: number;
}

export class CreateInventoryItemDto {
  @ApiProperty({ maxLength: 200, example: "Enceinte JBL PartyBox 310" })
  @IsString()
  @MaxLength(200)
  name!: string;

  /**
   * DEPRECATED: items no longer have a description, notes cover it. Still
   * accepted from app builds and dashboard tabs that predate the change, so their
   * saves do not hit a 400: a non-empty value is appended to the notes instead of
   * being lost. Drop once those builds have the OTA.
   */
  @ApiPropertyOptional({ deprecated: true, maxLength: 2000 })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string | null;

  @ApiPropertyOptional({
    description: "From GET /inventory/categories; null for none",
    nullable: true,
  })
  @IsOptional()
  @IsUUID()
  categoryId?: string | null;

  /**
   * DEPRECATED: the free-text category sent by app builds made before categories
   * became a list (the first runtime 1.3.0 preview). Matched to a category by
   * name, case-insensitively; an unknown name leaves the item uncategorised.
   * Ignored when `categoryId` is sent. Drop once those builds have the OTA.
   */
  @ApiPropertyOptional({ deprecated: true, maxLength: 80 })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  category?: string | null;

  @ApiPropertyOptional({ description: "Path returned by POST /inventory/photos" })
  @IsOptional()
  @IsString()
  @IsUploadedMediaPath()
  // Only a photo uploaded through this module: the path decides which route
  // serves it, and only the inventory routes run the read check. The service
  // then holds each scope to its own prefix.
  @Matches(/^\/api\/(my-org\/)?inventory\/photos\//, {
    message: "photoUrl must come from the inventory.",
  })
  photoUrl?: string | null;

  /** The single format's quantity. Required unless `variants` is sent. */
  @ApiPropertyOptional({ minimum: 0 })
  @ValidateIf((o: CreateInventoryItemDto) => o.variants === undefined)
  @IsInt()
  @Min(0)
  @Max(1_000_000)
  quantity?: number;

  /** The formats to start with (GENERAL-185). Each needs a label when there are several. */
  @ApiPropertyOptional({ type: [InventoryVariantInputDto] })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => InventoryVariantInputDto)
  variants?: InventoryVariantInputDto[];

  @ApiPropertyOptional({ maxLength: 120, example: "Étagère du fond" })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  spot?: string | null;

  // 4000: the description merge (migration 0132) can leave notes longer than
  // 2000, and such an item must stay editable.
  @ApiPropertyOptional({ maxLength: 4000 })
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  notes?: string | null;

  @ApiPropertyOptional({ description: "Owner pôle; null means BDE commun", nullable: true })
  @IsOptional()
  @IsUUID()
  ownerPoleId?: string | null;

  /** A BDE item the A&Cs may see (GENERAL-187); refused on an A&C item. Unchanged when absent. */
  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  visibleToAc?: boolean;

  @ApiProperty()
  @IsUUID()
  storageLocationId!: string;
}

/** Everything but the stock, which only moves through the quantity and format routes. */
export class UpdateInventoryItemDto extends PartialType(
  OmitType(CreateInventoryItemDto, ["quantity", "variants"] as const),
) {}

export class CreateInventoryVariantDto {
  @ApiProperty({ maxLength: 40, example: "1,75 L" })
  @IsString()
  @MaxLength(40)
  label!: string;

  @ApiProperty({ minimum: 0 })
  @IsInt()
  @Min(0)
  @Max(1_000_000)
  quantity!: number;
}

export class RenameInventoryVariantDto {
  @ApiProperty({
    maxLength: 40,
    nullable: true,
    description: "Null only on an item's single format",
  })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  label!: string | null;
}

export class AdjustQuantityDto {
  @ApiProperty({ description: "Signed change, e.g. -2 or 5", example: -1 })
  @IsInt()
  @NotEquals(0)
  @Min(-1_000_000)
  @Max(1_000_000)
  delta!: number;
}

export class CreateStorageLocationDto {
  @ApiProperty({ maxLength: 120, example: "Container" })
  @IsString()
  @MaxLength(120)
  name!: string;

  @ApiPropertyOptional({ maxLength: 2000 })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string | null;
}

export class UpdateStorageLocationDto extends PartialType(CreateStorageLocationDto) {}

export class InventoryCategoryDto {
  @ApiProperty({ maxLength: 60, example: "Sono et lumière" })
  @IsString()
  @MaxLength(60)
  name!: string;
}

/** What GET /api/me and the inventory guard answer for one login. */
export interface InventoryAccess {
  read: boolean;
  write: boolean;
  /** The person's pôle this mandate, to default the owner on a new item. */
  poleId: string | null;
}

export interface InventoryVariantView {
  id: string;
  /** Null only on an item's single format. */
  label: string | null;
  quantity: number;
}

export interface InventoryItemView {
  id: string;
  name: string;
  /** Always null: kept for app builds whose schema still requires the key. */
  description: null;
  /** Live category, or null (none, or one since deleted). */
  categoryId: string | null;
  /** Its name. Kept under this key for app builds that read the old free text. */
  category: string | null;
  photoUrl: string | null;
  /** The sum over the formats. */
  quantity: number;
  /** Its formats, oldest first, then by name. Always at least one. */
  variants: InventoryVariantView[];
  spot: string | null;
  notes: string | null;
  ownerPoleId: string | null;
  ownerPoleName: string | null;
  storageLocationId: string;
  storageLocationName: string;
  /** Seen read-only by the A&Cs (GENERAL-187). Always false on an A&C item. */
  visibleToAc: boolean;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * A BDE item as the A&Cs see it (GENERAL-187): what it is and how many, never
 * where it is stored, whose it is, its notes or its reservations. `photoUrl`
 * points at the A&C photo route.
 */
export interface SharedInventoryItemView {
  id: string;
  name: string;
  category: string | null;
  photoUrl: string | null;
  quantity: number;
  variants: { label: string | null; quantity: number }[];
}

export interface InventoryOptions {
  locations: { id: string; name: string; notes: string | null }[];
  poles: { id: string; name: string }[];
  /** Category names, for app builds that predate `categoryList`. */
  categories: string[];
  /** The managed category list, by name. */
  categoryList: { id: string; name: string }[];
  /** The BDE's upcoming events, to tie a reservation to one. */
  events: { id: string; title: string; startsAt: Date; endsAt: Date | null }[];
}

// ── reservations (GENERAL-148) ──────────────────────────────────────────────

export class ReservationLineDto {
  @ApiProperty({ description: "The format reserved (GENERAL-185)" })
  @ValidateIf((o: ReservationLineDto) => o.itemId === undefined)
  @IsUUID()
  variantId?: string;

  /**
   * DEPRECATED: what app builds made before formats send. Accepted for an item
   * with a single format, refused for one with several. Ignored when
   * `variantId` is sent. Drop once those builds have the OTA.
   */
  @ApiPropertyOptional({ deprecated: true })
  @IsOptional()
  @IsUUID()
  itemId?: string;

  @ApiProperty({ minimum: 1 })
  @IsInt()
  @Min(1)
  @Max(1_000_000)
  quantity!: number;
}

export class CreateReservationDto {
  @ApiPropertyOptional({ description: "Reserving pôle; null means BDE commun", nullable: true })
  @IsOptional()
  @IsUUID()
  poleId?: string | null;

  @ApiPropertyOptional({ description: "The event the material is for", nullable: true })
  @IsOptional()
  @IsUUID()
  eventId?: string | null;

  @ApiProperty({ example: "2026-11-12T18:00:00.000Z" })
  @IsDateString({ strict: true }, { message: "La date de début n'est pas valide." })
  startsAt!: string;

  @ApiProperty({ example: "2026-11-13T04:00:00.000Z" })
  @IsDateString({ strict: true }, { message: "La date de fin n'est pas valide." })
  endsAt!: string;

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string | null;

  @ApiProperty({ type: [ReservationLineDto] })
  @IsArray()
  @ArrayMinSize(1, { message: "Ajoute au moins un objet à la réservation." })
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => ReservationLineDto)
  lines!: ReservationLineDto[];
}

export class CloseLineDto {
  @ApiProperty()
  @IsUUID()
  lineId!: string;

  @ApiProperty({ minimum: 0, description: "How many were used up, out of the reserved quantity" })
  @IsInt()
  @Min(0)
  @Max(1_000_000)
  consumedQuantity!: number;
}

export class CloseReservationDto {
  @ApiProperty({ type: [CloseLineDto] })
  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => CloseLineDto)
  lines!: CloseLineDto[];
}

export class ReservationListQueryDto {
  @ApiPropertyOptional({ enum: ["ACTIVE", "ALL"], default: "ACTIVE" })
  @IsOptional()
  @IsIn(["ACTIVE", "ALL"])
  status?: "ACTIVE" | "ALL";
}

export class AvailabilityQueryDto {
  @ApiProperty()
  @IsDateString({ strict: true })
  startsAt!: string;

  @ApiProperty()
  @IsDateString({ strict: true })
  endsAt!: string;
}

export interface ReservationLineView {
  id: string;
  variantId: string;
  variantLabel: string | null;
  itemId: string;
  itemName: string;
  itemPhotoUrl: string | null;
  quantity: number;
  consumedQuantity: number | null;
}

export interface ReservationView {
  id: string;
  poleId: string | null;
  poleName: string | null;
  eventId: string | null;
  eventTitle: string | null;
  startsAt: Date;
  endsAt: Date;
  note: string | null;
  status: "ACTIVE" | "CLOSED" | "CANCELLED";
  createdByName: string | null;
  createdAt: Date;
  closedAt: Date | null;
  closedByName: string | null;
  lines: ReservationLineView[];
}
