import { beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke, resetIpc } from '../test-support/ipc-harness';

const initialSettings = vi.hoisted(() => ({
  birda_path: '/saved/birda',
  species_language: 'en',
  default_confidence: 0.1,
}));
const h = vi.hoisted(() => ({
  settings: { ...initialSettings },
  setBirdaPath: vi.fn<(p: string | null) => void>(),
  findBirda: vi.fn(() => Promise.resolve('/bin/birda')),
  validateBirdaVersion: vi.fn(() => Promise.resolve({ version: '1.6.0', minVersion: '1.6.0', meetsMinimum: true })),
}));

vi.mock('electron', async () => (await import('../test-support/ipc-harness')).electronMock);
vi.mock('../birda/runner', () => ({
  setBirdaPath: h.setBirdaPath,
  findBirda: h.findBirda,
  validateBirdaVersion: h.validateBirdaVersion,
}));
vi.mock('../birda/config', () => ({ getConfig: vi.fn(), getConfigPath: vi.fn() }));
vi.mock('./installed-models', () => ({
  refreshInstalledModels: vi.fn(() => Promise.resolve()),
  retryInstalledModels: vi.fn(() => Promise.resolve()),
}));
vi.mock('../settings/store', () => ({
  settingsStore: {
    get: vi.fn(() => Promise.resolve({ ...h.settings })),
    update: vi.fn((patch: Record<string, unknown>) => {
      h.settings = { ...h.settings, ...patch };
      return Promise.resolve({ ...h.settings });
    }),
  },
}));

const { refreshInstalledModels, retryInstalledModels } = await import('./installed-models');
const { registerSettingsHandlers } = await import('./settings');
await registerSettingsHandlers();
// Vitest clears mock calls between tests, so keep what startup did
const startupPaths = h.setBirdaPath.mock.calls.map(([p]) => p);

const setSettings = (patch: Record<string, unknown>) => invoke('app:set-settings', patch) as Promise<unknown>;
const check = () => invoke('app:check-birda') as Promise<{ available: boolean }>;

beforeEach(() => {
  resetIpc();
  h.settings = { ...initialSettings };
});

describe('birda path settings', () => {
  it('applies the saved birda path at startup', () => {
    expect(startupPaths).toEqual(['/saved/birda']);
  });

  it('a changed birda path is checked again', async () => {
    await check();
    const before = h.validateBirdaVersion.mock.calls.length;
    await setSettings({ birda_path: '/other/birda' });
    expect(h.setBirdaPath).toHaveBeenLastCalledWith('/other/birda');
    await check();
    await check();
    expect(h.validateBirdaVersion.mock.calls.length - before).toBe(1);
  });

  it('saving other settings keeps the path and the cached check', async () => {
    await check();
    const before = h.validateBirdaVersion.mock.calls.length;
    await setSettings({ default_confidence: 0.3 });
    expect(h.setBirdaPath).not.toHaveBeenCalled();
    await check();
    expect(h.validateBirdaVersion.mock.calls.length).toBe(before);
  });

  it('clearing the birda path goes back to the bundled or PATH birda', async () => {
    await setSettings({ birda_path: '' });
    expect(h.setBirdaPath).toHaveBeenLastCalledWith(null);
  });
});

describe('species language', () => {
  it.each(['fi', 'pt-BR', 'zh-Hant', ''])('accepts %j', async (species_language) => {
    await expect(setSettings({ species_language })).resolves.toMatchObject({ species_language });
  });

  it.each(['x/../../secret', '..\\secret', '/secret'])(
    'rejects %j, which would lead the name of a label file to another folder',
    async (species_language) => {
      await expect(setSettings({ species_language })).rejects.toThrow('species_language');
      expect(h.settings.species_language).toBe('en');
    },
  );
});

describe('refreshing the installed models', () => {
  it('follows a new species language and a new birda path, and nothing else', async () => {
    await setSettings({ species_language: 'fi' });
    expect(refreshInstalledModels).toHaveBeenCalledTimes(1);
    await setSettings({ birda_path: '/other/birda' });
    expect(refreshInstalledModels).toHaveBeenCalledTimes(2);
    // The Settings page saves every setting, so most of them come back unchanged.
    await setSettings({ species_language: 'fi', birda_path: '/other/birda', default_confidence: 0.3 });
    expect(refreshInstalledModels).toHaveBeenCalledTimes(2);
  });

  it('asks the birda at the new path', async () => {
    vi.mocked(refreshInstalledModels).mockImplementationOnce(() => {
      expect(h.setBirdaPath).toHaveBeenLastCalledWith('/other/birda');
      return Promise.resolve();
    });
    await setSettings({ birda_path: '/other/birda' });
    expect(refreshInstalledModels).toHaveBeenCalledTimes(1);
  });

  it('makes up for a refresh birda did not answer, once a check finds a usable birda, also a cached one', async () => {
    await setSettings({ birda_path: '/new/birda' });
    h.findBirda.mockRejectedValueOnce(new Error('not found'));
    await expect(check()).resolves.toMatchObject({ available: false });
    expect(retryInstalledModels).not.toHaveBeenCalled();
    await expect(check()).resolves.toMatchObject({ available: true });
    expect(retryInstalledModels).toHaveBeenCalledTimes(1);
    await check();
    expect(retryInstalledModels).toHaveBeenCalledTimes(2);
  });
});
