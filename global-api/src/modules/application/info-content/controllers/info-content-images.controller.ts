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
 * Serves info-card cover images. **Public** by design, like A&C logos and map
 * markers: loaded by the mobile app as plain `<Image>` URLs with no auth header.
 * Filenames are random UUIDs and only surfaced through the (authed) content feed.
 */
@ApiTags("application")
@Controller("application/info-content-images")
@SkipRateLimit()
export class InfoContentImagesController {
  constructor(private readonly files: FilesService) {}

  @Get(":filename")
  @Public()
  @ApiOperation({ summary: "Serve an info-card cover image (public)" })
  async serve(@Param("filename") filename: string, @Res() res: Response): Promise<void> {
    const ext = filename.slice(filename.lastIndexOf(".")).toLowerCase();
    const stream = await this.files.openBucketStream("info-content", filename);
    res.setHeader("Content-Type", CONTENT_TYPE_BY_EXT[ext] ?? "application/octet-stream");
    // Without this a browser may sniff past the declared type and execute an
    // upload as HTML on this origin.
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "public, max-age=86400");
    stream.pipe(res);
  }
}
