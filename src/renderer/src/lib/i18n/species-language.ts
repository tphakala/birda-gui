import { getLanguage } from './languages';

interface SpeciesLanguage {
  code: string;
  name: string;
}

/**
 * The species languages to choose from, and which one to show as chosen: the
 * wanted one if the model offers it, else English, else the first. A model that
 * offers none leaves no choice, so the wanted one stays.
 */
export function speciesLanguages(
  offered: SpeciesLanguage[],
  wanted: string,
): { choices: SpeciesLanguage[]; selected: string } {
  if (offered.length === 0) {
    return { choices: [{ code: wanted, name: getLanguage(wanted)?.englishName ?? wanted }], selected: wanted };
  }
  const selected = [wanted, 'en'].find((code) => offered.some((language) => language.code === code));
  return { choices: offered, selected: selected ?? offered[0].code };
}
