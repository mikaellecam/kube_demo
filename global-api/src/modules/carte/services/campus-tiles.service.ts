import { Injectable, Logger } from "@nestjs/common";
import { readFile, stat } from "node:fs/promises";
import { gunzipSync, brotliDecompressSync } from "node:zlib";
import * as path from "node:path";
import { PMTiles, type RangeResponse, type Source } from "pmtiles";

const MAP_DIR = path.resolve(process.env.MAP_DIR ?? "map");
const PMTILES_PATH = path.join(MAP_DIR, "basemap.pmtiles");

function toArrayBuffer(b: Buffer): ArrayBuffer {
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
}

/** pmtiles Compression enum: 0 Unknown, 1 None, 2 Gzip, 3 Brotli. Node zlib.
 *  Returns a Promise (the DecompressFunc contract) though the work is sync. */
function decompress(buf: ArrayBuffer, compression: number): Promise<ArrayBuffer> {
  if (compression === 0 || compression === 1) return Promise.resolve(buf);
  if (compression === 2) return Promise.resolve(toArrayBuffer(gunzipSync(Buffer.from(buf))));
  if (compression === 3)
    return Promise.resolve(toArrayBuffer(brotliDecompressSync(Buffer.from(buf))));
  return Promise.reject(new Error(`Unsupported PMTiles compression ${compression}`));
}

/** Serves the whole (small) campus pmtiles from memory. */
class BufferSource implements Source {
  constructor(
    private readonly ab: ArrayBuffer,
    private readonly key: string,
  ) {}
  getKey() {
    return this.key;
  }
  getBytes(offset: number, length: number): Promise<RangeResponse> {
    return Promise.resolve({ data: this.ab.slice(offset, offset + length) });
  }
}

/**
 * Reads standard XYZ vector tiles out of `basemap.pmtiles` (MAP_DIR volume) so
 * the map clients can use a plain `tiles: [...]` vector source. MapLibre Native
 * has no `pmtiles://` protocol (only maplibre-gl JS does, via addProtocol), so
 * serving XYZ here is what makes the basemap render on mobile. The archive is
 * small (~a few MB) — cached in memory, reloaded when the file's mtime changes.
 */
@Injectable()
export class CampusTilesService {
  private readonly logger = new Logger(CampusTilesService.name);
  private cache: { mtimeMs: number; archive: PMTiles } | null = null;

  private async archive(): Promise<PMTiles | null> {
    let info;
    try {
      info = await stat(PMTILES_PATH);
    } catch {
      return null; // basemap not generated/mounted yet
    }
    if (this.cache && this.cache.mtimeMs === info.mtimeMs) return this.cache.archive;
    const buf = await readFile(PMTILES_PATH);
    const archive = new PMTiles(
      new BufferSource(toArrayBuffer(buf), PMTILES_PATH),
      undefined,
      decompress,
    );
    this.cache = { mtimeMs: info.mtimeMs, archive };
    this.logger.log(`Loaded basemap.pmtiles (${(buf.length / 1024 / 1024).toFixed(1)} MB)`);
    return archive;
  }

  /** Decompressed MVT for z/x/y, or null if the archive or tile is absent. */
  async getTile(z: number, x: number, y: number): Promise<Buffer | null> {
    const archive = await this.archive();
    if (!archive) return null;
    const tile = await archive.getZxy(z, x, y);
    return tile ? Buffer.from(tile.data) : null;
  }

  /**
   * Geographic extent actually covered by the archive, as [west, south, east,
   * north], or null when the basemap isn't mounted (dev, or a fresh volume).
   *
   * Read from the PMTiles header, so it tracks whatever region the basemap was
   * last clipped to — this is what makes the "camera bounds ⊆ tiles" invariant
   * enforceable instead of hand-synced against build-campus-basemap.sh.
   */
  async getExtent(): Promise<[number, number, number, number] | null> {
    const archive = await this.archive();
    if (!archive) return null;
    const h = await archive.getHeader();
    return [h.minLon, h.minLat, h.maxLon, h.maxLat];
  }
}
