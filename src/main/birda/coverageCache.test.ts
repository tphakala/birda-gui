import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ManifestVariant } from '$shared/types';

const h = vi.hoisted(() => ({
  userData: '',
  fetchRemoteFile: vi.fn<(url: string) => Promise<Buffer>>(),
  /** What Electron makes of a file: an image that cannot be decoded is empty. */
  createFromBuffer: vi.fn((buffer: Buffer) => ({
    isEmpty: () => buffer.toString('latin1').endsWith('broken'),
    getSize: () => ({ width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) }),
    resize: ({ width }: { width: number }) => ({ toPNG: () => Buffer.from(`${width} px wide`) }),
    toPNG: () => Buffer.from('as it was'),
  })),
}));
vi.mock('electron', () => ({
  app: { getPath: () => h.userData },
  nativeImage: { createFromBuffer: h.createFromBuffer },
}));
vi.mock('./remote-file', () => ({ fetchRemoteFile: h.fetchRemoteFile }));

const { getCoveragePath, registerCoverageImages } = await import('./coverageCache');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'birda-coverage-'));
let run = 0;
const variant = (region: string | undefined, build?: number, version = '3.0.1'): ManifestVariant => ({
  id: 'fp32',
  group_order: 0,
  model_url: `https://huggingface.co/x/resolve/main/regional/${region}/model-v${version}-b${build}.onnx`,
  labels_url: 'https://x/labels.txt',
  ...(region !== undefined && { region }),
  ...(build !== undefined && { build }),
});

/** The start of a PNG file of this size, and whatever follows. */
function png(width: number, height: number, rest = ''): Buffer {
  const size = Buffer.alloc(8);
  size.writeUInt32BE(width, 0);
  size.writeUInt32BE(height, 4);
  return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n\0\0\0\rIHDR', 'latin1'), size, Buffer.from(rest)]);
}

beforeEach(() => {
  h.userData = path.join(root, String(run++));
  h.fetchRemoteFile.mockReset().mockResolvedValue(png(1600, 1200));
  h.createFromBuffer.mockClear();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe('getCoveragePath', () => {
  it('fetches the image beside the model once, stores it re-encoded, and reuses it', async () => {
    registerCoverageImages('birdnet', [variant('nordic', 2), variant(undefined, 1)]);
    const [first, second] = await Promise.all([
      getCoveragePath('birdnet', 'nordic'),
      getCoveragePath('birdnet', 'nordic'),
    ]);
    expect(path.dirname(first ?? '')).toBe(path.join(h.userData, 'coverage-cache', 'birdnet'));
    expect(second).toBe(first);
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- under a fresh temp dir
    expect(fs.readFileSync(first ?? '', 'utf8')).toBe('320 px wide');
    await getCoveragePath('birdnet', 'nordic');
    expect(h.fetchRemoteFile.mock.calls.map(([url]) => url)).toEqual([
      'https://huggingface.co/x/resolve/main/regional/nordic/coverage.png',
    ]);
  });

  it('fetches again for a new build of the region', async () => {
    registerCoverageImages('birdnet', [variant('nordic', 2)]);
    const old = await getCoveragePath('birdnet', 'nordic');
    registerCoverageImages('birdnet', [variant('nordic', 3)]);
    expect(await getCoveragePath('birdnet', 'nordic')).not.toBe(old);
    expect(h.fetchRemoteFile).toHaveBeenCalledTimes(2);
  });

  it('fetches again for a new version of the model at the same build', async () => {
    registerCoverageImages('birdnet', [variant('nordic', 1, '3.0.1')]);
    const old = await getCoveragePath('birdnet', 'nordic');
    registerCoverageImages('birdnet', [variant('nordic', 1, '3.0.2')]);
    expect(await getCoveragePath('birdnet', 'nordic')).not.toBe(old);
    expect(h.fetchRemoteFile).toHaveBeenCalledTimes(2);
  });

  it('stores nothing for a failed download or an unusable image, and tries again next time', async () => {
    registerCoverageImages('birdnet', [variant('nordic', 2)]);
    h.fetchRemoteFile.mockRejectedValueOnce(new Error('offline'));
    expect(await getCoveragePath('birdnet', 'nordic')).toBeNull();
    h.fetchRemoteFile.mockResolvedValueOnce(png(1600, 1200, 'broken'));
    expect(await getCoveragePath('birdnet', 'nordic')).toBeNull();
    expect(await getCoveragePath('birdnet', 'nordic')).not.toBeNull();
  });

  it.each([
    ['too wide', png(5000, 10)],
    ['too high', png(10, 5000)],
    // A JPEG with an empty comment, which would pass for an image of 0 x 0.
    ['no PNG', Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xfe]), Buffer.alloc(40)])],
    ['cut off', png(1600, 1200).subarray(0, 20)],
  ])('refuses an image that is %s without decoding it', async (_problem, file) => {
    registerCoverageImages('birdnet', [variant('nordic', 2)]);
    h.fetchRemoteFile.mockResolvedValue(file);
    expect(await getCoveragePath('birdnet', 'nordic')).toBeNull();
    expect(h.createFromBuffer).not.toHaveBeenCalled();
  });

  it('does not scale a small image up', async () => {
    registerCoverageImages('birdnet', [variant('nordic', 2)]);
    h.fetchRemoteFile.mockResolvedValue(png(1, 1024));
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- under a fresh temp dir
    expect(fs.readFileSync((await getCoveragePath('birdnet', 'nordic')) ?? '', 'utf8')).toBe('as it was');
  });

  it('fetches nothing for a region birda did not list, or a name with a path in it', async () => {
    registerCoverageImages('birdnet', [variant('../nordic', 1)]);
    expect(await getCoveragePath('birdnet', 'atlantis')).toBeNull();
    expect(await getCoveragePath('birdnet', '../nordic')).toBeNull();
    expect(h.fetchRemoteFile).not.toHaveBeenCalled();
  });
});
