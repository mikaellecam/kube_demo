import {
  ArrayMinSize,
  IsArray,
  IsEnum,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import type { BuildingGeometry } from "../entities/campus-building.schema";

export enum BuildingCategory {
  INSA = "INSA",
  UTILITY = "UTILITY",
  OTHER = "OTHER",
}

/** Register a building that wasn't seeded — its footprint is captured from the
 *  basemap tile (client-side) and sent here. Defaults to category OTHER. */
export class CreateCampusBuildingDto {
  @ApiProperty({ description: "GeoJSON Polygon/MultiPolygon footprint." })
  @IsObject()
  geometry!: BuildingGeometry;

  @ApiPropertyOptional({ enum: BuildingCategory })
  @IsOptional()
  @IsEnum(BuildingCategory)
  category?: BuildingCategory;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  name?: string;
}

/** Partial update of a campus building — its highlight category and/or name. */
export class UpdateCampusBuildingDto {
  @ApiPropertyOptional({ enum: BuildingCategory })
  @IsOptional()
  @IsEnum(BuildingCategory)
  category?: BuildingCategory;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  name?: string;
}

/**
 * Merge split footprints into the target building: its geometry becomes the
 * combined (union) shape and the `absorbedIds` are removed. The combined geometry
 * is computed client-side (turf) and sent here; the server persists + deletes.
 */
export class MergeBuildingsDto {
  @ApiProperty({ type: [String], description: "Building ids absorbed (removed) by the merge." })
  @IsArray()
  @ArrayMinSize(1)
  @IsUUID("4", { each: true })
  absorbedIds!: string[];

  @ApiProperty({ description: "The combined GeoJSON Polygon/MultiPolygon geometry." })
  @IsObject()
  geometry!: BuildingGeometry;
}

/** One building as a GeoJSON Feature. `id` is also in `properties` so map
 *  clients can read/filter it (GeoJSON feature ids aren't string-addressable). */
export interface BuildingFeature {
  type: "Feature";
  id: string;
  properties: { id: string; name: string | null; category: BuildingCategory };
  geometry: BuildingGeometry;
}

export interface BuildingFeatureCollection {
  type: "FeatureCollection";
  features: BuildingFeature[];
}
