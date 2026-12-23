import { app } from 'electron';
import fs from 'node:fs';
import { promisify } from 'util';
import type { GpuCapabilities, BirdaProvidersResponse } from '$shared/types';
import path from 'node:path';
import { getCudaLibsDir } from '../cuda/manager';
import { birdaChildEnv, execTracked } from '../birda/runner';
import { BIRDA_CLI_VERSION, CUDA_VERSION_FILE, NVIDIA_VENDOR_ID } from '$shared/constants';

const run = promisify(execTracked);

async function checkNvidiaSmi(): Promise<boolean> {
  try {
    await run(process.platform === 'win32' ? 'where' : 'which', ['nvidia-smi'], { timeout: 5000 });
    return true;
  } catch {
    return false;
  }
}

/** The names of the execution providers birda has, such as "CPU", "CUDA" and "TensorRT". */
async function getBirdaProviders(birdaPath: string): Promise<string[]> {
  const stdout = await run(birdaPath, ['providers', '--output-mode', 'json'], {
    timeout: 10_000,
    // Settings waits for this, and execFile waits for the child to end.
    killSignal: 'SIGKILL',
    env: birdaChildEnv(birdaPath),
  });
  try {
    return (JSON.parse(stdout) as BirdaProvidersResponse).payload.providers.map((p) => p.name);
  } catch (err) {
    throw new Error(
      `Failed to parse birda providers JSON: ${(err as Error).message}. Output: ${stdout.substring(0, 200)}`,
      { cause: err },
    );
  }
}

export async function detectGpuCapabilities(birdaPath?: string): Promise<GpuCapabilities> {
  // 1. Check GPU hardware
  const info = (await app.getGPUInfo('basic')) as {
    gpuDevice?: { vendorId: number; deviceId: number }[];
  };
  const hasNvidiaGpu = info.gpuDevice?.some((d: { vendorId: number }) => d.vendorId === NVIDIA_VENDOR_ID) ?? false;

  // 2. Check CUDA libraries via nvidia-smi or downloaded cuda-libs directory
  let cudaLibrariesFound = false;
  if (hasNvidiaGpu) {
    const nvidiaSmiFound = await checkNvidiaSmi();
    let downloadedCudaFound = false;
    try {
      // eslint-disable-next-line security/detect-non-literal-fs-filename
      const version = fs.readFileSync(path.join(getCudaLibsDir(), CUDA_VERSION_FILE), 'utf-8').trim();
      downloadedCudaFound = version === BIRDA_CLI_VERSION;
    } catch {
      // Not downloaded or unreadable
    }
    cudaLibrariesFound = nvidiaSmiFound || downloadedCudaFound;
  }

  // 3. Get available providers from birda
  let availableProviders: string[] = ['CPU']; // Always available
  if (birdaPath) {
    try {
      const birdaProviders = await getBirdaProviders(birdaPath);
      // Combine with default CPU and deduplicate
      availableProviders = Array.from(new Set([...availableProviders, ...birdaProviders]));
    } catch (err) {
      console.error('[gpu] Failed to get birda providers:', err);
    }
  }

  return {
    hasNvidiaGpu,
    cudaLibrariesFound,
    availableProviders,
    platform: process.platform,
  };
}
