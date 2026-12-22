import { createHash } from 'node:crypto';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeChild, addOrtLibrary, createFakeBirda, spawnedChild as waitForChild } from '../test-support/fake-child';
import { NO_USER_DATA } from '../test-support/ipc-harness';

vi.mock('electron', () => ({ app: { getPath: () => NO_USER_DATA } }));

const spawned = vi.hoisted(() => ({ children: [] as unknown[] }));
vi.mock('child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('child_process')>()),
  spawn: vi.fn(() => {
    const child = new FakeChild();
    spawned.children.push(child);
    return child;
  }),
}));

// The short commands: what birda prints for one, by its arguments.
const birdaPrints = vi.hoisted(() => vi.fn<(args: string[]) => unknown>());
vi.mock('./exec', () => ({
  execBirda: vi.fn((args: string[]) => Promise.resolve(JSON.stringify({ payload: birdaPrints(args) }))),
}));
const fetchRemoteFile = vi.hoisted(() => vi.fn<(url: string) => Promise<Buffer>>());
vi.mock('./remote-file', () => ({ fetchRemoteFile }));

const { execBirda } = await import('./exec');
const { CANCEL_KILL_TIMEOUT_MS, setBirdaPath } = await import('./runner');
const {
  ModelInstallCancelledError,
  cancelInstall,
  getDocument,
  getInstallStatus,
  installFailure,
  installModel,
  lookUpRegions,
} = await import('./models');

const fakeBirda = createFakeBirda();
const spawnedChild = () => waitForChild(spawned.children);

beforeEach(() => {
  spawned.children = [];
  setBirdaPath(fakeBirda.path);
});

afterEach(() => {
  vi.useRealTimers();
});

afterAll(() => {
  fakeBirda.remove();
});

describe('installModel', () => {
  it('starts birda with NO_COLOR set and the ONNX Runtime library next to birda', async () => {
    const { spawn } = await import('child_process');
    const own = createFakeBirda();
    vi.stubEnv('ORT_DYLIB_PATH', undefined);
    setBirdaPath(own.path);
    const ortLibrary = process.platform === 'win32' ? undefined : addOrtLibrary(own.path);
    const install = installModel({ id: 'birdnet' });
    const child = await spawnedChild();
    try {
      const options = vi.mocked(spawn).mock.calls.at(-1)?.[2] as { env?: NodeJS.ProcessEnv } | undefined;
      expect(options?.env?.NO_COLOR).toBe('1');
      expect(options?.env?.ORT_DYLIB_PATH).toBe(ortLibrary);
    } finally {
      vi.unstubAllEnvs();
      own.remove();
    }
    child.stdout.write(JSON.stringify({ payload: { id: 'birdnet' } }));
    child.exit(0);
    await install;
  });

  it('waits for close when a started install reports an error', async () => {
    const install = installModel({ id: 'birdnet' });
    const child = await spawnedChild();
    let settled = false;
    install.then(
      () => (settled = true),
      () => (settled = true),
    );
    child.emit('error', new Error('kill EPERM'));
    await new Promise((r) => setImmediate(r));
    expect(settled).toBe(false);

    child.stdout.write(JSON.stringify({ payload: { id: 'birdnet' } }));
    child.exit(0);
    await expect(install).resolves.toEqual({ id: 'birdnet' });
  });

  it('reports a birda that cannot be found, and a Stop while it is looked for as a cancel', async () => {
    setBirdaPath('/no/such/dir/birda');
    await expect(installModel({ id: 'birdnet' })).rejects.toThrow('not found');

    const stopped = installModel({ id: 'birdnet' });
    cancelInstall();
    await expect(stopped).rejects.toBeInstanceOf(ModelInstallCancelledError);
    expect(spawned.children).toHaveLength(0);
  });

  it('rejects an install whose process failed to start, and frees the slot', async () => {
    const install = installModel({ id: 'birdnet' });
    (await spawnedChild()).failToSpawn();
    await expect(install).rejects.toThrow('Model install failed: spawn birda ENOENT');
    expect(getInstallStatus()).toBeNull();
  });
});

describe('installModel with documents to agree to', () => {
  const documents = [
    { kind: 'license', requires_agreement: false, url: 'https://x/LICENSE' },
    { kind: 'acceptable_use', requires_agreement: true, url: 'https://x/AUP', sha256: 'current' },
  ];
  /** Installs with some agreed documents and returns the arguments birda was started with. */
  async function argsWith(agreedDocuments?: string[]): Promise<string[]> {
    const { spawn } = await import('child_process');
    const install = installModel({ id: 'birdnet', region: 'nordic' }, agreedDocuments);
    const child = await spawnedChild();
    child.stdout.write(JSON.stringify({ payload: { id: 'birdnet-nordic' } }));
    child.exit(0);
    await install;
    return vi.mocked(spawn).mock.calls.at(-1)?.[1] as string[];
  }

  beforeEach(() => {
    birdaPrints.mockReset().mockReturnValue({ manifest: { id: 'birdnet', variants: [], documents } });
  });

  it('passes --yes when the user agreed to the current revision of every required document', async () => {
    expect(await argsWith(['current'])).toEqual([
      ...['--output-mode', 'json', '--yes', 'models', 'install', 'birdnet', '--region', 'nordic'],
    ]);
  });

  it.each([
    [['current'], false],
    [['https://x/TERMS@r1'], false],
    [['current', 'https://x/TERMS@r1'], true],
  ])('with two required documents, agreement to %j passes --yes: %s', async (agreed, passed) => {
    const withoutChecksum = { kind: 'terms', requires_agreement: true, url: 'https://x/TERMS', revision: 'r1' };
    birdaPrints.mockReturnValue({
      manifest: { id: 'birdnet', variants: [], documents: [...documents, withoutChecksum] },
    });
    expect((await argsWith(agreed)).includes('--yes')).toBe(passed);
  });

  it('leaves --yes out when the document changed since the user agreed, so birda refuses', async () => {
    expect(await argsWith(['previous'])).not.toContain('--yes');
  });

  it('leaves --yes out, and does not read the manifest, when nothing was agreed to', async () => {
    expect(await argsWith()).not.toContain('--yes');
    expect(birdaPrints).not.toHaveBeenCalled();
  });

  it('does not start birda when Stop comes while the manifest is read', async () => {
    birdaPrints.mockImplementation(() => {
      cancelInstall();
      return { manifest: { id: 'birdnet', variants: [], documents } };
    });
    await expect(installModel({ id: 'birdnet' }, ['current'])).rejects.toBeInstanceOf(ModelInstallCancelledError);
    expect(spawned.children).toHaveLength(0);
  });

  it('ends the manifest read on Stop and reports a cancel', async () => {
    // A birda that hangs until execBirda is told to end it.
    vi.mocked(execBirda).mockImplementationOnce(
      (_args, options) =>
        new Promise((_resolve, reject) => {
          options?.signal?.addEventListener('abort', () => {
            reject(new Error('The operation was aborted'));
          });
          setImmediate(cancelInstall);
        }),
    );
    await expect(installModel({ id: 'birdnet' }, ['current'])).rejects.toBeInstanceOf(ModelInstallCancelledError);
    expect(spawned.children).toHaveLength(0);
  });

  it('stops the install itself once the manifest has been read', async () => {
    const install = installModel({ id: 'birdnet' }, ['current']);
    const child = await spawnedChild();
    cancelInstall();
    expect(child.killCalls).toEqual(['SIGTERM']);
    child.exit(null, 'SIGTERM');
    await expect(install).rejects.toBeInstanceOf(ModelInstallCancelledError);
  });

  it('does not read the manifest when Stop came before', async () => {
    const install = installModel({ id: 'birdnet' }, ['current']);
    cancelInstall();
    await expect(install).rejects.toBeInstanceOf(ModelInstallCancelledError);
    expect(birdaPrints).not.toHaveBeenCalled();
  });
});

describe('installFailure', () => {
  it('takes the message and code of the error event on stdout', () => {
    const event = { event: 'error', payload: { code: 'agreement_required', message: 'read the policy' } };
    expect(installFailure(`${JSON.stringify(event)}\n`, ['error: read the policy'], 1)).toMatchObject({
      message: 'read the policy',
      code: 'agreement_required',
    });
  });

  it('takes the error on stderr with its innermost cause', () => {
    const stderr = [
      '[====>   ] 40%',
      "error: failed to download from 'https://x/model.onnx'",
      'caused by: error sending request',
      'caused by: Connection refused (os error 61)',
    ];
    expect(installFailure('', stderr, 1)).toMatchObject({
      message: "failed to download from 'https://x/model.onnx': Connection refused (os error 61)",
      code: undefined,
    });
  });

  it('falls back to the exit code', () => {
    expect(installFailure('not json', ['some warning'], 3).message).toBe('birda exited with code 3');
  });

  it('is what a failed install rejects with', async () => {
    const install = installModel({ id: 'birdnet', region: 'mars' });
    const child = await spawnedChild();
    child.stderr.write("error: model 'birdnet' has no region 'mars'\n");
    child.exit(1);
    await expect(install).rejects.toThrow(/^model 'birdnet' has no region 'mars'$/);
  });
});

describe('lookUpRegions', () => {
  it('asks birda for the point and returns its matches', async () => {
    const matches = [{ region: 'southern-cone' }, { region: 'andes' }];
    birdaPrints.mockReset().mockReturnValue({ result_type: 'region_lookup', region: 'southern-cone', matches });
    await expect(lookUpRegions('birdnet', -33.9, -58.4)).resolves.toEqual(['southern-cone', 'andes']);
    expect(birdaPrints).toHaveBeenCalledWith([
      ...['--output-mode', 'json', 'models', 'regions', 'birdnet', '--lat', '-33.9', '--lon', '-58.4'],
    ]);
  });

  it('rejects an answer without matches', async () => {
    birdaPrints.mockReset().mockReturnValue({});
    await expect(lookUpRegions('birdnet', 0, 0)).rejects.toThrow('no region lookup');
  });
});

describe('getDocument', () => {
  const sha256 = createHash('sha256').update('Be kind.').digest('hex');

  beforeEach(() => {
    const documents = [{ kind: 'acceptable_use', requires_agreement: true, url: 'https://x/AUP', sha256 }];
    birdaPrints.mockReset().mockReturnValue({ manifest: { id: 'birdnet', variants: [], documents } });
    fetchRemoteFile.mockReset();
  });

  it('returns the text when it matches the checksum', async () => {
    fetchRemoteFile.mockResolvedValue(Buffer.from('Be kind.'));
    await expect(getDocument('birdnet', sha256)).resolves.toBe('Be kind.');
  });

  it('rejects a text that does not match, and a checksum the manifest does not list', async () => {
    fetchRemoteFile.mockResolvedValue(Buffer.from('Do anything.'));
    await expect(getDocument('birdnet', sha256)).rejects.toThrow('does not match the checksum');
    fetchRemoteFile.mockClear();
    await expect(getDocument('birdnet', 'other')).rejects.toThrow('no such document');
    expect(fetchRemoteFile).not.toHaveBeenCalled();
  });
});

describe('cancelInstall', () => {
  it('leaves no kill timer once a cancelled install exits', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const install = installModel({ id: 'birdnet' });
    const child = await spawnedChild();
    cancelInstall();
    child.exit(null, 'SIGTERM');
    await expect(install).rejects.toBeInstanceOf(ModelInstallCancelledError);
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(CANCEL_KILL_TIMEOUT_MS);
    expect(child.killCalls).toEqual(['SIGTERM']);
  });

  it('sends SIGKILL to an install that ignores SIGTERM and keeps the slot until it exits', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const install = installModel({ id: 'birdnet' });
    const child = await spawnedChild();

    expect(cancelInstall()).toBe(true);
    expect(child.signals).toEqual(['SIGTERM']);
    await expect(installModel({ id: 'perch' })).rejects.toThrow('Another model install is already running');

    vi.advanceTimersByTime(CANCEL_KILL_TIMEOUT_MS);
    expect(child.signals).toEqual(['SIGTERM', 'SIGKILL']);

    child.exit(null, 'SIGKILL');
    await expect(install).rejects.toBeInstanceOf(ModelInstallCancelledError);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('frees the slot once the cancelled install exits', async () => {
    const install = installModel({ id: 'birdnet' });
    const child = await spawnedChild();
    cancelInstall();
    child.exit(null, 'SIGTERM');
    await expect(install).rejects.toBeInstanceOf(ModelInstallCancelledError);

    spawned.children = [];
    const next = installModel({ id: 'perch' });
    const nextChild = await spawnedChild();
    nextChild.stdout.write(JSON.stringify({ payload: { id: 'perch' } }));
    nextChild.exit(0);
    await expect(next).resolves.toEqual({ id: 'perch' });
  });

  it('reports the install in flight until it settles', async () => {
    const install = installModel({ id: 'birdnet', region: 'fi' });
    expect(getInstallStatus()).toEqual({ id: 'birdnet', region: 'fi', variant: undefined });
    const child = await spawnedChild();
    child.stdout.write(JSON.stringify({ payload: { id: 'birdnet' } }));
    child.exit(0);
    await install;
    expect(getInstallStatus()).toBeNull();
  });

  it('reports a cancel while birda is being located as a cancel, without spawning', async () => {
    const install = installModel({ id: 'birdnet' });
    cancelInstall();
    await expect(install).rejects.toBeInstanceOf(ModelInstallCancelledError);
    expect(spawned.children).toHaveLength(0);
  });

  it('returns false when no install is running', () => {
    expect(cancelInstall()).toBe(false);
  });
});
