import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from "class-validator";

/** Camera viewport for the campus map, shared by the mobile app and dashboard. */
export interface MapViewportDto {
  /** [lng, lat] — MapLibre ordering. */
  center: [number, number];
  zoom: number;
  minZoom: number;
  maxZoom: number;
  /** [west, south, east, north]. */
  bounds: [number, number, number, number];
}

/** The public app-wide settings (read by the mobile app). */
export interface AppSettingsDto {
  bdeWebsiteUrl: string | null;
  /**
   * Mobile forced-update gate: the lowest `Updates.runtimeVersion` allowed in,
   * as `x.y.z`. null means no gate.
   */
  minRuntimeVersion: string | null;
  /**
   * Mobile forced-update gate, OTA level: the lowest `expo.version` allowed in,
   * as `x.y.z`. The app applies the update itself rather than sending anyone to
   * a store. null means no gate.
   */
  minAppVersion: string | null;
  /** null when the BDE hasn't authored a viewport — clients use their own defaults. */
  map: MapViewportDto | null;
}

/**
 * Treasury-owned slice of the settings singleton: the NDF submission
 * kill-switch and the notice shown in place of the form. Deliberately NOT part
 * of `AppSettingsDto` — that one is read by the mobile app, and this is
 * dashboard-internal config served behind the `treasury` grant.
 */
export interface NdfSettingsDto {
  blocked: boolean;
  message: string | null;
  url: string | null;
}

export class MapViewportInputDto {
  @ApiProperty({ description: "[lng, lat] — MapLibre ordering", example: [3.51302, 50.32328] })
  @IsArray()
  @ArrayMinSize(2)
  @ArrayMaxSize(2)
  @IsNumber({}, { each: true })
  center!: [number, number];

  @ApiProperty({ description: "Initial zoom", example: 16 })
  @IsNumber()
  @Min(0)
  @Max(22)
  zoom!: number;

  @ApiProperty({ description: "Zoom floor — keeps the pan clamp engaged", example: 15.5 })
  @IsNumber()
  @Min(0)
  @Max(22)
  minZoom!: number;

  @ApiProperty({ description: "Zoom ceiling", example: 18 })
  @IsNumber()
  @Min(0)
  @Max(22)
  maxZoom!: number;

  @ApiProperty({
    description: "[west, south, east, north] — must stay inside the basemap extent",
    example: [3.50773, 50.31747, 3.51831, 50.3291],
  })
  @IsArray()
  @ArrayMinSize(4)
  @ArrayMaxSize(4)
  @IsNumber({}, { each: true })
  bounds!: [number, number, number, number];
}

export class UpdateAppSettingsDto {
  @ApiPropertyOptional({
    description: "Public BDE website — opened from the mobile Paramètres screen. Empty clears it.",
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  bdeWebsiteUrl?: string;

  @ApiPropertyOptional({
    description:
      "Lowest mobile runtimeVersion allowed in, as x.y.z. Older installs are held behind " +
      "a blocking update screen. Empty clears the gate.",
    example: "1.1.0",
  })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  minRuntimeVersion?: string;

  @ApiPropertyOptional({
    description:
      "Lowest mobile expo.version allowed in, as x.y.z. Makes an OTA mandatory: older " +
      "bundles are held while the app downloads and applies it. Empty clears the gate.",
    example: "1.0.14",
  })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  minAppVersion?: string;

  @ApiPropertyOptional({
    type: MapViewportInputDto,
    description: "Campus-map camera. Omit to leave unchanged; null clears it (clients fall back).",
    nullable: true,
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => MapViewportInputDto)
  map?: MapViewportInputDto | null;
}

/**
 * The three charter clocks. Every field is optional to SEND (omit to leave a
 * value alone) and nullable to STORE (null turns that clock off), which is the
 * distinction `IsOptional` alone cannot make.
 */
export class UpdateCharterLimitsDto {
  @ApiPropertyOptional({
    description: "How long a validated charter lasts, in days. null: it does not expire.",
    nullable: true,
    example: 365,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(3650)
  validityDays?: number | null;

  @ApiPropertyOptional({
    description: "Days between the deadline and writes stopping. null: writes never stop.",
    nullable: true,
    example: 30,
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(3650)
  graceDays?: number | null;

  @ApiPropertyOptional({
    description: "Runway for an org that has never signed, in days. null: no clock on it.",
    nullable: true,
    example: 60,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(3650)
  onboardingDays?: number | null;
}
