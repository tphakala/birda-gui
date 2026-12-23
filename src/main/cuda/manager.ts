import https from 'node:https';
import type { IncomingMessage } from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { app } from 'electron';
import { execTracked } from '../birda/runner';
import type { CudaStatus, CudaDownloadProgress, CudaDownloadResult, BirdaManifest } from '$shared/types';
import {
  BIRDA_CLI_VERSION,
  BIRDA_REPO,
  CUDA_LIBS_DIR_NAME,
  CUDA_VERSION_FILE,
  NVIDIA_VENDOR_ID,
} from '$shared/constants';

const run = promisify(execTracked);

/** Rejects a download that was cancelled. */
export class CudaDownloadCancelledError extends Error {
  constructor() {
    super('Download cancelled by user');
    this.name = 'CudaDownloadCancelledError';
  }
}

/** Rejects a download requested while another one is running. */
export class CudaDownloadBusyError extends Error {
  constructor() {
    super('A CUDA download is already in progress');
    this.name = 'CudaDownloadBusyError';
  }
}

const VERSION_RE = /^\d+\.\d+\.\d+$/;
const SAFE_FILENAME_RE = /^[a-zA-Z0-9._-]+$/;

/** The last progress of the running download. Null when there is none. */
let download: CudaDownloadProgress | null = null;
/** Ends the running download's requests. Null when there is none, or it is extracting, which cannot be cancelled. */
let activeDownload: AbortController | null = null;

function validateVersion(version: string): void {
  if (!VERSION_RE.test(version)) {
    throw new Error(`Invalid version format: ${version}`);
  }
}

function validateAssetName(name: string): void {
  if (!SAFE_FILENAME_RE.test(name) || name.includes('..')) {
    throw new Error(`Invalid asset name: ${name}`);
  }
}

export function getCudaLibsDir(): string {
  return path.join(app.getPath('userData'), CUDA_LIBS_DIR_NAME);
}

function calculateDirSize(dirPath: string): number {
  let total = 0;
  let entries: fs.Dirent[];
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return 0; // Directory doesn't exist or can't be read
  }
  for (const entry of entries) {
    try {
      const fullPath = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        total += calculateDirSize(fullPath);
      } else {
        // eslint-disable-next-line security/detect-non-literal-fs-filename
        total += fs.statSync(fullPath).size;
      }
    } catch {
      // Skip inaccessible files
    }
  }
  return total;
}

export async function getCudaStatus(): Promise<CudaStatus> {
  const platformSupported = process.platform === 'linux' || process.platform === 'win32';

  // Check NVIDIA GPU presence
  let hasNvidiaGpu = false;
  try {
    const info = (await app.getGPUInfo('basic')) as {
      gpuDevice?: { vendorId: number; deviceId: number }[];
    };
    hasNvidiaGpu = info.gpuDevice?.some((d) => d.vendorId === NVIDIA_VENDOR_ID) ?? false;
  } catch {
    // GPU info not available
  }

  const cudaDir = getCudaLibsDir();
  const versionFile = path.join(cudaDir, CUDA_VERSION_FILE);

  let installed = false;
  let version: string | null = null;
  let diskUsageBytes = 0;

  try {
    fs.accessSync(versionFile);
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    version = fs.readFileSync(versionFile, 'utf-8').trim();
    // Only consider installed if version matches the expected CLI version
    installed = version === BIRDA_CLI_VERSION;
    diskUsageBytes = calculateDirSize(cudaDir);
  } catch {
    // Not installed
  }

  return {
    hasNvidiaGpu,
    installed,
    version,
    diskUsageBytes,
    platformSupported,
    download,
  };
}

function httpsGet(
  url: string,
  options?: { headers?: Record<string, string>; signal?: AbortSignal | undefined },
): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const doRequest = (requestUrl: string, redirectCount: number) => {
      if (redirectCount > 5) {
        reject(new Error('Too many redirects'));
        return;
      }

      if (!requestUrl.startsWith('https:')) {
        reject(new Error(`Refusing non-HTTPS URL: ${requestUrl}`));
        return;
      }

      const req = https.get(requestUrl, { timeout: 30_000, ...options }, (res) => {
        if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          if (!res.headers.location.startsWith('https:')) {
            reject(new Error(`Redirect to non-HTTPS URL refused: ${res.headers.location}`));
            return;
          }
          doRequest(res.headers.location, redirectCount + 1);
          return;
        }

        if (!res.statusCode || res.statusCode < 200 || res.statusCode >= 300) {
          res.resume();
          reject(new Error(`HTTP ${res.statusCode} for ${requestUrl}`));
          return;
        }

        resolve(res);
      });

      req.on('timeout', () => {
        req.destroy(new Error(`Request timed out: ${requestUrl}`));
      });
      req.on('error', reject);
    };

    doRequest(url, 0);
  });
}

async function fetchManifest(version: string, signal?: AbortSignal): Promise<BirdaManifest> {
  validateVersion(version);
  const url = `https://github.com/${BIRDA_REPO}/releases/download/v${version}/manifest.json`;
  const res = await httpsGet(url, { signal });

  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    res.on('data', (chunk: Buffer) => chunks.push(chunk));
    res.on('end', () => {
      try {
        const manifest = JSON.parse(Buffer.concat(chunks).toString('utf-8')) as BirdaManifest;
        resolve(manifest);
      } catch (err) {
        reject(new Error(`Failed to parse manifest: ${(err as Error).message}`));
      }
    });
    res.on('error', reject);
  });
}

function getPlatformKey(): 'windows-x64' | 'linux-x64' {
  if (process.platform === 'win32') return 'windows-x64';
  if (process.platform === 'linux') return 'linux-x64';
  throw new Error(`CUDA libraries are not supported on platform: ${process.platform}`);
}

function cleanupArchive(archivePath: string): void {
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    fs.unlinkSync(archivePath);
  } catch {
    // File may not exist or already deleted
  }
}

export async function downloadCudaLibs(
  version: string,
  onProgress: (progress: CudaDownloadProgress) => void,
): Promise<CudaDownloadResult> {
  validateVersion(version);

  if (download) {
    throw new CudaDownloadBusyError();
  }

  download = { downloadedBytes: 0, totalBytes: 0, phase: 'downloading' };
  const report = (phase: CudaDownloadProgress['phase'], downloadedBytes = 0, totalBytes = 0): void => {
    download = { downloadedBytes, totalBytes, phase };
    onProgress(download);
  };
  activeDownload = new AbortController();
  const { signal } = activeDownload;
  let archivePath: string | null = null;
  let extractionStarted = false;

  try {
    const manifest = await fetchManifest(version, signal);
    const platformKey = getPlatformKey();
    // eslint-disable-next-line security/detect-object-injection
    const assetName = manifest.assets.cuda_libs[platformKey];

    if (!assetName) {
      throw new Error(`No CUDA library asset found for platform: ${platformKey}`);
    }

    validateAssetName(assetName);

    const downloadUrl = `https://github.com/${BIRDA_REPO}/releases/download/v${version}/${assetName}`;
    const cudaDir = getCudaLibsDir();
    // A cancel that comes with the manifest's last byte is too late to fail
    // that request, and must not cost the installed libraries.
    signal.throwIfAborted();
    // Start from an empty directory: a download is only offered when the
    // installed libraries do not match the bundled CLI version, and extracting
    // over them would leave files from the old release behind.
    fs.rmSync(cudaDir, { recursive: true, force: true });
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    fs.mkdirSync(cudaDir, { recursive: true });

    archivePath = path.join(cudaDir, assetName);

    // Download the archive
    report('downloading');
    const res = await httpsGet(downloadUrl, { signal });
    const total = parseInt(res.headers['content-length'] ?? '0', 10);
    let downloaded = 0;
    const progress = new PassThrough();
    progress.on('data', (chunk: Buffer) => {
      downloaded += chunk.length;
      report('downloading', downloaded, total);
    });

    // eslint-disable-next-line security/detect-non-literal-fs-filename
    const fileStream = fs.createWriteStream(archivePath);
    await pipeline(res, progress, fileStream, { signal });

    // Extract asynchronously to avoid blocking the main thread. From here on
    // the download cannot be cancelled.
    extractionStarted = true;
    activeDownload = null;
    report('extracting');
    if (assetName.endsWith('.zip')) {
      const psArchive = archivePath.replaceAll("'", "''");
      const psOutput = cudaDir.replaceAll("'", "''");
      await run(
        'powershell',
        ['-NoProfile', '-Command', `Expand-Archive -LiteralPath '${psArchive}' -DestinationPath '${psOutput}' -Force`],
        {},
      );
    } else {
      await run('tar', ['xzf', archivePath, '-C', cudaDir], {});
    }

    // Remove archive after extraction
    cleanupArchive(archivePath);
    archivePath = null;

    // Write version file
    report('verifying');
    const versionFile = path.join(cudaDir, CUDA_VERSION_FILE);
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    fs.writeFileSync(versionFile, version, 'utf-8');

    const diskUsageBytes = calculateDirSize(cudaDir);

    return {
      success: true,
      version,
      diskUsageBytes,
    };
  } catch (err) {
    // If extraction started but failed, wipe the entire directory to prevent
    // corrupted partial extraction from persisting
    if (extractionStarted) {
      try {
        removeLeftovers(getCudaLibsDir());
      } catch {
        // The next start tries again
      }
    } else if (archivePath) {
      cleanupArchive(archivePath);
    }
    throw downloadError(err, signal.aborted);
  } finally {
    download = null;
    activeDownload = null;
  }
}

/**
 * The error a download reports. After a Cancel it is always the cancel: what
 * an aborted request fails with depends on how far it got (for example
 * "aborted" once the transfer has begun).
 */
export function downloadError(err: unknown, cancelled: boolean): Error {
  if (cancelled) return new CudaDownloadCancelledError();
  return err instanceof Error ? err : new Error(String(err));
}

/**
 * Cancels the running CUDA download, also while it waits for a server to answer.
 * Returns false when no download can be cancelled: none is running, or it is
 * already extracting or verifying.
 */
export function cancelDownload(): boolean {
  if (!activeDownload) return false;
  activeDownload.abort();
  return true;
}

export function removeCudaLibs(): void {
  fs.rmSync(getCudaLibsDir(), { recursive: true, force: true });
}

/** The name of birda's CUDA archives, for example birda-cuda-libs-linux-x64-v1.8.1.tar.gz. */
const ARCHIVE_RE = /^birda-cuda-libs-.+\.(zip|tar\.gz)$/;

/**
 * Removes the folder of an unfinished download, the archive last. If something else in it cannot be removed, the
 * archive stays as well, and removeUnfinishedDownload recognizes the folder by it at the next start. The retries are
 * for a file that is still open on Windows, and for a tar that outlived a crash and still adds files.
 */
function removeLeftovers(dir: string): void {
  const options = { recursive: true, force: true, maxRetries: 3, retryDelay: 100 };
  // eslint-disable-next-line security/detect-non-literal-fs-filename
  for (const name of fs.readdirSync(dir)) {
    if (!ARCHIVE_RE.test(name)) fs.rmSync(path.join(dir, name), options);
  }
  fs.rmSync(dir, options);
}

/**
 * Removes what a download that never finished left behind: its archive, alone or with a part of the libraries. No
 * screen shows such a folder. Call it at start, before a download can begin. Installed libraries have a version file,
 * also those of an older release, and a folder without an archive was not left by a download: both are kept.
 */
export function removeUnfinishedDownload(): void {
  const dir = getCudaLibsDir();
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    const names = fs.readdirSync(dir);
    if (names.includes(CUDA_VERSION_FILE) || !names.some((name) => ARCHIVE_RE.test(name))) return;
    removeLeftovers(dir);
    console.log('[cuda] Removed an unfinished download');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.warn('[cuda] Could not remove an unfinished download:', err);
    }
  }
}

export async function getCudaDownloadSize(version: string): Promise<number> {
  validateVersion(version);
  try {
    const manifest = await fetchManifest(version);
    const platformKey = getPlatformKey();
    // eslint-disable-next-line security/detect-object-injection
    const assetName = manifest.assets.cuda_libs[platformKey];

    if (!assetName) return 0;

    // Use GitHub API to get asset size (User-Agent required by GitHub API)
    const apiUrl = `https://api.github.com/repos/${BIRDA_REPO}/releases/tags/v${version}`;
    const res = await httpsGet(apiUrl, {
      headers: { 'User-Agent': 'birda-gui', Accept: 'application/vnd.github.v3+json' },
    });

    const body = await new Promise<string>((resolve, reject) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => {
        resolve(Buffer.concat(chunks).toString('utf-8'));
      });
      res.on('error', reject);
    });

    const release = JSON.parse(body) as { assets: { name: string; size: number }[] };
    const asset = release.assets.find((a) => a.name === assetName);
    return asset?.size ?? 0;
  } catch {
    return 0;
  }
}
