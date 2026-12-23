import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NVIDIA_VENDOR_ID } from '$shared/constants';
import { addOrtLibrary, createFakeBirda } from '../test-support/fake-child';

const h = vi.hoisted(() => ({
  calls: [] as { file: string; args: string[]; options: { timeout?: number; env?: NodeJS.ProcessEnv } }[],
}));

vi.mock('electron', () => ({
  app: {
    getGPUInfo: () => Promise.resolve({ gpuDevice: [{ vendorId: 0x10de, deviceId: 1 }] }),
    getPath: () => '/nonexistent',
  },
}));
vi.mock('../cuda/manager', () => ({ getCudaLibsDir: () => '/nonexistent/cuda-libs' }));
vi.mock('child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('child_process')>()),
  execFile: vi.fn(
    (
      file: string,
      args: string[],
      options: (typeof h.calls)[number]['options'],
      callback: (err: Error | null, stdout: string, stderr: string) => void,
    ) => {
      h.calls.push({ file, args, options });
      setImmediate(() => {
        callback(null, JSON.stringify({ payload: { providers: [{ name: 'CPU' }, { name: 'CUDA' }] } }), '');
      });
      return { pid: 1 };
    },
  ),
}));

const { detectGpuCapabilities } = await import('./detection');

beforeEach(() => {
  h.calls = [];
});

describe('detectGpuCapabilities', () => {
  it('gives the nvidia-smi lookup 5 s', async () => {
    expect(NVIDIA_VENDOR_ID).toBe(0x10de);
    const result = await detectGpuCapabilities();
    expect(result.hasNvidiaGpu).toBe(true);
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0].file).toMatch(/^(which|where)$/);
    expect(h.calls[0].args).toEqual(['nvidia-smi']);
    expect(h.calls[0].options.timeout).toBe(5000);
  });

  it('runs birda providers with NO_COLOR set and the ONNX Runtime library next to birda', async () => {
    const fake = createFakeBirda();
    vi.stubEnv('ORT_DYLIB_PATH', undefined);
    try {
      const ortLibrary = process.platform === 'win32' ? undefined : addOrtLibrary(fake.path);
      await expect(detectGpuCapabilities(fake.path)).resolves.toMatchObject({ availableProviders: ['CPU', 'CUDA'] });
      const { file, options } = h.calls[1];
      expect(file).toBe(fake.path);
      expect(options).toMatchObject({ timeout: 10_000, killSignal: 'SIGKILL' });
      expect(options.env?.NO_COLOR).toBe('1');
      expect(options.env?.ORT_DYLIB_PATH).toBe(ortLibrary);
    } finally {
      vi.unstubAllEnvs();
      fake.remove();
    }
  });
});
