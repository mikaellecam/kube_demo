import { ApiPropertyOptional } from "@nestjs/swagger";
import { IsBoolean, IsOptional, IsString, MaxLength } from "class-validator";

/** The "Renouvelle ta cotisation" page content (list + detail share the shape). */
export interface CotisationRenewalDto {
  title: string;
  body: string;
  onlinePaymentEnabled: boolean;
  onlinePaymentUrl: string | null;
  onlinePaymentLabel: string | null;
}

export class UpdateCotisationRenewalDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  title?: string;

  @ApiPropertyOptional({ description: "Markdown instructions shown on the page." })
  @IsOptional()
  @IsString()
  @MaxLength(5000)
  body?: string;

  @ApiPropertyOptional({ description: "Show the online-payment CTA (HelloAsso/Stripe link)." })
  @IsOptional()
  @IsBoolean()
  onlinePaymentEnabled?: boolean;

  @ApiPropertyOptional({ description: "The payment page URL (opened in the browser)." })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  onlinePaymentUrl?: string;

  @ApiPropertyOptional({ description: "CTA button label (defaults to « Cotiser en ligne »)." })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  onlinePaymentLabel?: string;
}
