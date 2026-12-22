import { app, nativeImage } from 'electron';
import { promises as fs } from 'fs';
import { randomUUID } from 'crypto';
import path from 'path';
import { fetchRemoteFile } from './remote-file';
import type { ManifestVariant } from '$shared/types';

interface CoverageImage {
  url: string;
  /** Build of the region's model; a new build can come with a new image. */
  build: number;
}

// "family/region" -> image. Filled only from birda manifests, so the
// birda-map:// protocol can never be pointed at an arbitrary URL by the
// renderer (no SSRF).
const images = new Map<string, CoverageImage>();

// One in-flight fetch per family/region, so several rows showing the same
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
  for (const { region, model_url: modelUrl, build } of variants) {
    if (region && URL.canParse(modelUrl)) {
      images.set(key(family, region), { url: new URL('coverage.png', modelUrl).href, build: build ?? 0 });
    }
  }
}

/** Decodes a downloaded image and encodes it again at the stored size, so only image data is kept. */
function toStoredPng(download: Buffer): Buffer {
  const image = nativeImage.createFromBuffer(download);
  const { width, height } = image.getSize();
  if (image.isEmpty() || width > MAX_SIDE || height > MAX_SIDE) throw new Error('Not a usable image');
  return image.resize({ width: STORED_WIDTH, quality: 'best' }).toPNG();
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
  const name = `${region}.b${image.build}.png`;
  const file = path.join(dir, name);
  try {
    await fs.access(file);
    return file;
  } catch {
    // Not cached yet; fetch it below.
  }

  const pending = inFlight.get(mapKey);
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
      inFlight.delete(mapKey);
    }
  })();
  inFlight.set(mapKey, fetchAndCache);
  return fetchAndCache;
}
