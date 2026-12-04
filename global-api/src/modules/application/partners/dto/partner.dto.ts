import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  IsArray,
  IsBoolean,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUrl,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from "class-validator";
import { IsUploadedMediaPath } from "@common/files/uploaded-media-path.validator";
import { MAP_BOUNDS } from "@common/geo/map-bounds";
import { PARTNER_OFFER_LIMITS } from "../services/partner-offers";

/** A category as it appears on a partner (the mobile chips and the admin picker). */
export interface PartnerCategoryRefDto {
  id: string;
  slug: string;
  name: string;
}

/**
 * One offer as returned to a client. Shape-identical to the stored
 * `PartnerOffer`, except that `code` may have been blanked by the cotisant gate
 * — see `codeLocked` on {@link PartnerPublicDto}.
 */
export interface PartnerOfferDto {
  id: string;
  label: string;
  code: string | null;
  details?: string;
  startsAt?: string;
  endsAt?: string;
}

/** Where the partner is, as picked from GET /application/colocs/geocode. */
export interface PartnerAddress {
  label: string;
  lat: number;
  lng: number;
}

/** What a student's app receives. Expired offers are already filtered out. */
export interface PartnerPublicDto {
  id: string;
  name: string;
  logoUrl: string | null;
  description: string;
  websiteUrl: string | null;
  /** Null ⇔ no pin on the carte. */
  address: PartnerAddress | null;
  categories: PartnerCategoryRefDto[];
  /**
   * True ⇔ this partner is cotisants-only and the caller has not paid. Every
   * offer's `code` is then null. The app needs this flag because "no code for
   * this offer" and "you may not see this code" both arrive as `code: null`,
   * and they render very differently.
   */
  codeLocked: boolean;
  offers: PartnerOfferDto[];
}

/** What the dashboard receives: everything, including drafts and dead offers. */
export interface PartnerAdminDto {
  id: string;
  name: string;
  logoUrl: string | null;
  description: string;
  websiteUrl: string | null;
  address: PartnerAddress | null;
  cotisantsOnly: boolean;
  categories: PartnerCategoryRefDto[];
  offers: PartnerOfferDto[];
  sortOrder: number;
  isPublished: boolean;
}

/**
 * Offer input. Also normalized server-side by `normalizePartnerOffers`, which
 * owns the rules class-validator cannot express (stable ids, the
 * `endsAt >= startsAt` window, dropping label-less rows).
 */
export class PartnerOfferInputDto {
  @ApiPropertyOptional({ description: "Omit on a new offer; the server assigns one." })
  @IsOptional()
  @IsString()
  id?: string;

  @ApiProperty({ example: "-15% en magasin" })
  @IsString()
  @MinLength(1)
  @MaxLength(PARTNER_OFFER_LIMITS.maxLabelLength)
  label!: string;

  @ApiPropertyOptional({ description: "Null or omitted for a show-your-card offer." })
  @IsOptional()
  @IsString()
  @MaxLength(PARTNER_OFFER_LIMITS.maxCodeLength)
  code?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(PARTNER_OFFER_LIMITS.maxDetailsLength)
  details?: string;

  @ApiPropertyOptional({ description: "Inclusive start, AAAA-MM-JJ." })
  @IsOptional()
  @IsString()
  startsAt?: string;

  @ApiPropertyOptional({ description: "Inclusive end, AAAA-MM-JJ." })
  @IsOptional()
  @IsString()
  endsAt?: string;
}

const OUTSIDE_MAP =
  "Cette adresse est hors de la zone de la carte (agglomération de Valenciennes).";

export class PartnerAddressDto implements PartnerAddress {
  @ApiProperty({ description: "Geocoded label, from GET /application/colocs/geocode" })
  @IsString()
  @MinLength(5)
  @MaxLength(200)
  label!: string;

  @ApiProperty()
  @IsNumber()
  @Min(MAP_BOUNDS.south, { message: OUTSIDE_MAP })
  @Max(MAP_BOUNDS.north, { message: OUTSIDE_MAP })
  lat!: number;

  @ApiProperty()
  @IsNumber()
  @Min(MAP_BOUNDS.west, { message: OUTSIDE_MAP })
  @Max(MAP_BOUNDS.east, { message: OUTSIDE_MAP })
  lng!: number;
}

export class CreatePartnerDto {
  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(160)
  name!: string;

  @ApiPropertyOptional({ description: "Relative URL of the logo (from POST .../image)." })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  @IsUploadedMediaPath()
  logoUrl?: string;

  @ApiPropertyOptional({ description: "Markdown shown when the card is expanded." })
  @IsOptional()
  @IsString()
  @MaxLength(20000)
  description?: string;

  @ApiPropertyOptional({ description: "Partner site or Instagram, opened in the in-app browser." })
  @IsOptional()
  @IsUrl({ protocols: ["http", "https"], require_protocol: true })
  @MaxLength(500)
  websiteUrl?: string;

  @ApiPropertyOptional({
    type: PartnerAddressDto,
    nullable: true,
    description: "Pin on the carte. Null removes it.",
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => PartnerAddressDto)
  address?: PartnerAddressDto | null;

  @ApiPropertyOptional({ description: "Withhold the promo codes from non-cotisants." })
  @IsOptional()
  @IsBoolean()
  cotisantsOnly?: boolean;

  @ApiPropertyOptional({ type: [PartnerOfferInputDto] })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => PartnerOfferInputDto)
  offers?: PartnerOfferInputDto[];

  @ApiPropertyOptional({ type: [String], description: "Category ids (max 3)." })
  @IsOptional()
  @IsArray()
  @IsUUID("4", { each: true })
  categoryIds?: string[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isPublished?: boolean;
}

/** Partial update. Categories move through PUT :id/categories, not here. */
export class UpdatePartnerDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(160)
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  @IsUploadedMediaPath()
  logoUrl?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(20000)
  description?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUrl({ protocols: ["http", "https"], require_protocol: true })
  @MaxLength(500)
  websiteUrl?: string;

  @ApiPropertyOptional({
    type: PartnerAddressDto,
    nullable: true,
    description: "Pin on the carte. Null removes it.",
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => PartnerAddressDto)
  address?: PartnerAddressDto | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  cotisantsOnly?: boolean;

  @ApiPropertyOptional({ type: [PartnerOfferInputDto] })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => PartnerOfferInputDto)
  offers?: PartnerOfferInputDto[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isPublished?: boolean;

  @ApiPropertyOptional({ description: "Manual order (lower = first)." })
  @IsOptional()
  @IsInt()
  @Min(0)
  sortOrder?: number;
}

/** Replace a partner's full category set. */
export class SetPartnerCategoriesDto {
  @ApiProperty({ type: [String] })
  @IsArray()
  @IsUUID("4", { each: true })
  categoryIds!: string[];
}

/** Full reorder: every live partner id, in display order. */
export class ReorderPartnersDto {
  @ApiProperty({ type: [String], description: "All live partner ids, in display order." })
  @IsArray()
  @IsUUID("4", { each: true })
  orderedIds!: string[];
}
