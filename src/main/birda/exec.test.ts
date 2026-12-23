/* eslint-disable security/detect-non-literal-fs-filename -- tests work on temp paths they create */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { addOrtLibrary } from '../test-support/fake-child';
import { NO_USER_DATA } from '../test-support/ipc-harness';

vi.mock('electron', () => ({ app: { getPath: () => NO_USER_DATA } }));

const { execBirda } = await import('./exec');
const { killAll, setBirdaPath } = await import('./runner');

// Fake birda scripts need a POSIX shell.
const posix = process.platform !== 'win32';
let dir = '';

function fakeBirda(name: string, body: string): string {
  // The runner only accepts a binary called birda, so each script gets its own folder.
  const folder = path.join(dir, name);
  fs.mkdirSync(folder);
  const file = path.join(folder, 'birda');
  fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return file;
}

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'birda-exec-'));
});

afterAll(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe.skipIf(!posix)('execBirda', () => {
  it('resolves with stdout', async () => {
    setBirdaPath(fakeBirda('ok', 'echo hello'));
    await expect(execBirda([])).resolves.toBe('hello\n');
  });

  it('runs birda with NO_COLOR set', async () => {
    setBirdaPath(fakeBirda('env', 'echo "$NO_COLOR"'));
    await expect(execBirda([])).resolves.toBe('1\n');
  });

  it.skipIf(process.platform === 'win32')('gives birda the ONNX Runtime library next to it', async () => {
    vi.stubEnv('ORT_DYLIB_PATH', undefined);
    try {
      const file = fakeBirda('ort', 'echo "$ORT_DYLIB_PATH"');
      const expected = addOrtLibrary(file);
      setBirdaPath(file);
      await expect(execBirda([])).resolves.toBe(`${expected}\n`);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('kills a birda that does not finish and says how long it waited', async () => {
    setBirdaPath(fakeBirda('slow', 'exec sleep 5'));
    await expect(execBirda(['config', 'show'], { timeoutMs: 200 })).rejects.toThrow(
      'birda config show did not finish within 0.2 s',
    );
  });

  it('ends birda when its signal is aborted', async () => {
    setBirdaPath(fakeBirda('hung', 'exec sleep 2'));
    const controller = new AbortController();
    const run = execBirda(['models', 'manifest'], { errorPrefix: 'Failed: ', signal: controller.signal });
    setTimeout(() => {
      controller.abort();
    }, 50);
    await expect(run).rejects.toThrow('Failed: The operation was aborted');
  });

  it('is stopped by killAll, so birda does not outlive the app', async () => {
    const started = path.join(dir, 'quit-started');
    setBirdaPath(fakeBirda('quit', `: > "${started}"; exec sleep 4`));
    const stopped = expect(execBirda(['models', 'list'], { errorPrefix: 'Failed: ' })).rejects.toThrow(
      'Failed: stopped because the app quits',
    );
    await vi.waitFor(
      () => {
        expect(fs.existsSync(started)).toBe(true);
      },
      { timeout: 3000 },
    );
    killAll();
    await stopped;
  });

  it('reports an output limit, not a timeout, when birda prints more than the buffer allows', async () => {
    setBirdaPath(fakeBirda('chatty', 'head -c 11000000 /dev/zero'));
    const failure = await execBirda(['models', 'list'], { errorPrefix: 'Failed: ' }).then(
      () => new Error('resolved'),
      (e: unknown) => e as Error,
    );
    expect(failure.message).toBe('Failed: birda models list output exceeded the 10 MB limit');
    expect(failure.message).not.toContain('did not finish');
  });

  it('rejects with stderr and the prefix when birda fails', async () => {
    setBirdaPath(fakeBirda('fail', 'echo bad config >&2; exit 3'));
    await expect(execBirda([], { errorPrefix: 'Failed: ' })).rejects.toThrow('Failed: bad config');
  });
});
