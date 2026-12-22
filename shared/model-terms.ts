import type { ModelDocument } from './types';

/** Identifies one revision of a document: its checksum, or its URL when the publisher gives none. */
export const documentKey = (doc: ModelDocument): string => doc.sha256 ?? doc.url;

/** The documents a user has to agree to before birda installs the model. */
export const requiredDocuments = (documents: ModelDocument[] | undefined): ModelDocument[] =>
  (documents ?? []).filter((doc) => doc.requires_agreement);
