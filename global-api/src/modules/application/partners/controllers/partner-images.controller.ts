import { Controller, Get, Param, Res } from "@nestjs/common";
import { ApiOperation, ApiTags } from "@nestjs/swagger";
import type { Response } from "express";
import { Public } from "@common/auth/decorators/public.decorator";
import { FilesService } from "@common/files/files.service";
import { SkipRateLimit } from "@common/throttler/throttling";

const CONTENT_TYPE_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

/**
 * Serves partner logos. **Public** by design: like A&C logos and place photos,
 * these are loaded by the mobile app as plain `<Image>` URLs with no auth header.
 * Filenames are random UUIDs and only surfaced through the (authed) partner feed.
 *
 * Note this stays public even for a `cotisantsOnly` partner: the logo was never
 * the gated thing, the promo code is, and that never leaves the JSON.
 */
@ApiTags("partners")
@Controller("application/partner-images")
@SkipRateLimit()
export class PartnerImagesController {
  constructor(private readonly files: FilesService) {}

  @Get(":filename")
  @Public()
  @ApiOperation({ summary: "Serve a partner logo (public)" })
  async serve(@Param("filename") filename: string, @Res() res: Response): Promise<void> {
    const ext = filename.slice(filename.lastIndexOf(".")).toLowerCase();
    const stream = await this.files.openBucketStream("partners", filename);
    res.setHeader("Content-Type", CONTENT_TYPE_BY_EXT[ext] ?? "application/octet-stream");
    // Without this a browser may sniff past the declared type and execute an
    // upload as HTML on this origin.
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "public, max-age=86400");
    stream.pipe(res);
  }
}
