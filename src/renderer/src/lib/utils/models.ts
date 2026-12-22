import { defaultModel } from '$shared/installed-models';
import type { InstalledModel } from '$shared/types';

/**
 * Keeps the selected model in step with the installed ones. Give the returned
 * function each new list, or null while the list is not known, and the last one
 * again when an analysis ends; it returns the model to select. That stays the
 * selected one until it is gone or birda's default is another model than before,
 * and during an analysis, whose model it is.
 */
export function followSelectedModel(): (models: InstalledModel[] | null, selected: string, running: boolean) => string {
  // The list the selection was last matched with.
  let matched: InstalledModel[] | null = null;
  // Whether an analysis ran before there was one, so the selection is its model and not a guess.
  let used = false;
  const defaultId = (models: InstalledModel[]): string | undefined => models.find((model) => model.is_default)?.id;

  return (models, selected, running) => {
    if (running) {
      matched ??= models;
      used ||= matched === null;
      return selected;
    }
    if (!models) return selected;
    const now = defaultId(models);
    const keep = matched ? now === undefined || now === defaultId(matched) : used;
    matched = models;
    return keep && models.some((model) => model.id === selected) ? selected : (defaultModel(models)?.id ?? '');
  };
}
