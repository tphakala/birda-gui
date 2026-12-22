import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';

const ALLOWED_INVOKE_CHANNELS = new Set([
  'annotations:list',
  'annotations:upsert',
  'annotations:delete',
  'annotations:resolve-file',
  'app:get-settings',
  'app:set-settings',
  'app:check-birda',
  'birda:analyze',
  'birda:analysis-status',
  'birda:cancel-analysis',
  'birda:config-show',
  'birda:config-path',
  'birda:models-list',
  'birda:models-available',
  'birda:models-manifest',
  'birda:models-region-lookup',
  'birda:models-document',
  'birda:models-install',
  'birda:models-install-cancel',
  'birda:models-install-status',
  'birda:models-info',
  'birda:models-set-default',
  'birda:models-remove',
  'birda:extract-clip',
  'clip:save-spectrogram',
  'clip:get-spectrogram',
  'clip:export-region',
  'catalog:get-runs',
  'catalog:delete-run',
  'catalog:set-run-timezone',
  'catalog:get-detections',
  'catalog:get-run-species',
  'catalog:get-hourly-detections',
  'catalog:search-species',
  'catalog:get-species-summary',
  'catalog:species-locations',
  'catalog:location-species',
  'catalog:get-locations',
  'catalog:get-locations-with-counts',
  'catalog:stats',
  'catalog:clear-database',
  'catalog:db-health',
  'catalog:db-optimize',
  'catalog:db-vacuum',
  'labels:resolve-all',
  'labels:search-by-common-name',
  'labels:available-languages',
  'species:fetch',
  'species:save-list',
  'species:create-custom-list',
  'species:get-lists',
  'species:get-entries',
  'species:delete-list',
  'fs:open-file-dialog',
  'fs:open-executable-dialog',
  'fs:open-folder-dialog',
  'fs:read-coordinates',
  'fs:scan-source',
  'fs:open-in-explorer',
  'app:get-licenses',
  'gpu:detect-capabilities',
  'cuda:check-status',
  'cuda:get-download-size',
  'cuda:download',
  'cuda:cancel-download',
  'cuda:remove',
  'system:get-locale',
  'app:get-version',
  'app:get-data-path',
]);

const ALLOWED_RECEIVE_CHANNELS = new Set([
  'birda:analysis-progress',
  'birda:analysis-status-changed',
  'birda:models-changed',
  'birda:models-install-progress',
  'birda:models-install-finished',
  'cuda:download-progress',
  'cuda:download-finished',
  'app:log',
  'menu:open-file',
  'menu:open-folder',
  'menu:switch-tab',
  'menu:focus-search',
  'menu:toggle-log',
  'menu:setup-wizard',
  'menu:show-licenses',
]);

contextBridge.exposeInMainWorld('birda', {
  invoke: (channel: string, ...args: unknown[]) => {
    if (!ALLOWED_INVOKE_CHANNELS.has(channel)) {
      return Promise.reject(new Error(`IPC channel not allowed: ${channel}`));
    }
    // Electron prefixes a handler's error with "Error invoking remote method '...': Error: ";
    // strip it so the renderer shows the handler's own message.
    return ipcRenderer.invoke(channel, ...args).catch((err: unknown) => {
      if (err instanceof Error) {
        err.message = err.message.replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, '');
      }
      throw err;
    });
  },
  on: (channel: string, callback: (...args: unknown[]) => void) => {
    if (!ALLOWED_RECEIVE_CHANNELS.has(channel)) {
      throw new Error(`IPC receive channel not allowed: ${channel}`);
    }
    const listener = (_event: IpcRendererEvent, ...args: unknown[]) => {
      callback(...args);
    };
    ipcRenderer.on(channel, listener);
    // Removes only this listener, so one subscriber cannot drop another's.
    return () => {
      ipcRenderer.removeListener(channel, listener);
    };
  },
});
