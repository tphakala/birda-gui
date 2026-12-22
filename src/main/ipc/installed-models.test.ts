import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InstalledModel } from '$shared/types';

const h = vi.hoisted(() => ({
  listModels: vi.fn<() => Promise<InstalledModel[]>>(),
  getSettings: vi.fn<() => Promise<{ species_language: string }>>(),
  sendToWindows: vi.fn<(channel: string, payload: unknown) => void>(),
}));

vi.mock('./broadcast', () => ({ sendToWindows: h.sendToWindows }));
vi.mock('../birda/models', () => ({ listModels: h.listModels }));
vi.mock('../settings/store', () => ({ settingsStore: { get: h.getSettings } }));

// The label files birda installs, with one species.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'birda-gui-labels-'));
const labels = (file: string, name: string): string => {
  const labelsPath = path.join(dir, file);
  // eslint-disable-next-line security/detect-non-literal-fs-filename
  fs.writeFileSync(labelsPath, `Turdus merula_${name}\n`);
  return labelsPath;
};
const english = labels('birdnet-v24-en.txt', 'Eurasian Blackbird');
labels('birdnet-v24-sv.txt', 'koltrast');
const birdnet: InstalledModel = {
  id: 'birdnet-v24',
  model_type: 'birdnet-v24',
  is_default: false,
  labels_path: english,
};
// A model with Finnish labels only.
const bsg: InstalledModel = {
  id: 'bsg-fi-v44',
  model_type: 'bsg-finland',
  is_default: true,
  labels_path: labels('bsg-fi-v44-fi.txt', 'mustarastas'),
};

afterAll(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

/** The names and the newest list are module state, so each test starts with fresh modules. */
async function load() {
  vi.resetModules();
  const { refreshInstalledModels, retryInstalledModels } = await import('./installed-models');
  const { resolveAll } = await import('../labels/label-service');
  return {
    refresh: refreshInstalledModels,
    retry: retryInstalledModels,
    name: () => resolveAll(['Turdus merula']).get('Turdus merula'),
  };
}

const sent = () => h.sendToWindows.mock.calls;
const event = (...models: InstalledModel[]) => ['birda:models-changed', models];

beforeEach(() => {
  h.listModels.mockReset();
  h.sendToWindows.mockReset();
  h.getSettings.mockReset().mockResolvedValue({ species_language: 'sv' });
});

describe('refreshInstalledModels', () => {
  it('loads the names of the first model when birda has no default, in the saved language, and sends the list', async () => {
    const { refresh, name } = await load();
    expect(name()).toBeUndefined();
    h.listModels.mockResolvedValue([birdnet, { ...bsg, is_default: false }]);
    await refresh();
    expect(name()).toBe('koltrast');
    expect(sent()).toEqual([event(birdnet, { ...bsg, is_default: false })]);
  });

  it("uses the model's own label file when it has none for the saved language", async () => {
    const { refresh, name } = await load();
    h.listModels.mockResolvedValueOnce([birdnet]).mockResolvedValueOnce([birdnet, bsg]);
    await refresh();
    await refresh();
    expect(name()).toBe('mustarastas');
  });

  it('lets the newer of two overlapping calls win when its list arrives first', async () => {
    const { refresh, name } = await load();
    const older = Promise.withResolvers<InstalledModel[]>();
    h.listModels.mockReturnValueOnce(older.promise).mockResolvedValueOnce([bsg]);
    const first = refresh();
    await refresh();
    older.resolve([birdnet]);
    await first;
    expect(name()).toBe('mustarastas');
    expect(sent()).toEqual([event(bsg)]);
  });

  it('lets the newer of two overlapping calls win when the older one is still loading its names', async () => {
    const { refresh, name } = await load();
    const settings = Promise.withResolvers<{ species_language: string }>();
    h.listModels.mockResolvedValueOnce([birdnet]).mockResolvedValueOnce([bsg]);
    h.getSettings.mockReturnValueOnce(settings.promise);
    const first = refresh();
    await vi.waitFor(() => {
      expect(h.getSettings).toHaveBeenCalledTimes(1);
    });
    await refresh();
    settings.resolve({ species_language: 'sv' });
    await first;
    expect(name()).toBe('mustarastas');
    expect(sent()).toEqual([event(bsg)]);
  });

  it('still applies an older list when birda fails to answer the newer call', async () => {
    const { refresh, name } = await load();
    const older = Promise.withResolvers<InstalledModel[]>();
    h.listModels.mockReturnValueOnce(older.promise).mockRejectedValueOnce(new Error('birda failed'));
    const first = refresh();
    await refresh();
    older.resolve([birdnet]);
    await first;
    expect(name()).toBe('koltrast');
    expect(sent()).toEqual([event(birdnet)]);
  });

  it('keeps the names when no model is left, and sends the empty list', async () => {
    const { refresh, name } = await load();
    h.listModels.mockResolvedValueOnce([birdnet]).mockResolvedValueOnce([]);
    await refresh();
    await refresh();
    expect(name()).toBe('koltrast');
    expect(sent()).toEqual([event(birdnet), event()]);
  });
});

describe('refreshInstalledModels with a label file that cannot be read', () => {
  it('sends the list and keeps the names', async () => {
    const { refresh, name } = await load();
    const broken = { ...bsg, labels_path: path.join(dir, 'gone-fi.txt') };
    h.listModels.mockResolvedValueOnce([birdnet]).mockResolvedValueOnce([birdnet, broken]);
    await refresh();
    await refresh();
    expect(name()).toBe('koltrast');
    expect(sent()).toEqual([event(birdnet), event(birdnet, broken)]);
  });
});

describe('retryInstalledModels', () => {
  it('does it again only when birda left the newest call unanswered', async () => {
    const { refresh, retry, name } = await load();
    await retry();
    expect(h.listModels).not.toHaveBeenCalled();

    h.listModels.mockRejectedValueOnce(new Error('did not finish within 30 s')).mockResolvedValue([birdnet]);
    await refresh();
    expect(name()).toBeUndefined();
    // Signs that birda works again can come together.
    await Promise.all([retry(), retry()]);
    expect(name()).toBe('koltrast');
    expect(sent()).toEqual([event(birdnet)]);
    await retry();
    expect(h.listModels).toHaveBeenCalledTimes(2);
  });

  it('does it again when an older call fails after the newest one', async () => {
    const { refresh, retry, name } = await load();
    const older = Promise.withResolvers<InstalledModel[]>();
    h.listModels
      .mockReturnValueOnce(older.promise)
      .mockRejectedValueOnce(new Error('birda not found'))
      .mockResolvedValue([birdnet]);
    const first = refresh();
    await refresh();
    older.reject(new Error('did not finish within 30 s'));
    await first;
    await retry();
    expect(name()).toBe('koltrast');
  });

  it('leaves it to a newer call that is still waiting for birda', async () => {
    const { refresh, retry } = await load();
    const older = Promise.withResolvers<InstalledModel[]>();
    const newer = Promise.withResolvers<InstalledModel[]>();
    h.listModels.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
    const calls = [refresh(), refresh()];
    older.reject(new Error('birda failed'));
    await calls[0];
    await retry();
    expect(h.listModels).toHaveBeenCalledTimes(2);
    newer.resolve([birdnet]);
    await calls[1];
    expect(sent()).toEqual([event(birdnet)]);
  });
});
