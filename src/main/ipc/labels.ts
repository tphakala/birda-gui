import { ipcMain } from 'electron';
import { searchByCommonName, resolveAll } from '../labels/label-service';
import { getRegistryLanguages, type RegistryLanguage } from '../birda/config';
import { listModels } from '../birda/models';
import { defaultModel } from '$shared/installed-models';

export function registerLabelHandlers(): void {
  ipcMain.handle('labels:resolve-all', (_event, scientificNames: string[]) => {
    const map = resolveAll(scientificNames);
    return Object.fromEntries(map);
  });

  ipcMain.handle('labels:search-by-common-name', (_event, query: string) => {
    return searchByCommonName(query);
  });

  ipcMain.handle('labels:available-languages', async (): Promise<{ code: string; name: string }[]> => {
    try {
      const model = defaultModel(await listModels());
      const languages = model ? await getRegistryLanguages(model.id) : [];
      return languages.map((l: RegistryLanguage) => ({ code: l.code, name: l.name }));
    } catch {
      return [];
    }
  });
}
