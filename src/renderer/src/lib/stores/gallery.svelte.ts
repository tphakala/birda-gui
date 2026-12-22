import { SvelteSet } from 'svelte/reactivity';
import { failureText } from '$shared/birda-error';
import { agreementKeys, type ModelTerms } from '$shared/model-terms';
import type { AvailableModel, GeoPoint, InstalledModel, ManifestVariant, ModelManifest } from '$shared/types';
import * as m from '$paraglide/messages';
import { familyOf, regionalVariants, replacedFamily, variantFor } from '$lib/gallery/logic';
import { termsKeys } from '$lib/gallery/terms';
import { appState } from '$lib/stores/app.svelte';
import { startModelInstall } from '$lib/stores/modelInstall.svelte';
import { formatFileSize, formatNumber } from '$lib/utils/format';
import { getBirdaConfig, getLocations, getModelManifest, listAvailableModels, listModels } from '$lib/utils/ipc';
import { latestRequest } from '$lib/utils/latest';

/** Where the user records: a saved location, birda's configured one, or a point picked on the map. */
export interface Place extends GeoPoint {
  name?: string | undefined;
}

const ACCEPTED_KEY = 'gallery.acceptedLicenses';

function readAcceptedTerms(): string[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(ACCEPTED_KEY) ?? '[]');
    return Array.isArray(stored) ? stored.filter((key) => typeof key === 'string') : [];
  } catch {
    return [];
  }
}

// What birda and the catalog return is only ever replaced whole, so it is raw
// state: reading a manifest's thousands of values through proxies is slow.
class GalleryStore {
  /** The view that shows. Null until the first load picks one; a later load leaves it alone. */
  tab = $state<'installed' | 'browse' | null>(null);
  loading = $state(false);
  /** Every model family birda offers. */
  available = $state.raw<AvailableModel[]>([]);
  /** Manifests by family id. A family whose manifest could not be read is in manifestErrors instead. */
  manifests = $state.raw<Partial<Record<string, ModelManifest>>>({});
  manifestErrors = $state.raw<Partial<Record<string, string>>>({});
  /** Registry id of the family shown in Browse; empty until the families are known. */
  family = $state('');
  installed = $state.raw<InstalledModel[]>([]);
  /** What the user accepted, see termsKeys. */
  readonly acceptedTerms = new SvelteSet(readAcceptedTerms());
  /** Places to choose from, best guess first. */
  places = $state.raw<Place[]>([]);
  /** The place models are suggested for. */
  place = $state.raw<Place | null>(null);
}

export const galleryStore = new GalleryStore();

/** A family's name with the region, such as "BirdNET+ V3.0 · Nordic". A family with regions calls its other model global. */
export function titleOf(family: string, region: string | undefined, name?: string): string {
  const manifest = galleryStore.manifests[family];
  const base = name ?? manifest?.name ?? family;
  if (region) return `${base} · ${variantFor({ region }, manifest)?.region_name ?? region}`;
  return regionalVariants(manifest).length > 0 ? `${base} · ${m.gallery_global_title()}` : base;
}

/** An installed model's title; its own name when birda does not offer it. */
export function modelTitle(model: InstalledModel): string {
  const replaced = replacedFamily(model);
  return replaced ? titleOf(replaced.by, model.region, replaced.name) : titleOf(familyOf(model), model.region);
}

/** What is known of a model's species count and download size, as text. */
export const variantFacts = (variant: ManifestVariant | undefined): string[] => [
  ...(variant?.classes === undefined ? [] : [m.species_speciesCount({ count: formatNumber(variant.classes) })]),
  ...(variant?.size_bytes === undefined ? [] : [formatFileSize(variant.size_bytes)]),
];

/** Installs a model whose terms the user accepted, now or earlier, and remembers that. Resolves like startModelInstall. */
export function installAccepted(terms: ModelTerms, region?: string): Promise<boolean> {
  for (const key of termsKeys(terms)) galleryStore.acceptedTerms.add(key);
  try {
    localStorage.setItem(ACCEPTED_KEY, JSON.stringify([...galleryStore.acceptedTerms]));
  } catch {
    // Without storage the terms are asked for again next time.
  }
  return startModelInstall({ id: terms.id, region }, agreementKeys(terms.documents));
}

/** Reloads the installed models and keeps the app-wide selected model in step with birda's default. */
export async function refreshInstalled(): Promise<void> {
  galleryStore.installed = await listModels();
  appState.selectedModel = galleryStore.installed.find((model) => model.is_default)?.id ?? '';
}

/** Reads one family's manifest again. */
export async function refreshManifest(family: string): Promise<void> {
  const manifest = await getModelManifest(family);
  galleryStore.manifests = { ...galleryStore.manifests, [family]: manifest };
}

const loadRequest = latestRequest();

/**
 * Loads the installed models, the families and their manifests. Rejects when
 * birda cannot list models; a family whose manifest fails is recorded in
 * manifestErrors and does not affect the others.
 */
export async function loadGallery(): Promise<void> {
  const isLatest = loadRequest();
  galleryStore.loading = true;
  try {
    const [available] = await Promise.all([listAvailableModels(), refreshInstalled()]);
    const results = await Promise.allSettled(available.map((model) => getModelManifest(model.id)));
    if (!isLatest()) return;
    const manifests: typeof galleryStore.manifests = {};
    const errors: typeof galleryStore.manifestErrors = {};
    results.forEach((result, i) => {
      const { id } = available[i];
      if (result.status === 'rejected') {
        errors[id] = failureText(result.reason);
        return;
      }
      // An unchanged manifest stays the same object, so a reload does not redraw the map.
      const known = galleryStore.manifests[id];
      manifests[id] = known && JSON.stringify(known) === JSON.stringify(result.value) ? known : result.value;
    });
    galleryStore.available = available;
    galleryStore.manifests = manifests;
    galleryStore.manifestErrors = errors;
    if (!available.some((model) => model.id === galleryStore.family)) galleryStore.family = available.at(0)?.id ?? '';
    galleryStore.tab ??= galleryStore.installed.length > 0 ? 'installed' : 'browse';
  } finally {
    if (isLatest()) galleryStore.loading = false;
  }
}

/** Whether two places are the same point. */
export const samePlace = (a: Place, b: Place): boolean => a.lat === b.lat && a.lon === b.lon;

/**
 * Finds the places to suggest models for: birda's configured location, then the
 * saved ones, newest first. Keeps the chosen place; without one, the first is used.
 */
export async function loadPlaces(): Promise<void> {
  const [config, saved] = await Promise.allSettled([getBirdaConfig(), getLocations()]);
  const places: Place[] = [];
  if (config.status === 'fulfilled') {
    const defaults = config.value.config.defaults as { latitude?: unknown; longitude?: unknown } | undefined;
    if (typeof defaults?.latitude === 'number' && typeof defaults.longitude === 'number') {
      places.push({ lat: defaults.latitude, lon: defaults.longitude });
    }
  }
  if (saved.status === 'fulfilled') {
    for (const { latitude: lat, longitude: lon, name } of saved.value) {
      const place = { lat, lon, name: name ?? undefined };
      if (!places.some((other) => samePlace(other, place))) places.push(place);
    }
  }
  galleryStore.places = places;
  galleryStore.place ??= places.at(0) ?? null;
}

/** Opens Browse, at one family when given. */
export function browseModels(family?: string): void {
  if (family !== undefined) galleryStore.family = family;
  galleryStore.tab = 'browse';
}
