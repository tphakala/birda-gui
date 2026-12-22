import type { InstalledModel } from './types';

/**
 * The model the app uses unless told otherwise: birda's default, else the first
 * in its list, since an install from the app sets no default.
 */
export const defaultModel = (models: InstalledModel[]): InstalledModel | undefined =>
  models.find((model) => model.is_default) ?? models.at(0);
