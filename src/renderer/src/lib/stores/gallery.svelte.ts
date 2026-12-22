import { SvelteSet } from 'svelte/reactivity';
import * as m from '$paraglide/messages';
import { familyOf, regionalVariants, replacedFamily } from '$lib/gallery/logic';
import { termsKeys } from '$lib/gallery/terms';
import { appState } from '$lib/stores/app.svelte';
import { getBirdaConfig, getLocations, getModelManifest, listAvailableModels, listModels } from '$lib/utils/ipc';
import { latestRequest } from '$lib/utils/latest';
import type { AvailableModel, GeoPoint, InstalledModel, ModelManifest } from '$shared/types';

/** Where the user records: a saved location, birda's configured one, or a point picked on the map. */
export interface Place extends GeoPoint {
  name?: string | undefined;
}

interface GalleryState {
  tab: 'installed' | 'browse';
  /** Set once the tab was chosen, by the first load or by the user; later loads leave it alone. */
  tabChosen: boolean;
  loading: boolean;
  /** Every model family birda offers. */
  available: AvailableModel[];
  /** Manifests by family id. A family whose manifest could not be read is in manifestErrors instead. */
  manifests: Record<string, ModelManifest>;
  manifestErrors: Record<string, string>;
  /** Registry id of the family shown in Browse; empty until the families are known. */
  family: string;
  installed: InstalledModel[];
  /** What the user accepted, see termsKeys. */
  acceptedTerms: SvelteSet<string>;
  /** Places to choose from, best guess first. */
  places: Place[];
  /** The place models are suggested for. */
  place: Place | null;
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

export const galleryStore: GalleryState = $state({
  tab: 'installed',
  tabChosen: false,
  loading: false,
  available: [],
  manifests: {},
  manifestErrors: {},
  family: '',
  installed: [],
  acceptedTerms: new SvelteSet(readAcceptedTerms()),
  places: [],
  place: null,
});

// Typed so that a family without a manifest is undefined: indexing the record is not.
export const manifestOf = (family: string): ModelManifest | undefined => galleryStore.manifests[family];

/** A family's name with the region, such as "BirdNET+ V3.0 · Nordic". A family with regions calls its other model global. */
export function titleOf(family: string, region: string | undefined, name = manifestOf(family)?.name ?? family): string {
  const regions = regionalVariants(manifestOf(family));
  const place = region
    ? (regions.find((v) => v.region === region)?.region_name ?? region)
    : regions.length > 0 && m.gallery_global_title();
  return place ? `${name} · ${place}` : name;
}

/** An installed model's title; its own name when birda does not offer it. */
export function modelTitle(model: InstalledModel): string {
  const replaced = replacedFamily(model);
  return replaced ? titleOf(replaced.by, model.region, replaced.name) : titleOf(familyOf(model), model.region);
}

/** Remembers that a family's license and required documents were accepted in their current revision. */
export function acceptTerms(manifest: ModelManifest): void {
  for (const key of termsKeys(manifest)) galleryStore.acceptedTerms.add(key);
  try {
    localStorage.setItem(ACCEPTED_KEY, JSON.stringify([...galleryStore.acceptedTerms]));
  } catch {
    // Without storage the terms are asked for again next time.
  }
}

/** Reloads the installed models and keeps the app-wide selected model in step with birda's default. */
export async function refreshInstalled(): Promise<void> {
  galleryStore.installed = await listModels();
  appState.selectedModel = galleryStore.installed.find((model) => model.is_default)?.id ?? '';
}

/** Reads one family's manifest again. */
export async function refreshManifest(family: string): Promise<void> {
  galleryStore.manifests[family] = await getModelManifest(family);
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
    const manifests: Record<string, ModelManifest> = {};
    const errors: Record<string, string> = {};
    results.forEach((result, i) => {
      const { id } = available[i];
      if (result.status === 'fulfilled') manifests[id] = result.value;
      else errors[id] = result.reason instanceof Error ? result.reason.message : String(result.reason);
    });
    Object.assign(galleryStore, { available, manifests, manifestErrors: errors });
    if (!available.some((model) => model.id === galleryStore.family)) galleryStore.family = available.at(0)?.id ?? '';
    if (!galleryStore.tabChosen) {
      galleryStore.tab = galleryStore.installed.length > 0 ? 'installed' : 'browse';
      galleryStore.tabChosen = true;
    }
  } finally {
    if (isLatest()) galleryStore.loading = false;
  }
}

/** Whether two places are the same point. The store wraps what it holds, so the objects themselves differ. */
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
  galleryStore.tabChosen = true;
}
