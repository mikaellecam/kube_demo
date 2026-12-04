import {
  IsBoolean,
  IsDateString,
  IsEmail,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from "class-validator";
import { Transform, Type } from "class-transformer";
import { ApiProperty, ApiPropertyOptional, PartialType } from "@nestjs/swagger";
import { IsUploadedMediaPath } from "@common/files/uploaded-media-path.validator";
import { MAP_BOUNDS } from "@common/geo/map-bounds";
import type { DuplicateCandidate } from "../services/coloc-duplicates";

export const COLOC_REVISION_STATUSES = ["PENDING", "APPROVED", "REJECTED"] as const;
export type ColocRevisionStatus = (typeof COLOC_REVISION_STATUSES)[number];

export const COLOC_OFFER_KINDS = ["FULL_ROTATION", "ROOM_TO_FILL"] as const;
export type ColocOfferKind = (typeof COLOC_OFFER_KINDS)[number];

/** How many people one offer can look for. A coloc rarely has more rooms. */
export const MAX_OFFER_PLACES = 10;

const OUTSIDE_MAP =
  "Cette adresse est hors de la zone de la carte (agglomération de Valenciennes).";

/**
 * Accepts what a student pastes ("@handle", "instagram.com/handle/") and keeps
 * the bare handle. Empty clears the field.
 */
function toInstagramHandle({ value }: { value: unknown }): unknown {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  if (trimmed === "") return null;
  const fromUrl = /instagram\.com\/([^/?#]+)/i.exec(trimmed)?.[1];
  return (fromUrl ?? trimmed).replace(/^@/, "");
}

/** What a student sends for review, and what the BDE may correct before approving. */
export class ColocContentDto {
  @ApiProperty({ minLength: 2, maxLength: 60 })
  @IsString()
  @MinLength(2, { message: "Le nom de la coloc doit faire au moins 2 caractères." })
  @MaxLength(60, { message: "Le nom de la coloc ne peut pas dépasser 60 caractères." })
  name!: string;

  @ApiPropertyOptional({ nullable: true, maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500, { message: "La description ne peut pas dépasser 500 caractères." })
  description?: string | null;

  @ApiPropertyOptional({ nullable: true, description: "From POST /application/colocs/logo" })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  @IsUploadedMediaPath()
  logoUrl?: string | null;

  @ApiPropertyOptional({ nullable: true, description: "Instagram handle, with or without @" })
  @IsOptional()
  @Transform(toInstagramHandle)
  @IsString()
  @Matches(/^[A-Za-z0-9._]{1,30}$/, { message: "Ce compte Instagram n'est pas valide." })
  instagram?: string | null;

  @ApiProperty({ description: "Geocoded label, from GET /application/colocs/geocode" })
  @IsString()
  @MinLength(5)
  @MaxLength(200)
  addressLabel!: string;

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

export class SetColocVisibilityDto {
  @ApiProperty({ description: "Pin + full address shown to every student" })
  @IsBoolean()
  showOnMap!: boolean;
}

export class ApproveColocRevisionDto {
  @ApiPropertyOptional({ type: ColocContentDto, description: "Corrected content, if any" })
  @IsOptional()
  @ValidateNested()
  @Type(() => ColocContentDto)
  content?: ColocContentDto;
}

export class RejectColocRevisionDto {
  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  reason!: string;
}

export class UpdateColocAdminDto extends PartialType(ColocContentDto) {
  @ApiPropertyOptional({ description: "BDE moderation: hide from every student" })
  @IsOptional()
  @IsBoolean()
  isHidden?: boolean;
}

export class ColocRevisionQueryDto {
  @ApiPropertyOptional({ enum: COLOC_REVISION_STATUSES })
  @IsOptional()
  @IsIn(COLOC_REVISION_STATUSES)
  status?: ColocRevisionStatus;
}

export class GeocodeQueryDto {
  @ApiProperty({ minLength: 3, maxLength: 200 })
  @IsString()
  @MinLength(3)
  @MaxLength(200)
  q!: string;
}

/** An offer: the owner publishes it, no validation (GENERAL-142). */
export class ColocOfferInputDto {
  @ApiProperty({ minimum: 1, maximum: MAX_OFFER_PLACES })
  @IsInt()
  @Min(1, { message: "Indique au moins une place." })
  @Max(MAX_OFFER_PLACES, { message: `Pas plus de ${MAX_OFFER_PLACES} places par annonce.` })
  places!: number;

  @ApiProperty({ description: "YYYY-MM-DD" })
  @IsDateString({ strict: true }, { message: "La date n'est pas valide." })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: "La date n'est pas valide." })
  availableFrom!: string;

  @ApiProperty({ enum: COLOC_OFFER_KINDS })
  @IsIn(COLOC_OFFER_KINDS)
  kind!: ColocOfferKind;
}

export class UpdateColocOfferAdminDto extends PartialType(ColocOfferInputDto) {}

/** Hand my coloc to another student, found by any of their addresses (GENERAL-143). */
export class ColocTransferRequestDto {
  @ApiProperty({ description: "Personal, school or BDE address of a student with an account" })
  @IsEmail({}, { message: "Cette adresse e-mail n'est pas valide." })
  @MaxLength(200)
  email!: string;
}

export interface ColocOfferDto {
  id: string;
  places: number;
  /** YYYY-MM-DD */
  availableFrom: string;
  kind: ColocOfferKind;
  createdAt: string;
}

/** A coloc as every student sees it. The address only when the owner shows it. */
export interface ColocPublicDto {
  id: string;
  name: string;
  description: string | null;
  logoUrl: string | null;
  instagram: string | null;
  addressLabel: string | null;
  lat: number | null;
  lng: number | null;
  /** The open offer, if the coloc is looking for people. */
  offer: ColocOfferDto | null;
}

/** A transfer as the two people involved see it. */
export interface ColocTransferDto {
  id: string;
  colocId: string;
  colocName: string;
  /**
   * The owner's name, for the recipient. Null on the owner's side: an email
   * typed by the owner must not tell them whose address it is before that
   * person accepts. They see the address they typed.
   */
  otherName: string | null;
  recipientEmail: string;
  createdAt: string;
}

export interface ColocRevisionDto {
  id: string;
  colocId: string | null;
  status: ColocRevisionStatus;
  name: string;
  description: string | null;
  logoUrl: string | null;
  instagram: string | null;
  addressLabel: string;
  lat: number;
  lng: number;
  createdAt: string;
  reviewedAt: string | null;
  rejectionReason: string | null;
}

/** The owner's own coloc: everything, plus the state of their request. */
export interface MyColocDto {
  coloc:
    | (Omit<ColocPublicDto, "addressLabel" | "lat" | "lng"> & {
        addressLabel: string;
        lat: number;
        lng: number;
        showOnMap: boolean;
        isHidden: boolean;
      })
    | null;
  /** The request awaiting validation (the "Validation du contenu" badge). */
  pending: ColocRevisionDto | null;
  /** Shown until a later request is approved or sent. `request` is what was
   *  refused, so the app can reopen the form with it instead of a blank one. */
  lastRejection: {
    reason: string | null;
    reviewedAt: string | null;
    request: ColocRevisionDto;
  } | null;
  /** My coloc's transfer waiting for the recipient's answer. */
  outgoingTransfer: ColocTransferDto | null;
  /** Colocs someone wants to hand me, waiting for my answer. */
  incomingTransfers: ColocTransferDto[];
}

export interface ColocStudentDto {
  id: string;
  firstName: string;
  lastName: string;
  promotion: string | null;
  schoolEmail: string | null;
  personalEmail: string | null;
  bdeEmail: string | null;
}

export interface ColocAdminDto {
  id: string;
  name: string;
  description: string | null;
  logoUrl: string | null;
  instagram: string | null;
  addressLabel: string;
  lat: number;
  lng: number;
  showOnMap: boolean;
  isHidden: boolean;
  owner: ColocStudentDto;
  pendingRevisionId: string | null;
  offer: ColocOfferDto | null;
  createdAt: string;
  updatedAt: string;
}

/** One row of the BDE validation queue, with what a reviewer needs to decide. */
export interface ColocReviewDto extends ColocRevisionDto {
  student: ColocStudentDto;
  /** The live coloc an edit would change, null for a creation. */
  live: ColocAdminDto | null;
  duplicates: DuplicateCandidate[];
}

export interface GeocodeResultDto {
  label: string;
  lat: number;
  lng: number;
}
