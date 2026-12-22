import path from 'path';
import { FileLabelProvider } from './file-label-provider';

export interface LabelProvider {
  getCommonName(scientificName: string): string | null;
  searchByCommonName(query: string): string[];
  resolveAll(scientificNames: string[]): Map<string, string>;
  isLoaded(): boolean;
}

let activeProvider: LabelProvider | null = null;

export function setLabelProvider(provider: LabelProvider): void {
  activeProvider = provider;
}

export function searchByCommonName(query: string): string[] {
  return activeProvider?.searchByCommonName(query) ?? [];
}

export function resolveAll(scientificNames: string[]): Map<string, string> {
  return activeProvider?.resolveAll(scientificNames) ?? new Map<string, string>();
}

// --- Loading ---

/**
 * Build the labels file path for a given language.
 * @param labelsPath The model's default labels_path (e.g., .../birdnet-v24-en.txt)
 * @param language The language code (e.g., "fi")
 * @returns The language-specific path, or the original labelsPath if it can't be derived
 */
function buildLabelsPath(labelsPath: string, language: string): string {
  const dir = path.dirname(labelsPath);
  const ext = path.extname(labelsPath);
  const basename = path.basename(labelsPath, ext);

  const parts = basename.split('-');
  if (parts.length < 2) return labelsPath;

  const lastPart = parts[parts.length - 1];
  const secondToLastPart = parts.length >= 3 ? parts[parts.length - 2] : '';
  let langParts: number;

  // A two-part language suffix is a lowercase code plus an uppercase region (BCP 47, e.g. pt-BR).
  // Requiring uppercase keeps 2-lowercase-letter model segments (e.g. "go") out of the suffix.
  if (parts.length >= 3 && /^[a-z]{2}$/.test(secondToLastPart) && /^[A-Z]{2}$/.test(lastPart)) {
    langParts = 2;
  } else if (/^[a-z]{2}$/.test(lastPart)) {
    langParts = 1;
  } else {
    return labelsPath; // Doesn't match pattern
  }

  const prefixStr = parts.slice(0, parts.length - langParts).join('-');
  return path.join(dir, `${prefixStr}-${language}${ext}`);
}

async function readLabels(labelsPath: string): Promise<LabelProvider> {
  const provider = new FileLabelProvider();
  await provider.load(labelsPath);
  console.log(`[labels] Read ${labelsPath}`);
  return provider;
}

/**
 * Reads a model's species names in a language, or in the model's own when it has no label file for that one.
 * @param labelsPath The model's own label file, as birda reports it
 */
export async function loadLabels(labelsPath: string, language: string): Promise<LabelProvider> {
  const wanted = buildLabelsPath(labelsPath, language);
  if (wanted !== labelsPath) {
    try {
      return await readLabels(wanted);
    } catch (err) {
      console.warn(`[labels] Could not read ${wanted}:`, err instanceof Error ? err.message : err);
    }
  }
  return readLabels(labelsPath);
}
