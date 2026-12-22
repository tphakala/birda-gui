import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ManifestVariant } from '$shared/types';

const h = vi.hoisted(() => ({
  userData: '',
  fetchRemoteFile: vi.fn<(url: string) => Promise<Buffer>>(),
  image: { empty: false, width: 1600, height: 1200 },
}));
vi.mock('electron', () => ({
  app: { getPath: () => h.userData },
  nativeImage: {
    createFromBuffer: (buffer: Buffer) => ({
      isEmpty: () => h.image.empty,
      getSize: () => ({ width: h.image.width, height: h.image.height }),
      resize: ({ width }: { width: number }) => ({ toPNG: () => Buffer.from(`${width}:${buffer.toString()}`) }),
    }),
  },
}));
vi.mock('./remote-file', () => ({ fetchRemoteFile: h.fetchRemoteFile }));

const { getCoveragePath, registerCoverageImages } = await import('./coverageCache');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'birda-coverage-'));
let run = 0;
const variant = (region: string | undefined, build?: number): ManifestVariant => ({
  id: 'fp32',
  group_order: 0,
  model_url: `https://huggingface.co/x/resolve/main/regional/${region}/model-b${build}.onnx`,
  labels_url: 'https://x/labels.txt',
  ...(region !== undefined && { region }),
  ...(build !== undefined && { build }),
});

beforeEach(() => {
  h.userData = path.join(root, String(run++));
  h.fetchRemoteFile.mockReset().mockResolvedValue(Buffer.from('png'));
  h.image = { empty: false, width: 1600, height: 1200 };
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
    expect(first).toBe(path.join(h.userData, 'coverage-cache', 'birdnet', 'nordic.b2.png'));
    expect(second).toBe(first);
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- under a fresh temp dir
    expect(fs.readFileSync(first ?? '', 'utf8')).toBe('320:png');
    await getCoveragePath('birdnet', 'nordic');
    expect(h.fetchRemoteFile.mock.calls.map(([url]) => url)).toEqual([
      'https://huggingface.co/x/resolve/main/regional/nordic/coverage.png',
    ]);
  });

  it('fetches again for a new build of the region', async () => {
    registerCoverageImages('birdnet', [variant('nordic', 2)]);
    await getCoveragePath('birdnet', 'nordic');
    registerCoverageImages('birdnet', [variant('nordic', 3)]);
    expect(await getCoveragePath('birdnet', 'nordic')).toMatch(/nordic\.b3\.png$/);
    expect(h.fetchRemoteFile).toHaveBeenCalledTimes(2);
  });

  it('stores nothing for a failed download or an unusable image, and tries again next time', async () => {
    registerCoverageImages('birdnet', [variant('nordic', 2)]);
    h.fetchRemoteFile.mockRejectedValueOnce(new Error('offline'));
    expect(await getCoveragePath('birdnet', 'nordic')).toBeNull();
    h.image.empty = true;
    expect(await getCoveragePath('birdnet', 'nordic')).toBeNull();
    h.image = { empty: false, width: 5000, height: 10 };
    expect(await getCoveragePath('birdnet', 'nordic')).toBeNull();
    h.image = { empty: false, width: 1600, height: 1200 };
    expect(await getCoveragePath('birdnet', 'nordic')).not.toBeNull();
  });

  it('fetches nothing for a region birda did not list, or a name with a path in it', async () => {
    registerCoverageImages('birdnet', [variant('../nordic', 1)]);
    expect(await getCoveragePath('birdnet', 'atlantis')).toBeNull();
    expect(await getCoveragePath('birdnet', '../nordic')).toBeNull();
    expect(h.fetchRemoteFile).not.toHaveBeenCalled();
  });
});
