<script lang="ts">
  import RegionMap from './RegionMap.svelte';
  import RegionRow from './RegionRow.svelte';
  import { ChevronRight, LocateFixed, MapPin, Search, X } from '@lucide/svelte';
  import { untrack } from 'svelte';
  import * as m from '$paraglide/messages';
  import { getLocale } from '$paraglide/runtime';
  import { formatNumber } from '$lib/utils/format';
  import { latestRequest } from '$lib/utils/latest';
  import { lookUpRegions } from '$lib/utils/ipc';
  import {
    countryNamer,
    familyOf,
    globalVariant,
    groupVariants,
    parseCoordinates,
    regionalVariants,
    searchRegions,
    type CountryHit,
    type RegionGroup,
  } from '$lib/gallery/logic';
  import { regionBounds, type Bounds, type RegionShape } from '$lib/gallery/zones';
  import { galleryStore, samePlace, type Place } from '$lib/stores/gallery.svelte';
  import type { GalleryActions } from '$lib/gallery/actions';
  import { failureText } from '$shared/birda-error';
  import type { GeoPoint, ManifestVariant, ModelManifest } from '$shared/types';

  /** Browses a family with regional models: the best ones for a place, a search, and every region by continent, beside a map. */
  const { manifest, actions }: { manifest: ModelManifest; actions: GalleryActions } = $props();

  const family = $derived(manifest.id);
  const regions = $derived(regionalVariants(manifest));
  const mapped = $derived(
    regions.filter((v): v is typeof v & RegionShape => v.bboxes !== undefined && v.bboxes.length > 0),
  );
  const worldwide = $derived(globalVariant(manifest));
  const continents = $derived(groupVariants(regions));
  const installedHere = $derived(galleryStore.installed.filter((model) => familyOf(model) === family));
  const installedRegions = $derived(new Set(installedHere.flatMap((model) => model.region ?? [])));

  const countryNames = countryNamer(getLocale());
  let query = $state('');
  const typedPoint = $derived(parseCoordinates(query));
  const results = $derived(
    query.trim() && !typedPoint
      ? searchRegions(regions, query, { country: countryNames, continent: continentName })
      : null,
  );

  // The open row, by section, since a region can be listed both for the place and under its continent.
  let open = $state.raw<{ section: string; region: string | undefined } | null>(null);
  let pointed = $state<string>();
  // What the map should move to, if anything. A new array moves it again, even to the same bounds.
  let focus = $state.raw<Bounds | null>(null);
  let list = $state<HTMLElement>();
  let searchField = $state<HTMLInputElement>();

  /** birda's last answer: the regions it lists for a place in a family, best first. */
  let answer = $state.raw<{ family: string; place: Place; regions: string[] } | null>(null);
  let lookupError = $state('');
  // That answer when it is for the place and family shown now. While birda looks up another one, its last answer
  // stays on screen, but without a best match.
  const current = $derived.by(() => {
    const { place } = galleryStore;
    return answer && place && answer.family === family && samePlace(answer.place, place) ? answer : null;
  });
  const placeVariants = $derived.by((): ManifestVariant[] => {
    if (!answer) return [];
    const covering = answer.regions.flatMap((slug) => regions.find((v) => v.region === slug) ?? []);
    return covering.length > 0 ? covering : worldwide ? [worldwide] : [];
  });
  // The open row's region, while that row is listed: a new place, family or search can take it off the list.
  const selected = $derived.by(() => {
    if (typedPoint) return undefined;
    const listed =
      open?.section === 'search' ? results?.map((r) => r.variant) : open?.section === 'place' ? placeVariants : regions;
    return listed?.find((v) => v.region === open?.region)?.region;
  });

  const lookupRequest = latestRequest();
  // The user has opened a row or a continent, or searches. What is on screen then stays when birda answers.
  let browsing = false;
  // The user has moved the map, or picked the place on it. The map then stays where it is when birda answers.
  let mapSet = false;

  $effect(() => {
    const { place } = galleryStore;
    const _family = family; // re-run when the family changes
    untrack(() => {
      void findModels(place);
    });
  });

  async function findModels(place: Place | null): Promise<void> {
    const isLatest = lookupRequest();
    const askedFamily = family;
    // After a refresh birda only answers the same question again.
    const isNew = !current;
    lookupError = '';
    if (!place) {
      answer = null;
      return;
    }
    // birda needs region boxes to answer; without them the global model is all there is to suggest.
    let found: string[] = [];
    if (mapped.length > 0) {
      try {
        found = await lookUpRegions(askedFamily, place.lat, place.lon);
      } catch (e) {
        if (isLatest()) {
          answer = null;
          lookupError = failureText(e);
        }
        return;
      }
    }
    if (!isLatest()) return;
    answer = { family: askedFamily, place, regions: found };
    if (isNew && !browsing) showBest(place, found.at(0));
  }

  /** Opens the best model for the place, and moves the map to it unless the user has set the map. */
  function showBest(place: Place, best: string | undefined): void {
    clearTimeout(pause);
    open = { section: 'place', region: best };
    list?.scrollTo({ top: 0 });
    if (!mapSet) showPlace(place, best);
  }

  /** Moves the map to the best model for a place, or to the place's surroundings when no region covers it. */
  function showPlace(place: Place, best: string | undefined): void {
    if (!showRegion(best)) {
      focus = [place.lon - 15, Math.max(place.lat - 10, -80), place.lon + 15, Math.min(place.lat + 10, 80)];
    }
  }

  /** Moves the map to a region. False when the region has no boundaries, or there is none. */
  function showRegion(slug: string | undefined): boolean {
    const region = mapped.find((v) => v.region === slug);
    if (region) focus = regionBounds(region.bboxes);
    return region !== undefined;
  }

  let pause: ReturnType<typeof setTimeout> | undefined;

  /** Opens the best result while typing, or the place's best match again once the search is cleared. */
  function search(text: string): void {
    query = text;
    setBrowsing(text.trim() !== '');
    mapSet = false;
    if (typedPoint) return;
    // Without a current answer nothing opens here: the one birda still owes does that when it comes.
    const best = results ? results.at(0)?.variant.region : current?.regions.at(0);
    open = results ? { section: 'search', region: best } : current && { section: 'place', region: best };
    // Moving the map at every key would make it jump around.
    pause = setTimeout(() => {
      if (results) showRegion(results.at(0)?.variant.region);
      else if (current) showPlace(current.place, current.regions.at(0));
    }, 400);
  }

  /** For everything the user chooses here: it also replaces the map move a search has left pending. */
  function setBrowsing(value: boolean): void {
    browsing = value;
    clearTimeout(pause);
  }

  function toggle(section: string, variant: ManifestVariant): void {
    setBrowsing(true);
    if (open?.section === section && open.region === variant.region) {
      open = null;
      return;
    }
    open = { section, region: variant.region };
    showRegion(variant.region);
  }

  function showContinent(group: RegionGroup): void {
    setBrowsing(true);
    const boxes = group.items.flatMap((v) => v.bboxes ?? []);
    if (boxes.length > 0) focus = regionBounds(boxes);
  }

  function setPlace(place: Place, onMap = false): void {
    query = '';
    setBrowsing(false);
    mapSet = false;
    if (onMap) keepMap();
    // A copy, so choosing the current place again asks birda again, such as after a failed lookup.
    galleryStore.place = { ...place };
    // The current place can have an answer already.
    if (current) showBest(place, current.regions.at(0));
  }

  function pickOnMap(point: GeoPoint): void {
    setPlace(point, true);
  }

  /** The user has set the map, so no move that is still to come applies, also not the one a loading map starts with. */
  function keepMap(): void {
    mapSet = true;
    focus = null;
    clearTimeout(pause);
  }

  function useTypedPoint(): void {
    if (typedPoint) setPlace(typedPoint);
  }

  const placeLabel = (place: Place): string => {
    const point = `${place.lat.toFixed(2)}, ${place.lon.toFixed(2)}`;
    return place.name ? `${place.name} (${point})` : point;
  };
  // The current place is listed too when it was picked on the map or typed.
  const placeChoices = $derived.by(() => {
    const { place, places } = galleryStore;
    return place && !places.some((saved) => samePlace(saved, place)) ? [place, ...places] : places;
  });
  const chosenPlace = $derived(
    placeChoices.findIndex((choice) => galleryStore.place && samePlace(choice, galleryStore.place)),
  );

  function continentName(slug: string | undefined, english: string | undefined): string | undefined {
    switch (slug) {
      case 'europe':
        return m.gallery_group_europe();
      case 'asia':
        return m.gallery_group_asia();
      case 'north-america':
        return m.gallery_group_northAmerica();
      case 'south-america':
        return m.gallery_group_southAmerica();
      case 'africa':
        return m.gallery_group_africa();
      case 'oceania':
        return m.gallery_group_oceania();
      default:
        return english;
    }
  }
</script>

{#snippet row(
  section: string,
  variant: ManifestVariant,
  options: { best?: boolean; hit?: CountryHit | undefined } = {},
)}
  <RegionRow
    {manifest}
    {variant}
    model={installedHere.find((model) => model.region === variant.region)}
    open={open?.section === section && open.region === variant.region}
    best={options.best}
    hit={options.hit}
    {countryNames}
    {actions}
    ontoggle={() => {
      toggle(section, variant);
    }}
    onpoint={(over) => {
      pointed = over ? variant.region : undefined;
    }}
  />
{/snippet}

<div class={['explorer', { mapless: mapped.length === 0 }]}>
  <div class="panel">
    <form
      class="search"
      onsubmit={(e) => {
        e.preventDefault();
        useTypedPoint();
      }}
    >
      <label class="input input-sm w-full">
        <Search size={15} class="opacity-50" />
        <input
          type="text"
          placeholder={m.gallery_search_placeholder()}
          aria-label={m.gallery_search_placeholder()}
          bind:value={() => query, search}
          bind:this={searchField}
        />
        {#if query}
          <button
            type="button"
            class="btn btn-ghost btn-xs btn-circle -me-2"
            aria-label={m.gallery_search_clear()}
            onclick={() => {
              search('');
              searchField?.focus();
            }}
          >
            <X size={14} />
          </button>
        {/if}
      </label>
    </form>

    <!-- A press on the scrollbar, whose target is the list itself, leaves the focus in the search field. -->
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div
      class="list"
      bind:this={list}
      tabindex="-1"
      onmousedown={(e) => {
        if (e.target === e.currentTarget) e.preventDefault();
      }}
    >
      {#if typedPoint}
        <button class="use-point" onclick={useTypedPoint}>
          <LocateFixed size={16} class="text-primary shrink-0" />
          {m.gallery_search_usePoint({ point: placeLabel(typedPoint) })}
        </button>
      {:else if results}
        {#if results.length === 0}
          <p class="note" role="status">{m.gallery_search_noResults({ query: query.trim() })}</p>
        {/if}
        <ul>
          {#each results as { variant, hit } (variant.region)}
            {@render row('search', variant, { hit })}
          {/each}
          {#if results.length === 0 && worldwide}
            {@render row('search', worldwide)}
          {/if}
        </ul>
      {:else}
        <section>
          <div class="place">
            <MapPin size={16} class="text-primary shrink-0" />
            {#if placeChoices.length > 1}
              <select
                class="select select-sm"
                aria-label={m.gallery_place_label()}
                value={chosenPlace}
                onchange={(e) => {
                  setPlace(placeChoices[e.currentTarget.selectedIndex]);
                }}
              >
                {#each placeChoices as choice, i (i)}
                  <option value={i}>{placeLabel(choice)}</option>
                {/each}
              </select>
            {:else if galleryStore.place}
              <span class="text-sm font-medium">{placeLabel(galleryStore.place)}</span>
            {:else}
              <span class="text-base-content/70 text-sm">{m.gallery_place_hint()}</span>
            {/if}
          </div>
          {#if lookupError}
            <p class="note text-error" role="alert">{m.gallery_place_failed({ error: lookupError })}</p>
          {:else if current?.regions.length === 0}
            <p class="note">{m.gallery_place_uncovered()}</p>
          {/if}
          <ul class={{ stale: answer && !current }}>
            {#each placeVariants as variant, i (variant.region ?? '')}
              {@render row('place', variant, { best: i === 0 && current !== null })}
            {/each}
          </ul>
        </section>

        {#if worldwide && placeVariants.at(0) !== worldwide}
          <h3 class="heading">{m.gallery_worldwide()}</h3>
          <ul>{@render row('worldwide', worldwide)}</ul>
        {/if}

        <h3 class="heading">{m.gallery_allRegions({ count: formatNumber(regions.length) })}</h3>
        {#each continents as group (group.slug)}
          <details
            name="continents"
            ontoggle={(e) => {
              if (e.currentTarget.open) showContinent(group);
            }}
          >
            <summary>
              <ChevronRight size={15} class="chevron" />
              <span class="flex-1">{continentName(group.slug, group.name)}</span>
              <span class="text-base-content/60 text-xs tabular-nums">{group.items.length}</span>
            </summary>
            <ul>
              {#each group.items as variant (variant.region)}
                {@render row(group.slug, variant)}
              {/each}
            </ul>
          </details>
        {/each}
      {/if}
    </div>
  </div>

  {#if mapped.length > 0}
    <RegionMap
      regions={mapped}
      installed={installedRegions}
      {selected}
      highlighted={pointed}
      place={galleryStore.place}
      {focus}
      onpick={pickOnMap}
      onmove={keepMap}
    />
  {/if}
</div>

<style>
  .explorer {
    display: grid;
    flex: 1 1 0;
    grid-template-rows: minmax(0, 1fr);
    grid-template-columns: clamp(20rem, 32%, 24rem) minmax(0, 1fr);
    /* What is left of the smallest window, 600 px high. */
    min-height: 19rem;
    overflow: hidden;
    border: 1px solid var(--color-base-300);
    border-radius: var(--radius-box);
    background: var(--color-base-100);
  }

  .explorer.mapless {
    grid-template-columns: minmax(0, 1fr);
  }

  .panel {
    display: grid;
    grid-template-rows: auto minmax(0, 1fr);
    border-inline-end: 1px solid var(--color-base-300);
  }

  .search {
    padding: 0.625rem 0.75rem;
    border-bottom: 1px solid var(--color-base-300);
  }

  .list {
    container-type: inline-size;
    overflow-y: auto;
    outline: none;
    scrollbar-width: thin;
  }

  .place {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.625rem 0.75rem;
  }

  .place select {
    flex: 1;
    min-width: 0;
  }

  /* Delayed, since birda usually answers before anyone would notice. */
  .stale {
    opacity: 0.5;
    transition: opacity 0.2s 0.3s;
  }

  .note {
    padding: 0 0.75rem 0.625rem;
    font-size: 0.8125rem;
  }

  .note:first-child {
    padding-block-start: 0.625rem;
  }

  .heading {
    padding: 1rem 0.75rem 0.375rem;
    border-top: 1px solid var(--color-base-300);
    color: color-mix(in oklab, var(--color-base-content) 65%, transparent);
    font-size: 0.75rem;
    font-weight: 600;
  }

  .use-point {
    display: flex;
    gap: 0.625rem;
    align-items: center;
    width: 100%;
    padding: 0.75rem;
    font-size: 0.875rem;
    text-align: start;
    cursor: pointer;
  }

  .use-point:hover {
    background: var(--color-base-200);
  }

  summary {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.625rem 0.75rem;
    border-top: 1px solid var(--color-base-300);
    font-size: 0.875rem;
    font-weight: 500;
    list-style: none;
    cursor: pointer;
  }

  summary:hover {
    background: var(--color-base-200);
  }

  summary:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: -2px;
  }

  details[open] > summary {
    position: sticky;
    z-index: 1;
    top: 0;
    background: var(--color-base-200);
  }

  details[open] > summary :global(.chevron) {
    rotate: 90deg;
  }

  @media (prefers-reduced-motion: no-preference) {
    summary :global(.chevron) {
      transition: rotate 0.15s;
    }
  }
</style>
