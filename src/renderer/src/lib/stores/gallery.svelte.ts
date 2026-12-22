import { SvelteSet } from 'svelte/reactivity';
import { failureText } from '$shared/birda-error';
import { agreementKeys, type ModelTerms } from '$shared/model-terms';
import type { AvailableModel, GeoPoint, InstalledModel, ManifestVariant, ModelManifest } from '$shared/types';
import * as m from '$paraglide/messages';
import { familyOf, regionalVariants, replacedFamily, splitModelId, variantFor } from '$lib/gallery/logic';
import { termsKeys } from '$lib/gallery/terms';
import { cancelModelInstall, startModelInstall } from '$lib/stores/modelInstall.svelte';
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
  /** Models are being installed in turn, also in the moment between two of them. */
  installing = $state(false);
  /** Every model family birda offers. */
  available = $state.raw<AvailableModel[]>([]);
  /** Manifests by family id. A family whose manifest could not be read is in manifestErrors instead. */
  manifests = $state.raw<Partial<Record<string, ModelManifest>>>({});
  manifestErrors = $state.raw<Partial<Record<string, string>>>({});
  /** Registry id of the family shown in Browse; empty until the families are known. */
  family = $state('');
  /** The installed models, for the whole app. See setInstalled. */
  installed = $state.raw<InstalledModel[]>([]);
  /**
   * Whether that list is up to date. It is not before birda's first answer, after
   * a question birda did not answer, and from the end of an install to the next list.
   */
  installedKnown = $state(false);
  /** What the user accepted, see termsKeys. */
  readonly acceptedTerms = new SvelteSet(readAcceptedTerms());
  /** Places to choose from, best guess first. */
  places = $state.raw<Place[]>([]);
  /** The place models are suggested for. */
  place = $state.raw<Place | null>(null);
}

export const galleryStore = new GalleryStore();

/** A family's name, from its manifest or else from birda's list; its id when it is in neither. */
export const familyName = (family: string): string =>
  galleryStore.manifests[family]?.name ?? galleryStore.available.find((model) => model.id === family)?.name ?? family;

/** A family's name with the region, such as "BirdNET+ V3.0 · Nordic". A family with regions calls its other model global. */
export function titleOf(family: string, region: string | undefined, name = familyName(family)): string {
  const manifest = galleryStore.manifests[family];
  if (region) return `${name} · ${variantFor({ region }, manifest)?.region_name ?? region}`;
  return regionalVariants(manifest).length > 0 ? `${name} · ${m.gallery_global_title()}` : name;
}

/** An installed model's title; its own name when birda does not offer it. */
export function modelTitle(model: InstalledModel): string {
  const replaced = replacedFamily(model);
  return replaced ? titleOf(replaced.by, model.region, replaced.name) : titleOf(familyOf(model), model.region);
}

/**
 * The title of the model with this id. One that is not installed keeps its title
 * while its family's manifest is known; without that it is the family's name, or
 * the id.
 */
export function modelName(id: string): string {
  const model = galleryStore.installed.find((installed) => installed.id === id);
  if (model) return modelTitle(model);
  const { family, region } = splitModelId(id, Object.values(galleryStore.manifests));
  return titleOf(family, region);
}

/** What is known of a model's species count and download size, as text. */
export const variantFacts = (variant: ManifestVariant | undefined): string[] => [
  ...(variant?.classes === undefined ? [] : [m.species_speciesCount({ count: formatNumber(variant.classes) })]),
  ...(variant?.size_bytes === undefined ? [] : [formatFileSize(variant.size_bytes)]),
];

/** Remembers that the user accepted a family's terms. */
export function acceptTerms(terms: ModelTerms): void {
  for (const key of termsKeys(terms)) galleryStore.acceptedTerms.add(key);
  try {
    localStorage.setItem(ACCEPTED_KEY, JSON.stringify([...galleryStore.acceptedTerms]));
  } catch {
    // Without storage the terms are asked for again next time.
  }
}

/** Installs a model whose terms the user has accepted. Resolves like startModelInstall. */
export function installAccepted(terms: ModelTerms, region?: string): Promise<boolean> {
  return startModelInstall({ id: terms.id, region }, agreementKeys(terms.documents));
}

// Grows with each Stop, so a run of installs can tell that one was pressed since it began.
let stops = 0;

/**
 * Installs models whose terms the user accepted one after another, until one
 * fails or Stop is pressed. Goes on when the gallery is left.
 */
export async function installInTurn(items: { manifest: ModelManifest; variant: ManifestVariant }[]): Promise<void> {
  const before = stops;
  galleryStore.installing = true;
  try {
    for (const { manifest, variant } of items) {
      if (stops !== before || !(await installAccepted(manifest, variant.region))) return;
    }
  } finally {
    galleryStore.installing = false;
  }
}

/** Stops the install in flight and those that were to follow it. */
export function stopInstalls(): void {
  stops++;
  void cancelModelInstall();
}

const installedRequest = latestRequest();

/** Takes over a list of the installed models. An answer birda still owes to an earlier question is older, so it is dropped. */
export function setInstalled(models: InstalledModel[]): void {
  installedRequest();
  galleryStore.installed = models;
  galleryStore.installedKnown = true;
}

/**
 * Asks birda again, which also finds models that were changed with the CLI.
 * Rejects when birda cannot list them, unless a newer list or question has come meanwhile.
 */
export async function refreshInstalled(): Promise<void> {
  const isLatest = installedRequest();
  try {
    const models = await listModels();
    if (isLatest()) setInstalled(models);
  } catch (e) {
    if (!isLatest()) return;
    galleryStore.installedKnown = false;
    throw e;
  }
}

/** Reads one family's manifest, or notes why birda could not. Drops the result when it is no longer wanted. */
export async function loadManifest(family: string, wanted = () => true): Promise<void> {
  let manifest: ModelManifest | undefined;
  let error: string | undefined;
  try {
    manifest = await getModelManifest(family);
  } catch (e) {
    error = failureText(e);
  }
  if (!wanted()) return;
  // An unchanged manifest stays the same object, so a reload does not redraw the map.
  const known = galleryStore.manifests[family];
  if (known && JSON.stringify(known) === JSON.stringify(manifest)) manifest = known;
  galleryStore.manifests = { ...galleryStore.manifests, [family]: manifest };
  galleryStore.manifestErrors = { ...galleryStore.manifestErrors, [family]: error };
}

const modelsRequest = latestRequest();
let modelsLoad: Promise<void> | null = null;

/**
 * Loads what the app needs to list and name the installed models, as far as it
 * is still missing: the models, the families, and the manifests that name their
 * regions. Rejects when birda cannot list models.
 */
export const loadModels = (): Promise<void> => modelsLoad ?? startLoad();

/** Starts that load in place of one that still runs, which then neither changes anything nor rejects. */
function startLoad(): Promise<void> {
  const isLatest = modelsRequest();
  modelsLoad = loadMissing(isLatest).finally(() => {
    if (isLatest()) modelsLoad = null;
  });
  return modelsLoad;
}

async function loadMissing(isLatest: () => boolean): Promise<void> {
  const families = async () => {
    if (galleryStore.available.length > 0) return;
    const available = await listAvailableModels();
    if (isLatest()) galleryStore.available = available;
  };
  try {
    await Promise.all([families(), galleryStore.installedKnown ? undefined : refreshInstalled()]);
  } catch (e) {
    if (isLatest()) throw e;
  }
  if (!isLatest()) return;
  // birda releases without manifests report no variant either. A manifest that could not be read is not asked for again here.
  const wanted = new Set(galleryStore.installed.filter((model) => model.variant !== undefined).map(familyOf));
  await Promise.all(
    [...wanted].filter((id) => !(id in galleryStore.manifests)).map((id) => loadManifest(id, isLatest)),
  );
}

const loadRequest = latestRequest();

/** Loads all of it again, for a birda at another path. What the one before still answers is dropped. */
export function reloadModels(): Promise<void> {
  loadRequest();
  galleryStore.loading = false;
  galleryStore.available = [];
  galleryStore.manifests = {};
  galleryStore.manifestErrors = {};
  galleryStore.installed = [];
  galleryStore.installedKnown = false;
  return startLoad();
}

/**
 * Loads the installed models, the families and their manifests, each of which
 * shows as soon as birda has read it. Rejects when birda cannot list models; a
 * family whose manifest fails or takes long does not affect the others.
 */
export async function loadGallery(): Promise<void> {
  const isLatest = loadRequest();
  galleryStore.loading = true;
  try {
    const [available] = await Promise.all([listAvailableModels(), refreshInstalled()]);
    if (!isLatest()) return;
    galleryStore.available = available;
    if (!available.some((model) => model.id === galleryStore.family)) galleryStore.family = available.at(0)?.id ?? '';
    galleryStore.tab ??= galleryStore.installed.length > 0 ? 'installed' : 'browse';

    await Promise.all(available.map((model) => loadManifest(model.id, isLatest)));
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
