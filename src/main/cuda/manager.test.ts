import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  port: 0,
  userData: '',
  // Sees each response before the code under test does.
  seeResponse: vi.fn<(res: http.IncomingMessage) => void>(),
}));

vi.mock('electron', () => ({ app: { getPath: () => h.userData, getGPUInfo: vi.fn() } }));
// Node's own client, sent to the test server instead of the host in the address.
vi.mock('node:https', () => ({
  default: {
    get: (url: string, options: http.RequestOptions, onResponse: (res: http.IncomingMessage) => void) =>
      http.get({ ...options, host: '127.0.0.1', port: h.port, path: new URL(url).pathname }, (res) => {
        h.seeResponse(res);
        onResponse(res);
      }),
  },
}));

const {
  cancelDownload,
  downloadCudaLibs,
  downloadError,
  getCudaDownloadSize,
  getCudaLibsDir,
  getCudaStatus,
  removeUnfinishedDownload,
  CudaDownloadCancelledError,
} = await import('./manager');

describe('downloadError', () => {
  it('reports any error after a Cancel as the cancel, such as the stream aborting', () => {
    const aborted = Object.assign(new Error('aborted'), { code: 'ECONNRESET' });
    expect(downloadError(aborted, true)).toBeInstanceOf(CudaDownloadCancelledError);
  });

  it('keeps the error of a download that was not cancelled', () => {
    const err = new Error('getaddrinfo ENOTFOUND');
    expect(downloadError(err, false)).toBe(err);
    expect(downloadError('text', false)).toEqual(new Error('text'));
  });
});

describe('with a download server', () => {
  const MANIFEST = Buffer.from(JSON.stringify({ assets: { cuda_libs: { 'linux-x64': 'cuda.tar.gz' } } }));
  // Two empty blocks are a tar archive without files, so a download that gets this far is installed.
  const ARCHIVE = gzipSync(Buffer.alloc(1024));
  const RELEASE = Buffer.from(JSON.stringify({ assets: [{ name: 'cuda.tar.gz', size: 1500 }] }));
  const hostPlatform = process.platform;
  const setPlatform = (value: string) =>
    Object.defineProperty(process, 'platform', { value, configurable: true, enumerable: true });

  const files = new Map([
    ['manifest.json', MANIFEST],
    ['cuda.tar.gz', ARCHIVE],
    ['v1.8.1', RELEASE],
  ]);
  // How much of each file the server sends: nothing of one that is not here, and no end to one that is cut short.
  let sent = new Map<string, number>();
  let requested: string[] = [];
  const server = http.createServer((req, res) => {
    const file = path.basename(req.url ?? '');
    requested.push(file);
    const body = files.get(file);
    const length = sent.get(file);
    if (body === undefined || length === undefined) return;
    // GitHub's API answers only clients that name themselves.
    if (body === RELEASE && req.headers['user-agent'] !== 'birda-gui') {
      res.writeHead(403).end();
      return;
    }
    res.writeHead(200, { 'content-length': body.length });
    if (length >= body.length) res.end(body);
    else res.write(body.subarray(0, length));
  });
  const all = Infinity;
  beforeAll(async () => {
    h.userData = fs.mkdtempSync(path.join(os.tmpdir(), 'birda-gui-cuda-'));
    // CUDA libraries exist for Linux and Windows only.
    setPlatform('linux');
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    h.port = (server.address() as AddressInfo).port;
  });

  afterAll(() => {
    setPlatform(hostPlatform);
    server.closeAllConnections();
    server.close();
    fs.rmSync(h.userData, { recursive: true, force: true });
  });

  /** Starts a download and resolves with 'installed' or its error, so one that ends early fails the test rather than the process. */
  const download = (onProgress: Parameters<typeof downloadCudaLibs>[1]): Promise<unknown> => {
    requested = [];
    return downloadCudaLibs('1.8.1', onProgress).then(
      () => 'installed',
      (err: unknown) => err,
    );
  };

  const expectCancelled = async (outcome: Promise<unknown>) => {
    expect(await outcome).toBeInstanceOf(CudaDownloadCancelledError);
    expect((await getCudaStatus()).download).toBeNull();
    // No part of the archive is left behind.
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    expect(fs.existsSync(path.join(getCudaLibsDir(), 'cuda.tar.gz'))).toBe(false);
  };

  it.each([
    { stage: 'the manifest request is not answered', manifest: undefined, archive: undefined },
    { stage: 'the manifest stops halfway', manifest: 9, archive: undefined },
    { stage: 'the archive request is not answered', manifest: all, archive: undefined },
    { stage: 'the archive stops halfway', manifest: all, archive: 4 },
  ])('ends the download at once when $stage', async ({ manifest, archive }) => {
    sent = new Map();
    if (manifest !== undefined) sent.set('manifest.json', manifest);
    if (archive !== undefined) sent.set('cuda.tar.gz', archive);
    const progress = vi.fn();
    const outcome = download(progress);
    await vi.waitFor(
      () => {
        expect(requested).toContain(manifest === all ? 'cuda.tar.gz' : 'manifest.json');
        if (archive !== undefined) {
          expect(progress).toHaveBeenCalledWith({
            downloadedBytes: archive,
            totalBytes: ARCHIVE.length,
            phase: 'downloading',
          });
        }
      },
      { timeout: 4000 },
    );

    expect(cancelDownload()).toBe(true);
    await expectCancelled(outcome);
  });

  it('keeps the installed libraries when the cancel comes with the last byte of the manifest', async () => {
    const installed = path.join(getCudaLibsDir(), 'libcublas.so');
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    fs.mkdirSync(getCudaLibsDir(), { recursive: true });
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    fs.writeFileSync(installed, '');
    sent = new Map([['manifest.json', all]]);
    h.seeResponse.mockImplementationOnce((res) => res.once('end', cancelDownload));
    await expectCancelled(download(vi.fn()));
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    expect(fs.existsSync(installed)).toBe(true);
    expect(requested).toEqual(['manifest.json']);
  });

  it('still cancels when the last byte has come', async () => {
    sent = new Map([
      ['manifest.json', all],
      ['cuda.tar.gz', all],
    ]);
    let cancelled: boolean | undefined;
    const outcome = download(({ downloadedBytes }) => {
      if (downloadedBytes === ARCHIVE.length) cancelled = cancelDownload();
    });
    await expectCancelled(outcome);
    expect(cancelled).toBe(true);
  });

  it('cancels nothing once the libraries are being extracted', async () => {
    sent = new Map([
      ['manifest.json', all],
      ['cuda.tar.gz', all],
    ]);
    const cancelled: [string, boolean][] = [];
    let status: ReturnType<typeof getCudaStatus> | undefined;
    const outcome = download(({ phase }) => {
      if (phase !== 'downloading') cancelled.push([phase, cancelDownload()]);
      if (phase === 'extracting') status = getCudaStatus();
    });
    expect(await outcome).toBe('installed');
    expect(cancelled).toEqual([
      ['extracting', false],
      ['verifying', false],
    ]);
    // A window that opens now can tell that there is nothing to cancel.
    expect((await status)?.download).toEqual({ downloadedBytes: 0, totalBytes: 0, phase: 'extracting' });
  });

  it.each([
    { left: 'the archive of a download', files: ['birda-cuda-libs-linux-x64-v1.8.1.tar.gz'], kept: false },
    { left: 'half an extraction', files: ['birda-cuda-libs-windows-x64-v1.8.1.zip', 'cudart64_12.dll'], kept: false },
    { left: 'libraries of an older release', files: ['.cuda-version', 'libcublas.so'], kept: true },
    {
      left: 'installed libraries next to their archive',
      files: ['.cuda-version', 'birda-cuda-libs-windows-x64-v1.8.1.zip'],
      kept: true,
    },
    { left: 'libraries put there by hand', files: ['libcublas.so'], kept: true },
  ])('at start, a folder with $left is kept: $kept', ({ files, kept }) => {
    const dir = getCudaLibsDir();
    fs.rmSync(dir, { recursive: true, force: true });
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    fs.mkdirSync(dir, { recursive: true });
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    for (const file of files) fs.writeFileSync(path.join(dir, file), '');

    removeUnfinishedDownload();
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    expect(fs.existsSync(dir)).toBe(kept);
  });

  // Root may remove anything, and Windows has no such modes.
  it.skipIf(hostPlatform === 'win32' || process.getuid?.() === 0)(
    'keeps the archive while something next to it cannot be removed, so the next start tries again',
    () => {
      const dir = getCudaLibsDir();
      const archive = path.join(dir, 'birda-cuda-libs-linux-x64-v1.8.1.tar.gz');
      const locked = path.join(dir, 'locked');
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      fs.rmSync(dir, { recursive: true, force: true });
      // eslint-disable-next-line security/detect-non-literal-fs-filename
      fs.mkdirSync(locked, { recursive: true });
      // eslint-disable-next-line security/detect-non-literal-fs-filename
      for (const file of [archive, path.join(locked, 'libcublas.so')]) fs.writeFileSync(file, '');
      // eslint-disable-next-line security/detect-non-literal-fs-filename
      fs.chmodSync(locked, 0o500);
      try {
        removeUnfinishedDownload();
        // eslint-disable-next-line security/detect-non-literal-fs-filename
        expect(fs.existsSync(archive)).toBe(true);
        expect(warn).toHaveBeenCalledOnce();
      } finally {
        // eslint-disable-next-line security/detect-non-literal-fs-filename
        fs.chmodSync(locked, 0o700);
        warn.mockRestore();
      }
      removeUnfinishedDownload();
      // eslint-disable-next-line security/detect-non-literal-fs-filename
      expect(fs.existsSync(dir)).toBe(false);
    },
  );

  it('has nothing to cancel when no download is running', () => {
    expect(cancelDownload()).toBe(false);
  });

  it("asks GitHub for the archive's size under the name of the app", async () => {
    sent = new Map([
      ['manifest.json', all],
      ['v1.8.1', all],
    ]);
    expect(await getCudaDownloadSize('1.8.1')).toBe(1500);
  });
});
