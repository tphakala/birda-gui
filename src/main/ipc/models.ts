import { ipcMain } from 'electron';
import {
  listModels,
  listAvailable,
  installModel,
  modelInfo,
  removeModel,
  getManifest,
  cancelInstall,
  getDocument,
  getInstallStatus,
  lookUpRegions,
  ModelInstallBusyError,
  ModelInstallCancelledError,
  ModelInstallFailedError,
} from '../birda/models';
import { registerCoverageImages } from '../birda/coverageCache';
import { sendToWindows } from './broadcast';
import { refreshInstalledModels, retryInstalledModels } from './installed-models';
import type { ModelInstallFinished, ModelInstallRequest } from '$shared/types';
import { setDefaultModel } from '../birda/config';

// Model id/region/variant become birda CLI args; reject anything that is not a
// plain identifier (in particular a leading "-" that birda would read as a flag).
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** Rejects a model id from the renderer that is not a plain identifier. */
function assertModelId(id: unknown): asserts id is string {
  if (typeof id !== 'string' || !SAFE_ID.test(id)) throw new Error('Invalid model id');
}

export function registerModelHandlers(): void {
  ipcMain.handle('birda:models-list', async () => {
    const models = await listModels();
    void retryInstalledModels();
    return models;
  });

  ipcMain.handle('birda:models-available', async () => {
    return listAvailable();
  });

  ipcMain.handle('birda:models-manifest', async (_event, id: unknown) => {
    assertModelId(id);
    const manifest = await getManifest(id);
    // The birda-map:// protocol fetches coverage images only for regions noted here.
    registerCoverageImages(manifest.id, manifest.variants);
    return manifest;
  });

  ipcMain.handle('birda:models-region-lookup', async (_event, id: unknown, lat: unknown, lon: unknown) => {
    assertModelId(id);
    if (typeof lat !== 'number' || typeof lon !== 'number' || !(Math.abs(lat) <= 90) || !(Math.abs(lon) <= 180)) {
      throw new Error('Invalid coordinates');
    }
    return lookUpRegions(id, lat, lon);
  });

  ipcMain.handle('birda:models-document', async (_event, id: unknown, sha256: unknown) => {
    assertModelId(id);
    if (typeof sha256 !== 'string') throw new Error('Invalid document');
    return getDocument(id, sha256);
  });

  ipcMain.handle('birda:models-install', async (_event, opts: ModelInstallRequest, agreedDocuments: unknown = []) => {
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- renderer input is untrusted
    if (typeof opts !== 'object' || opts === null || typeof opts.id !== 'string' || !SAFE_ID.test(opts.id)) {
      throw new Error('Invalid model install options');
    }
    for (const value of [opts.region, opts.variant]) {
      if (value !== undefined && (typeof value !== 'string' || !SAFE_ID.test(value))) {
        throw new Error('Invalid model install options');
      }
    }
    if (!Array.isArray(agreedDocuments) || !agreedDocuments.every((doc) => typeof doc === 'string')) {
      throw new Error('Invalid model install options');
    }
    const request: ModelInstallRequest = { id: opts.id, region: opts.region, variant: opts.variant };
    // Progress and the outcome go to every window, so one reloaded mid-install can follow and finish it.
    const finished = (outcome: ModelInstallFinished['outcome'], error?: string, errorCode?: string) => {
      sendToWindows('birda:models-install-finished', {
        request,
        outcome,
        error,
        errorCode,
      } satisfies ModelInstallFinished);
      // However it ended: a Stop can come after birda has added the model.
      void refreshInstalledModels();
    };
    try {
      const result = await installModel(request, agreedDocuments, (progress) => {
        sendToWindows('birda:models-install-progress', progress);
      });
      finished('installed');
      return result;
    } catch (err) {
      // A request refused because another install is running never started, so it has no outcome to report.
      if (!(err instanceof ModelInstallBusyError)) {
        finished(
          err instanceof ModelInstallCancelledError ? 'cancelled' : 'failed',
          (err as Error).message,
          err instanceof ModelInstallFailedError ? err.code : undefined,
        );
      }
      throw err;
    }
  });

  ipcMain.handle('birda:models-install-status', () => getInstallStatus());

  ipcMain.handle('birda:models-install-cancel', () => {
    return cancelInstall();
  });

  ipcMain.handle('birda:models-info', async (_event, name: string) => {
    return modelInfo(name);
  });

  ipcMain.handle('birda:models-set-default', async (_event, modelId: string) => {
    await setDefaultModel(modelId);
    await refreshInstalledModels();
  });

  ipcMain.handle('birda:models-remove', async (_event, modelId: string) => {
    try {
      return await removeModel(modelId);
    } finally {
      // Also after a failure: birda drops the model from its configuration before it deletes the files.
      await refreshInstalledModels();
    }
  });
}
