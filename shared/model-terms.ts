import type { ModelDocument, ModelLicense, ModelManifest } from './types';

/** What a user accepts before installing from a model family. A manifest has all of it. */
export interface ModelTerms extends Pick<ModelManifest, 'id' | 'name' | 'documents'> {
  /** Without a manifest it is not known whether attribution is required. */
  license: Omit<ModelLicense, 'attribution_required'> & Partial<Pick<ModelLicense, 'attribution_required'>>;
}

/** The documents a user has to agree to before birda installs the model. */
export const requiredDocuments = (documents: ModelDocument[] | undefined): ModelDocument[] =>
  (documents ?? []).filter((doc) => doc.requires_agreement);

/** One key per required document and revision: its checksum, or its URL when the publisher gives none. */
export const agreementKeys = (documents: ModelDocument[] | undefined): string[] =>
  requiredDocuments(documents).map((doc) => doc.sha256 ?? doc.url);
