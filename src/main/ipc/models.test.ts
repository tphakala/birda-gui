import { beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke, resetIpc, sentOn } from '../test-support/ipc-harness';
import type { ModelInstallFinished, ModelRemovedResult } from '$shared/types';

const h = vi.hoisted(() => ({
  settle: null as null | { resolve: (v: unknown) => void; reject: (e: unknown) => void },
  manifest: { id: 'birdnet', variants: [{ id: 'fp32', region: 'nordic' }] },
}));

vi.mock('electron', async () => (await import('../test-support/ipc-harness')).electronMock);

vi.mock('../birda/models', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../birda/models')>()),
  installModel: vi.fn(
    (_opts: unknown, _agreed: unknown, onProgress?: (p: unknown) => void) =>
      new Promise((resolve, reject) => {
        onProgress?.({ line: '42%' });
        h.settle = { resolve, reject };
      }),
  ),
  getDocument: vi.fn(() => Promise.resolve('Be kind.')),
  getManifest: vi.fn(() => Promise.resolve(h.manifest)),
  listModels: vi.fn(() => Promise.resolve([])),
  lookUpRegions: vi.fn(() => Promise.resolve(['nordic'])),
  removeModel: vi.fn(() => Promise.resolve({ id: 'birdnet' })),
}));
vi.mock('./installed-models', () => ({
  refreshInstalledModels: vi.fn(() => Promise.resolve()),
  retryInstalledModels: vi.fn(() => Promise.resolve()),
}));
vi.mock('../birda/coverageCache', () => ({ registerCoverageImages: vi.fn() }));
vi.mock('../birda/config', () => ({ setDefaultModel: vi.fn() }));

const { registerModelHandlers } = await import('./models');
const {
  ModelInstallBusyError,
  ModelInstallCancelledError,
  ModelInstallFailedError,
  getDocument,
  getManifest,
  installModel,
  listModels,
  lookUpRegions,
  removeModel,
} = await import('../birda/models');
const { setDefaultModel } = await import('../birda/config');
const { refreshInstalledModels, retryInstalledModels } = await import('./installed-models');
const { registerCoverageImages } = await import('../birda/coverageCache');
registerModelHandlers();

const install = () => invoke('birda:models-install', { id: 'birdnet', region: 'fi' }) as Promise<unknown>;
const finishedEvents = () => sentOn('birda:models-install-finished') as ModelInstallFinished[];

beforeEach(() => {
  resetIpc();
  h.settle = null;
});

describe('birda:models-install', () => {
  it('rejects a payload that is not an object with the validation error', async () => {
    await expect(Promise.resolve().then(() => invoke('birda:models-install', null))).rejects.toThrow(
      'Invalid model install options',
    );
  });

  it.each([{ id: '--help' }, { id: 'birdnet', region: '--yes' }, { id: 'birdnet', variant: '-m' }])(
    'rejects %j, which birda would read as a flag',
    async (options) => {
      vi.mocked(installModel).mockClear();
      await expect(invoke('birda:models-install', options)).rejects.toThrow('Invalid model install options');
      expect(installModel).not.toHaveBeenCalled();
    },
  );

  it('sends progress and the installed outcome', async () => {
    const run = install();
    h.settle?.resolve({ id: 'birdnet' });
    await run;
    expect(sentOn('birda:models-install-progress')).toEqual([{ line: '42%' }]);
    expect(finishedEvents()).toEqual([
      { request: { id: 'birdnet', region: 'fi', variant: undefined }, outcome: 'installed', error: undefined },
    ]);
  });

  it('reports a cancelled install as cancelled', async () => {
    const run = install();
    h.settle?.reject(new ModelInstallCancelledError());
    await expect(run).rejects.toThrow('Model install cancelled');
    expect(finishedEvents()).toMatchObject([{ outcome: 'cancelled' }]);
  });

  it('reports any other error as failed, even one whose message mentions a cancel', async () => {
    const run = install();
    h.settle?.reject(new Error('Model install cancelled'));
    await expect(run).rejects.toThrow('Model install cancelled');
    expect(finishedEvents()).toMatchObject([{ outcome: 'failed', error: 'Model install cancelled' }]);
  });

  it('reports no outcome for a request refused because another install is running', async () => {
    const run = install();
    h.settle?.reject(new ModelInstallBusyError());
    await expect(run).rejects.toThrow('already running');
    expect(finishedEvents()).toEqual([]);
  });
});

describe('refreshing the installed models', () => {
  beforeEach(() => {
    vi.mocked(refreshInstalledModels).mockClear();
  });

  // A Stop can come after birda has added the model, so an install that did not finish counts too.
  it.each<[string, (settle: NonNullable<typeof h.settle>) => void]>([
    [
      'was installed',
      ({ resolve }) => {
        resolve({ id: 'birdnet' });
      },
    ],
    [
      'was cancelled',
      ({ reject }) => {
        reject(new ModelInstallCancelledError());
      },
    ],
    [
      'failed',
      ({ reject }) => {
        reject(new ModelInstallFailedError('download failed'));
      },
    ],
  ])('follows an install that %s', async (_outcome, end) => {
    const run = install().catch(() => undefined);
    if (h.settle) end(h.settle);
    await run;
    expect(refreshInstalledModels).toHaveBeenCalledTimes(1);
  });

  it('does not follow an install that was refused because another one is running', async () => {
    const run = install();
    h.settle?.reject(new ModelInstallBusyError());
    await expect(run).rejects.toThrow('already running');
    expect(refreshInstalledModels).not.toHaveBeenCalled();
  });

  it('follows a change of default once birda has made it', async () => {
    const change = Promise.withResolvers<undefined>();
    vi.mocked(setDefaultModel).mockReturnValueOnce(change.promise);
    const run = invoke('birda:models-set-default', 'birdnet');
    expect(refreshInstalledModels).not.toHaveBeenCalled();
    change.resolve(undefined);
    await run;
    expect(refreshInstalledModels).toHaveBeenCalledTimes(1);
  });

  it('follows a removal once birda has ended, also one that failed after birda had dropped the model', async () => {
    const works = Promise.withResolvers<ModelRemovedResult>();
    const fails = Promise.withResolvers<ModelRemovedResult>();
    vi.mocked(removeModel).mockReturnValueOnce(works.promise).mockReturnValueOnce(fails.promise);

    const removed = invoke('birda:models-remove', 'birdnet');
    expect(refreshInstalledModels).not.toHaveBeenCalled();
    works.resolve({ id: 'birdnet', purge_requested: true, new_default: null });
    await expect(removed).resolves.toMatchObject({ id: 'birdnet' });
    expect(refreshInstalledModels).toHaveBeenCalledTimes(1);

    const failed = invoke('birda:models-remove', 'birdnet');
    expect(refreshInstalledModels).toHaveBeenCalledTimes(1);
    fails.reject(new Error('permission denied'));
    await expect(failed).rejects.toThrow('permission denied');
    expect(refreshInstalledModels).toHaveBeenCalledTimes(2);
  });
});

describe('birda:models-list', () => {
  it('makes up for a refresh birda did not answer, once it has listed the models', async () => {
    vi.mocked(listModels).mockRejectedValueOnce(new Error('birda not found'));
    await expect(invoke('birda:models-list')).rejects.toThrow('birda not found');
    expect(retryInstalledModels).not.toHaveBeenCalled();
    await expect(invoke('birda:models-list')).resolves.toEqual([]);
    expect(retryInstalledModels).toHaveBeenCalledTimes(1);
  });
});

describe('birda:models-install agreement', () => {
  it('passes the agreed documents on without echoing them', async () => {
    const run = invoke('birda:models-install', { id: 'birdnet' }, ['abc']) as Promise<unknown>;
    h.settle?.resolve({ id: 'birdnet' });
    await run;
    expect(vi.mocked(installModel).mock.calls.at(-1)?.[1]).toEqual(['abc']);
    expect(finishedEvents()[0].request).toEqual({ id: 'birdnet', region: undefined, variant: undefined });
  });

  it.each(['abc', [1], {}])('rejects agreed documents that are not a list of strings: %j', async (agreedDocuments) => {
    await expect(
      Promise.resolve().then(() => invoke('birda:models-install', { id: 'birdnet' }, agreedDocuments)),
    ).rejects.toThrow('Invalid model install options');
  });

  it("reports birda's error code", async () => {
    const run = install();
    h.settle?.reject(new ModelInstallFailedError('read the policy', 'agreement_required'));
    await expect(run).rejects.toThrow('read the policy');
    expect(finishedEvents()).toMatchObject([
      { outcome: 'failed', error: 'read the policy', errorCode: 'agreement_required' },
    ]);
  });
});

describe('birda:models-manifest', () => {
  it('returns the manifest and notes where its coverage images are', async () => {
    await expect(invoke('birda:models-manifest', 'birdnet')).resolves.toBe(h.manifest);
    expect(getManifest).toHaveBeenCalledWith('birdnet');
    expect(registerCoverageImages).toHaveBeenCalledWith('birdnet', h.manifest.variants);
  });

  it('rejects an id birda would read as a flag', async () => {
    vi.mocked(getManifest).mockClear();
    await expect(invoke('birda:models-manifest', '--help')).rejects.toThrow('Invalid model id');
    expect(getManifest).not.toHaveBeenCalled();
  });
});

describe('birda:models-document', () => {
  it('passes the model and the checksum on and returns the text', async () => {
    await expect(invoke('birda:models-document', 'birdnet', 'abc')).resolves.toBe('Be kind.');
    expect(getDocument).toHaveBeenCalledWith('birdnet', 'abc');
  });

  it.each([
    ['--help', 'abc'],
    ['birdnet', undefined],
  ])('rejects %s %s before running birda', async (id, sha256) => {
    vi.mocked(getDocument).mockClear();
    await expect(invoke('birda:models-document', id, sha256)).rejects.toThrow('Invalid');
    expect(getDocument).not.toHaveBeenCalled();
  });
});

describe('birda:models-region-lookup', () => {
  it('passes latitude and longitude on in that order', async () => {
    await expect(invoke('birda:models-region-lookup', 'birdnet', 60.2, 124.9)).resolves.toEqual(['nordic']);
    expect(lookUpRegions).toHaveBeenCalledWith('birdnet', 60.2, 124.9);
  });

  it.each([
    ['--help', 0, 0],
    ['birdnet', '1', 0],
    ['birdnet', Number.NaN, 0],
    ['birdnet', 91, 0],
    ['birdnet', 0, -181],
  ])('rejects %s %s %s before running birda', async (id, lat, lon) => {
    await expect(Promise.resolve().then(() => invoke('birda:models-region-lookup', id, lat, lon))).rejects.toThrow(
      'Invalid',
    );
  });
});

describe('birda:models-install-status', () => {
  it('reports the install in flight', async () => {
    const models = await import('../birda/models');
    const request = { id: 'birdnet', region: 'fi', variant: undefined };
    vi.spyOn(models, 'getInstallStatus').mockReturnValueOnce(request);
    expect(invoke('birda:models-install-status')).toEqual(request);
  });
});
