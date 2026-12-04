import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  Min,
  MinLength,
} from "class-validator";

/** The surfaces a menu entry can belong to. */
export const APP_MENU_SCREENS = ["MENU", "PROFIL"] as const;
export type AppMenuScreen = (typeof APP_MENU_SCREENS)[number];

/**
 * Presentation values, per screen. MENU's TILE covers both tile shapes: the icon
 * decides which (see the schema). BANNER and SEARCH are the two seeded
 * singletons at the top of the hub.
 */
export const APP_MENU_VARIANTS: Record<AppMenuScreen, readonly string[]> = {
  MENU: ["TILE", "BANNER", "SEARCH"],
  PROFIL: ["PLAIN", "GOLD", "DANGER"],
};
export const ALL_APP_MENU_VARIANTS = [
  ...APP_MENU_VARIANTS.MENU,
  ...APP_MENU_VARIANTS.PROFIL,
] as const;

/**
 * A destination is either an in-app route or an external https URL. Anything
 * else is refused at the boundary: this string is handed to the mobile router
 * and to the in-app browser, so "javascript:" and friends never get stored.
 * The mobile app additionally drops hrefs it does not recognise, which is what
 * keeps an old installed build from landing on the "Unmatched Route" screen.
 *
 * The `(?!\/)` matters: without it a protocol-relative "//evil.com" reads as an
 * in-app path here and as a remote host to anything that resolves it.
 */
export const HREF_PATTERN = /^(\/(?!\/)[\w()[\]\-./]*|https:\/\/[^\s]+)$/;
/** "fa6:tags" / "ion:card" — family prefix + glyph name. */
export const ICON_PATTERN = /^(fa6|ion):[a-z0-9-]+$/;

/** One menu entry, as returned to the dashboard and the mobile app. */
export interface AppMenuItemDto {
  id: string;
  screen: AppMenuScreen;
  key: string;
  label: string;
  icon: string | null;
  variant: string;
  href: string | null;
  isVisible: boolean;
  sortOrder: number;
}

/** `?screen=` filter on the admin list. */
export class AppMenuListQueryDto {
  @ApiProperty({ enum: APP_MENU_SCREENS })
  @IsIn(APP_MENU_SCREENS)
  screen!: AppMenuScreen;
}

export class CreateAppMenuItemDto {
  @ApiProperty({ enum: APP_MENU_SCREENS })
  @IsIn(APP_MENU_SCREENS)
  screen!: AppMenuScreen;

  @ApiProperty({ description: "Stable slug. Cannot be changed afterwards." })
  @IsString()
  @Matches(/^[a-z0-9-]+$/, {
    message: "L'identifiant ne peut contenir que des minuscules, des chiffres et des tirets.",
  })
  @MaxLength(64)
  key!: string;

  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  label!: string;

  @ApiPropertyOptional({ description: 'Icon, e.g. "fa6:tags" or "ion:card".' })
  @IsOptional()
  @IsString()
  @Matches(ICON_PATTERN, { message: "Icône invalide." })
  icon?: string;

  @ApiProperty({ enum: ALL_APP_MENU_VARIANTS })
  @IsIn(ALL_APP_MENU_VARIANTS)
  variant!: string;

  @ApiPropertyOptional({ description: "In-app route, or an https:// URL." })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  @Matches(HREF_PATTERN, {
    message: "La destination doit être une page de l'application ou une adresse https://.",
  })
  href?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isVisible?: boolean;
}

/** Partial update. `screen` and `key` are immutable (the app keys its gates off them). */
export class UpdateAppMenuItemDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  label?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Matches(ICON_PATTERN, { message: "Icône invalide." })
  icon?: string | null;

  @ApiPropertyOptional({ enum: ALL_APP_MENU_VARIANTS })
  @IsOptional()
  @IsIn(ALL_APP_MENU_VARIANTS)
  variant?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  @Matches(HREF_PATTERN, {
    message: "La destination doit être une page de l'application ou une adresse https://.",
  })
  href?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isVisible?: boolean;

  @ApiPropertyOptional({ description: "Manual order (lower = first)." })
  @IsOptional()
  @IsInt()
  @Min(0)
  sortOrder?: number;
}

/** Full reorder of one screen: the ids in their new order. */
export class ReorderAppMenuDto {
  @ApiProperty({ enum: APP_MENU_SCREENS })
  @IsIn(APP_MENU_SCREENS)
  screen!: AppMenuScreen;

  @ApiProperty({ type: [String], description: "All of the screen's entry ids, in display order." })
  @IsArray()
  @IsUUID("4", { each: true })
  orderedIds!: string[];
}
