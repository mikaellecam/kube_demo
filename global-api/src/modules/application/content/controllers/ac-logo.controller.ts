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
 * Serves A&C logo images. **Public** by design: logos are public branding shown
 * to students in the mobile app, which loads them as plain `<Image>` URLs with
 * no auth header. Filenames are random UUIDs and only *approved* logo URLs are
 * surfaced (via the directory), so listing-by-guess isn't a real exposure.
 */
@ApiTags("associations-and-clubs")
@Controller("application/ac-logos")
@SkipRateLimit()
export class AcLogoController {
  constructor(private readonly files: FilesService) {}

  @Get(":filename")
  @Public()
  @ApiOperation({ summary: "Serve an A&C logo image (public)" })
  async serve(@Param("filename") filename: string, @Res() res: Response): Promise<void> {
    const ext = filename.slice(filename.lastIndexOf(".")).toLowerCase();
    const stream = await this.files.openBucketStream("ac-logos", filename);
    res.setHeader("Content-Type", CONTENT_TYPE_BY_EXT[ext] ?? "application/octet-stream");
    // Without this a browser may sniff past the declared type and execute an
    // upload as HTML on this origin.
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "public, max-age=86400");
    stream.pipe(res);
  }
}
