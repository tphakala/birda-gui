import type { InstalledModel, ManifestVariant, ModelManifest } from '$shared/types';

/** What the gallery's views can do with a model. ModelGallery carries these out, with their dialogs. */
export interface GalleryActions {
  /** A model is being installed, changed or removed; birda does one at a time. */
  readonly busy: boolean;
  /** Installs a variant, or updates it when it is installed. */
  install: (manifest: ModelManifest, variant: ManifestVariant) => void;
  cancelInstall: () => void;
  setDefault: (model: InstalledModel) => void;
  remove: (model: InstalledModel) => void;
}
