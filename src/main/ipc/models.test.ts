import { beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke, resetIpc, sentOn } from '../test-support/ipc-harness';
import type { ModelInstallFinished } from '$shared/types';

const h = vi.hoisted(() => ({
  settle: null as null | { resolve: (v: unknown) => void; reject: (e: unknown) => void },
}));

vi.mock('electron', async () => (await import('../test-support/ipc-harness')).electronMock);

vi.mock('../birda/models', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../birda/models')>()),
  installModel: vi.fn(
    (_opts: unknown, onProgress?: (p: unknown) => void) =>
      new Promise((resolve, reject) => {
        onProgress?.({ line: '42%' });
        h.settle = { resolve, reject };
      }),
  ),
}));
vi.mock('../birda/coverageCache', () => ({ registerCoverageImages: vi.fn() }));
vi.mock('../birda/config', () => ({ setDefaultModel: vi.fn() }));

const { registerModelHandlers } = await import('./models');
const { ModelInstallBusyError, ModelInstallCancelledError, ModelInstallFailedError, installModel } =
  await import('../birda/models');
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

describe('birda:models-install agreement', () => {
  it('passes the agreed documents on without echoing them', async () => {
    const run = invoke('birda:models-install', { id: 'birdnet', agreedDocuments: ['abc'] }) as Promise<unknown>;
    h.settle?.resolve({ id: 'birdnet' });
    await run;
    expect(vi.mocked(installModel).mock.calls.at(-1)?.[0]).toMatchObject({ id: 'birdnet', agreedDocuments: ['abc'] });
    expect(finishedEvents()[0].request).toEqual({ id: 'birdnet', region: undefined, variant: undefined });
  });

  it.each(['abc', [1], {}])('rejects agreed documents that are not a list of strings: %j', async (agreedDocuments) => {
    await expect(
      Promise.resolve().then(() => invoke('birda:models-install', { id: 'birdnet', agreedDocuments })),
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

describe('birda:models-region-lookup', () => {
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
