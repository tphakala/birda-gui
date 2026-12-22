// Pure, framework-free gallery logic, extracted from the Svelte components so it
// can be unit tested. Nothing here touches runes, the DOM, or IPC.
import type { GeoPoint, InstalledModel, ManifestVariant, ModelManifest, RegionCountries } from '$shared/types';

/** Families birda withdrew from its registry, which can still be installed, and the family to use instead. */
const REPLACED_FAMILIES = new Map([['birdnet-v30', { name: 'BirdNET V3.0 preview', by: 'birdnet-plus-v30' }]]);

/** The registry id a model was installed from. birda releases that did not record it (1.8.1) named the model after it. */
export const familyOf = (model: InstalledModel): string => model.registry_id ?? model.id;

/**
 * The family and region in a model id, for a model that is no longer installed.
 * birda calls a regional model `<family>-<region>`; an id whose region is in none
 * of the manifests is taken for a family's.
 */
export function splitModelId(
  id: string,
  manifests: (ModelManifest | undefined)[],
): { family: string; region?: string } {
  for (const manifest of manifests) {
    const region = manifest?.variants.find((v) => v.region && id === `${manifest.id}-${v.region}`)?.region;
    if (manifest && region) return { family: manifest.id, region };
  }
  return { family: id };
}

/** The withdrawn family a model came from, if it did: its name and the family that replaces it. */
export function replacedFamily(model: InstalledModel): { name: string; by: string } | undefined {
  return model.registry_id === undefined ? undefined : REPLACED_FAMILIES.get(model.registry_id);
}

/**
 * Lowercase, strip diacritics and write punctuation as it is typed, so "aland"
 * matches "Åland". Unicode does not split the last three letters into a base
 * letter and an accent.
 */
export function foldText(s: string): string {
  return s
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .replaceAll('\u2019', "'")
    .replaceAll('\u2013', '-')
    .toLowerCase()
    .replaceAll('ł', 'l')
    .replaceAll('ø', 'o')
    .replaceAll('æ', 'ae');
}

/**
 * Collapse hardware variants (fp32/fp16/...) to one entry per region. birda
 * auto-selects the hardware variant at install time, so the gallery installs by
 * region only; the manifest's default_variant is the preferred representative.
 * They come in birda's order (`ModelEntry::regions`): by continent, then by name.
 */
export function regionalVariants(manifest: ModelManifest | undefined): (ManifestVariant & { region: string })[] {
  const byRegion = new Map<string, ManifestVariant & { region: string }>();
  for (const v of manifest?.variants ?? []) {
    if (!v.region) continue;
    if (!byRegion.has(v.region) || v.id === manifest?.default_variant)
      byRegion.set(v.region, { ...v, region: v.region });
  }
  const nameOf = (v: ManifestVariant): string => v.region_name ?? '';
  return [...byRegion.values()].sort(
    (a, b) => a.group_order - b.group_order || Number(nameOf(a) > nameOf(b)) - Number(nameOf(a) < nameOf(b)),
  );
}

/**
 * The variant an installed model or an install request refers to: the one of its
 * region, by preference the same hardware variant, then the one birda installs by
 * default.
 */
export function variantFor(
  { region, variant }: { region?: string | undefined; variant?: string | undefined },
  manifest: ModelManifest | undefined,
): ManifestVariant | undefined {
  const inRegion = manifest?.variants.filter((v) => v.region === region) ?? [];
  return (
    inRegion.find((v) => v.id === variant) ?? inRegion.find((v) => v.id === manifest?.default_variant) ?? inRegion.at(0)
  );
}

/** The family's global variant, if it has one. */
export const globalVariant = (manifest: ModelManifest): ManifestVariant | undefined => variantFor({}, manifest);

export interface RegionGroup {
  slug: string;
  name: string;
  order: number;
  items: ManifestVariant[];
}

/** Group region variants by continent, ordered by the manifest's group_order. */
export function groupVariants(variants: ManifestVariant[]): RegionGroup[] {
  const byGroup = new Map<string, RegionGroup>();
  for (const v of variants) {
    const slug = v.group ?? 'other';
    let group = byGroup.get(slug);
    if (!group) {
      group = { slug, name: v.group_name ?? slug, order: v.group_order, items: [] };
      byGroup.set(slug, group);
    }
    group.items.push(v);
  }
  return [...byGroup.values()].sort((a, b) => a.order - b.order);
}

/** A country's names, the one to show first, given birda's English name and its ISO code. */
export type CountryNamer = (english: string, code: string | undefined) => string[];

/**
 * Names countries in a UI language. birda's own name is always among the names:
 * the one to show in English, else the last, and the only one of a country
 * without a usable code.
 */
export function countryNamer(locale: string): CountryNamer {
  // The app's Portuguese is European; plain pt is Brazilian to Intl.
  const locales = locale === 'pt' ? ['pt-PT', 'pt'] : [locale];
  const sources = locales.map((tag) => new Intl.DisplayNames([tag], { type: 'region', fallback: 'none' }));
  return (english, code) => {
    const local = sources.flatMap((names) => {
      try {
        return (code === undefined ? undefined : names.of(code)) ?? [];
      } catch {
        return []; // The code is malformed
      }
    });
    return locale === 'en' ? [english, ...local] : [...local, english];
  };
}

export interface Country {
  /** In the UI language. */
  name: string;
  /** All it can be found by, that one included. */
  names: string[];
  code: string | undefined;
}

/** The countries a region covers in full (core) or in part. */
export const countriesOf = (
  variant: ManifestVariant,
  coverage: keyof RegionCountries,
  namesOf: CountryNamer,
): Country[] =>
  (variant.countries?.[coverage] ?? []).map((english, i) => {
    // birda lists names and codes in the same order.
    const code = variant.country_codes?.[coverage]?.[i];
    const names = namesOf(english, code);
    return { name: names[0], names, code };
  });

/** The country a search matched, by its name in the UI language, and whether the region covers it in full. */
export interface CountryHit {
  country: string;
  coverage: keyof RegionCountries;
}

export interface RegionMatch {
  variant: ManifestVariant;
  /** Lower is better. */
  rank: number;
  hit?: CountryHit | undefined;
}

/** Whether a folded query starts a word of the text, so "aland" finds "Åland Islands" but not "New Zealand". */
function startsWord(text: string | undefined, query: string): boolean {
  const folded = foldText(text ?? '');
  for (let at = folded.indexOf(query); at !== -1; at = folded.indexOf(query, at + 1)) {
    if (at === 0 || !/[\p{L}\p{N}]/u.test(folded[at - 1])) return true;
  }
  return false;
}

/** Names in the UI language, for what birda names in English only. */
export interface LocalNames {
  country: CountryNamer;
  /** A continent's name, given birda's slug and English name. */
  continent: (slug: string | undefined, english: string | undefined) => string | undefined;
}

/**
 * Regions for a typed country or region, best first, by the rules of birda's
 * `regions_for_country` (`src/registry/region.rs`): a two-letter country code,
 * else an exact country name, else a word start in the region name, a country or
 * the continent. The first rule that finds anything wins. Unlike birda, it knows
 * countries and continents by their names in the UI language too.
 */
export function searchRegions(variants: ManifestVariant[], query: string, names: LocalNames): RegionMatch[] {
  const text = query.trim();
  const folded = foldText(text);
  if (!folded) return [];

  const ranked = (find: (variant: ManifestVariant) => Omit<RegionMatch, 'variant'> | undefined): RegionMatch[] =>
    variants
      .flatMap((variant) => {
        const found = find(variant);
        return found ? [{ variant, ...found }] : [];
      })
      .sort((a, b) => a.rank - b.rank);
  const byCountry = (variant: ManifestVariant, matches: (country: Country) => boolean) => {
    for (const coverage of ['core', 'partial'] as const) {
      const country = countriesOf(variant, coverage, names.country).find(matches)?.name;
      if (country !== undefined) return { rank: coverage === 'core' ? 1 : 2, hit: { country, coverage } };
    }
    return undefined;
  };

  if (/^[a-z]{2}$/i.test(text)) {
    const byCode = ranked((v) => byCountry(v, ({ code }) => code?.toLowerCase() === text.toLowerCase()));
    if (byCode.length > 0) return byCode;
  }
  const byName = ranked((v) => byCountry(v, (c) => c.names.some((name) => foldText(name) === folded)));
  if (byName.length > 0) return byName;
  return ranked((v) => {
    if (startsWord(v.region_name, folded)) return { rank: 0 };
    const found = byCountry(v, (c) => c.names.some((name) => startsWord(name, folded)));
    if (found) return found;
    const continents = [names.continent(v.group, v.group_name), v.group_name];
    return continents.some((name) => startsWord(name, folded)) ? { rank: 3 } : undefined;
  });
}

const COORDINATES = /^([+-]?\d+(?:[.,]\d+)?)\s*\u00b0?\s*([NS]?)[\s,;]+([+-]?\d+(?:[.,]\d+)?)\s*\u00b0?\s*([EW]?)$/i;

/** Reads "60.17, 24.94", "60,17 24,94" or "33.9 S 18.4 E" as a point; null for anything else. */
export function parseCoordinates(text: string): GeoPoint | null {
  const match = COORDINATES.exec(text.trim());
  if (!match) return null;
  // A letter says which side it is, also after a minus: "-33.9 S" is south.
  const degrees = (value: string, side: string, negative: string): number => {
    const number = Number(value.replace(',', '.'));
    if (!side) return number;
    return side.toUpperCase() === negative ? -Math.abs(number) : Math.abs(number);
  };
  const lat = degrees(match[1], match[2], 'S');
  const lon = degrees(match[3], match[4], 'W');
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat, lon } : null;
}

/**
 * Whether birda publishes a newer version of an installed model, or a newer build
 * of the same version, which is how birda's docs/json-output.md says to tell. A
 * build is only comparable within one version. The entry's own build stands in for
 * a variant that states none, and a build missing on either side means no known
 * update.
 */
export function hasUpdate(model: InstalledModel, manifest: ModelManifest | undefined): boolean {
  if (manifest && model.installed_version !== undefined) {
    // Numeric, so 3.0.10 comes after 3.0.9.
    const newer = manifest.version.localeCompare(model.installed_version, 'en', { numeric: true });
    if (newer !== 0) return newer > 0;
  }
  const latest = variantFor(model, manifest)?.build ?? manifest?.build;
  return latest !== undefined && model.installed_build !== undefined && latest > model.installed_build;
}
