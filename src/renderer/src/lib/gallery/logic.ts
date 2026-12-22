// Pure, framework-free gallery logic, extracted from the Svelte components so it
// can be unit tested. Nothing here touches runes, the DOM, or IPC.
import type { GeoPoint, InstalledModel, ManifestVariant, ModelManifest, RegionCountries } from '$shared/types';

/** Families birda withdrew from its registry, which can still be installed, and the family to use instead. */
const REPLACED_FAMILIES = new Map([['birdnet-v30', { name: 'BirdNET V3.0 preview', by: 'birdnet-plus-v30' }]]);

/** The registry id a model was installed from. birda releases that did not record it (1.8.1) named the model after it. */
export const familyOf = (model: InstalledModel): string => model.registry_id ?? model.id;

/** The withdrawn family a model came from, if it did: its name and the family that replaces it. */
export function replacedFamily(model: InstalledModel): { name: string; by: string } | undefined {
  return model.registry_id === undefined ? undefined : REPLACED_FAMILIES.get(model.registry_id);
}

/** Lowercase and strip diacritics so "aland" matches "Åland". */
export function foldText(s: string): string {
  return s
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .replaceAll('\u2019', "'")
    .toLowerCase();
}

/**
 * Collapse hardware variants (fp32/fp16/...) to one entry per region. birda
 * auto-selects the hardware variant at install time, so the gallery installs by
 * region only; the manifest's default_variant is the preferred representative.
 */
export function regionalVariants(manifest: ModelManifest | undefined): (ManifestVariant & { region: string })[] {
  const byRegion = new Map<string, ManifestVariant & { region: string }>();
  for (const v of manifest?.variants ?? []) {
    if (!v.region) continue;
    if (!byRegion.has(v.region) || v.id === manifest?.default_variant)
      byRegion.set(v.region, { ...v, region: v.region });
  }
  return [...byRegion.values()];
}

/** The family's global variant (no region), preferring default_variant. */
export function globalVariant(manifest: ModelManifest): ManifestVariant | undefined {
  return (
    manifest.variants.find((v) => !v.region && v.id === manifest.default_variant) ??
    manifest.variants.find((v) => !v.region)
  );
}

export interface RegionGroup<V extends ManifestVariant = ManifestVariant> {
  slug: string;
  name: string;
  order: number;
  items: V[];
}

/** Group region variants by continent, ordered by the manifest's group_order. */
export function groupVariants<V extends ManifestVariant>(variants: V[]): RegionGroup<V>[] {
  const byGroup = new Map<string, RegionGroup<V>>();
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

/** The country a search matched, and whether the region covers it in full. */
export interface CountryHit {
  country: string;
  coverage: keyof RegionCountries;
}

export interface RegionMatch<V extends ManifestVariant = ManifestVariant> {
  variant: V;
  hit?: CountryHit;
}

/** Whether a folded query starts a word of the text, so "aland" finds "Åland Islands" but not "New Zealand". */
function startsWord(text: string | undefined, query: string): boolean {
  const folded = foldText(text ?? '');
  for (let at = folded.indexOf(query); at !== -1; at = folded.indexOf(query, at + 1)) {
    if (at === 0 || !/[\p{L}\p{N}]/u.test(folded[at - 1])) return true;
  }
  return false;
}

function findCountry(
  variant: ManifestVariant,
  matches: (name: string, code: string | undefined) => boolean,
): CountryHit | undefined {
  for (const coverage of ['core', 'partial'] as const) {
    // birda lists names and codes in the same order.
    const codes = variant.country_codes?.[coverage];
    const country = variant.countries?.[coverage]?.find((name, i) => matches(name, codes?.[i]));
    if (country !== undefined) return { country, coverage };
  }
  return undefined;
}

/**
 * Regions for a typed country or region, best first, by the rules of birda's
 * `regions_for_country` (`src/registry/region.rs`): a two-letter country code,
 * else an exact country name, else a word start in the region name, a country or
 * the continent. The first rule that finds anything wins.
 */
export function searchRegions<V extends ManifestVariant>(variants: V[], query: string): RegionMatch<V>[] {
  const text = query.trim();
  const folded = foldText(text);
  if (!folded) return [];

  const ranked = (find: (variant: V) => { rank: number; hit?: CountryHit } | undefined): RegionMatch<V>[] =>
    variants
      .flatMap((variant) => {
        const found = find(variant);
        return found ? [{ variant, ...found }] : [];
      })
      .sort((a, b) => a.rank - b.rank)
      .map(({ variant, hit }) => (hit ? { variant, hit } : { variant }));
  const byCountry = (variant: V, matches: Parameters<typeof findCountry>[1]) => {
    const hit = findCountry(variant, matches);
    return hit && { rank: hit.coverage === 'core' ? 1 : 2, hit };
  };

  if (/^[a-z]{2}$/i.test(text)) {
    const byCode = ranked((v) => byCountry(v, (_, code) => code?.toLowerCase() === text.toLowerCase()));
    if (byCode.length > 0) return byCode;
  }
  const byName = ranked((v) => byCountry(v, (name) => foldText(name) === folded));
  if (byName.length > 0) return byName;
  return ranked((v) => {
    if (startsWord(v.region_name, folded)) return { rank: 0 };
    return (
      byCountry(v, (name) => startsWord(name, folded)) ?? (startsWord(v.group_name, folded) ? { rank: 3 } : undefined)
    );
  });
}

const COORDINATES = /^([+-]?\d+(?:[.,]\d+)?)\s*\u00b0?\s*([NS]?)[\s,;]+([+-]?\d+(?:[.,]\d+)?)\s*\u00b0?\s*([EW]?)$/i;

/** Reads "60.17, 24.94", "60,17 24,94" or "33.9 S 18.4 E" as a point; null for anything else. */
export function parseCoordinates(text: string): GeoPoint | null {
  const match = COORDINATES.exec(text.trim());
  if (!match) return null;
  const degrees = (value: string, side: string, negative: string): number =>
    Number(value.replace(',', '.')) * (side.toUpperCase() === negative ? -1 : 1);
  const lat = degrees(match[1], match[2], 'S');
  const lon = degrees(match[3], match[4], 'W');
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat, lon } : null;
}

/** The manifest variant an installed model came from: same region, and same hardware variant when it is still published. */
export function variantForModel(
  model: InstalledModel,
  manifest: ModelManifest | undefined,
): ManifestVariant | undefined {
  const inRegion = manifest?.variants.filter((v) => v.region === model.region) ?? [];
  return inRegion.find((v) => v.id === model.variant) ?? inRegion.at(0);
}

/**
 * Whether birda publishes a newer build of the file a model was installed from.
 * Builds count up per file; the entry's own build stands in for a variant that
 * states none. A missing build on either side means no known update.
 */
export function hasUpdate(model: InstalledModel, manifest: ModelManifest | undefined): boolean {
  const latest = variantForModel(model, manifest)?.build ?? manifest?.build;
  return latest !== undefined && model.installed_build !== undefined && latest > model.installed_build;
}
