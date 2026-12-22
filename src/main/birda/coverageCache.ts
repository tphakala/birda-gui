import { app, nativeImage } from 'electron';
import { promises as fs } from 'fs';
import { createHash, randomUUID } from 'crypto';
import path from 'path';
import { fetchRemoteFile } from './remote-file';
import type { ManifestVariant } from '$shared/types';

interface CoverageImage {
  url: string;
  /** Name of the cached file. It changes with the region's model file, since a new one can come with a new image. */
  file: string;
}

// "family/region" -> image. Filled only from birda manifests, so the
// birda-map:// protocol can never be pointed at an arbitrary URL by the
// renderer (no SSRF).
const images = new Map<string, CoverageImage>();

// One in-flight fetch per cached file, so several rows showing the same
// region share a single download and write instead of racing.
const inFlight = new Map<string, Promise<string | null>>();

const MAX_BYTES = 4 * 1024 * 1024;
const MAX_SIDE = 4096;
const TIMEOUT_MS = 20_000;
/** The gallery shows the images 64 px wide at most; this leaves room for a dense display. */
const STORED_WIDTH = 320;

const key = (family: string, region: string): string => `${family}/${region}`;
const cacheDir = (): string => path.join(app.getPath('userData'), 'coverage-cache');

// family/region reach here from the renderer via the birda-map:// URL. The
// lookup in images already gates on names birda reported, but reject any
// path-bearing segment before it can touch the filesystem (defense in depth).
const isUnsafeSegment = (s: string): boolean => s.includes('/') || s.includes('\\') || s.includes('..');

/** Notes where each region's coverage image is: coverage.png beside its model file (birda docs/json-output.md). */
export function registerCoverageImages(family: string, variants: ManifestVariant[]): void {
  for (const { region, model_url: modelUrl } of variants) {
    if (region && URL.canParse(modelUrl)) {
      const digest = createHash('sha256').update(modelUrl).digest('hex').slice(0, 16);
      images.set(key(family, region), {
        url: new URL('coverage.png', modelUrl).href,
        file: `${region}.${digest}.png`,
      });
    }
  }
}

/** Width and height from the header of a PNG file; null for anything else. */
function pngSize(file: Buffer): { width: number; height: number } | null {
  // The signature, then the length and name of the header, always the first chunk.
  if (file.length < 24 || file.toString('latin1', 0, 16) !== '\x89PNG\r\n\x1a\n\0\0\0\rIHDR') return null;
  return { width: file.readUInt32BE(16), height: file.readUInt32BE(20) };
}

/** Decodes a downloaded image and encodes it again at the stored size, so only image data is kept. */
function toStoredPng(download: Buffer): Buffer {
  // Checked before decoding: a file of a few KB can hold an image of hundreds of MB.
  const size = pngSize(download);
  if (!size || size.width > MAX_SIDE || size.height > MAX_SIDE) throw new Error('Not a usable image');
  const image = nativeImage.createFromBuffer(download);
  if (image.isEmpty()) throw new Error('Not a usable image');
  // Only ever smaller: scaling a narrow image up would make it many times as high.
  return (size.width > STORED_WIDTH ? image.resize({ width: STORED_WIDTH, quality: 'best' }) : image).toPNG();
}

/**
 * Return the on-disk path to a region's cached coverage image, fetching and
 * caching it on first request. Returns null when the region is unknown or the
 * fetch fails, so the renderer shows its placeholder.
 */
export async function getCoveragePath(family: string, region: string): Promise<string | null> {
  if (isUnsafeSegment(family) || isUnsafeSegment(region)) return null;
  const mapKey = key(family, region);
  const image = images.get(mapKey);
  if (!image) return null;

  const dir = path.join(cacheDir(), family);
  const file = path.join(dir, image.file);
  try {
    await fs.access(file);
    return file;
  } catch {
    // Not cached yet; fetch it below.
  }

  const pending = inFlight.get(file);
  if (pending) return pending;

  const fetchAndCache = (async (): Promise<string | null> => {
    try {
      const png = toStoredPng(await fetchRemoteFile(image.url, { maxBytes: MAX_BYTES, timeoutMs: TIMEOUT_MS }));
      // eslint-disable-next-line security/detect-non-literal-fs-filename
      await fs.mkdir(dir, { recursive: true });
      // Unique temp name then atomic rename: an interrupted or interleaved write
      // must never leave a truncated file that fs.access then serves forever.
      const tmp = `${file}.${randomUUID()}.tmp`;
      // eslint-disable-next-line security/detect-non-literal-fs-filename
      await fs.writeFile(tmp, png);
      // eslint-disable-next-line security/detect-non-literal-fs-filename
      await fs.rename(tmp, file);
      return file;
    } catch (e) {
      console.warn(`No coverage image for ${mapKey}: ${(e as Error).message}`);
      return null;
    } finally {
      inFlight.delete(file);
    }
  })();
  inFlight.set(file, fetchAndCache);
  return fetchAndCache;
}
