import { listModels } from '../birda/models';
import { loadLabels, setLabelProvider, type LabelProvider } from '../labels/label-service';
import { settingsStore } from '../settings/store';
import { sendToWindows } from './broadcast';
import { defaultModel } from '$shared/installed-models';
import type { InstalledModel } from '$shared/types';

let calls = 0;
// The call whose list is the newest birda has answered with.
let newest = 0;
// Whether birda failed to answer the newest call.
let unanswered = false;

/**
 * Lists the installed models again, loads the species names of the default one
 * and sends the list to the windows. Call it after anything that can change the
 * models, the default, which birda is used or the species language. Never rejects.
 */
export async function refreshInstalledModels(): Promise<void> {
  const mine = ++calls;
  unanswered = false;
  let models: InstalledModel[];
  try {
    models = await listModels();
  } catch (err) {
    console.error('[models] Could not list the installed models:', err);
    if (mine === calls) unanswered = true;
    return;
  }
  if (mine < newest) return;
  newest = mine;

  const labelsPath = defaultModel(models)?.labels_path;
  let labels: LabelProvider | undefined;
  if (labelsPath) {
    try {
      labels = await loadLabels(labelsPath, (await settingsStore.get()).species_language || 'en');
    } catch (err) {
      console.error('[labels] Could not load the species names:', err);
    }
  }
  if (mine !== newest) return;
  // Without an await in between, so a page that was still given the old names hears of the new ones afterwards.
  if (labels) setLabelProvider(labels);
  sendToWindows('birda:models-changed', models);
}

/**
 * Refreshes again if birda failed to answer the newest refresh. Call it where
 * birda has just shown that it works. Never rejects.
 */
export async function retryInstalledModels(): Promise<void> {
  if (unanswered) await refreshInstalledModels();
}
