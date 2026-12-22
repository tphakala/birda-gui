<script lang="ts">
  import CoverageMap from './CoverageMap.svelte';
  import ModelActions from './ModelActions.svelte';
  import { CircleCheckBig, Download, Globe } from '@lucide/svelte';
  import * as m from '$paraglide/messages';
  import { getLocale } from '$paraglide/runtime';
  import { countriesOf, hasUpdate, type CountryHit, type CountryNamer } from '$lib/gallery/logic';
  import { variantFacts } from '$lib/stores/gallery.svelte';
  import { installOf } from '$lib/stores/modelInstall.svelte';
  import type { GalleryActions } from '$lib/gallery/actions';
  import type { InstalledModel, ManifestVariant, ModelManifest, RegionCountries } from '$shared/types';

  /** One regional or global model in the explorer's list. Opening it shows its countries and actions. */
  const {
    manifest,
    variant,
    model,
    open,
    best = false,
    hit,
    countryNames,
    actions,
    ontoggle,
    onpoint,
  }: {
    manifest: ModelManifest;
    variant: ManifestVariant;
    model: InstalledModel | undefined;
    open: boolean;
    /** birda's pick for the chosen place. */
    best?: boolean | undefined;
    /** The country a search matched. */
    hit?: CountryHit | undefined;
    countryNames: CountryNamer;
    actions: GalleryActions;
    ontoggle: () => void;
    /** The pointer entered (true) or left the row. */
    onpoint: (over: boolean) => void;
  } = $props();

  const detailId = $props.id();
  const name = $derived(variant.region_name ?? variant.region ?? m.gallery_global_title());
  const install = $derived(installOf(manifest.id, variant.region));

  /** Countries listed before the rest are folded away; one region covers more than seventy. */
  const FEW = 8;
  let allCountries = $state(false);
  // birda lists them by country code.
  const byName = (coverage: keyof RegionCountries): string[] =>
    countriesOf(variant, coverage, countryNames)
      .map((country) => country.name)
      .sort((a, b) => a.localeCompare(b, getLocale()));
  const core = $derived(byName('core'));
  const partial = $derived(byName('partial'));
</script>

{#snippet countries(names: string[])}
  {#if allCountries || names.length <= FEW + 1}
    {names.join(', ')}
  {:else}
    {names.slice(0, FEW).join(', ')}
    <button class="link whitespace-nowrap" onclick={() => (allCountries = true)}>
      {m.gallery_region_moreCountries({ count: names.length - FEW })}
    </button>
  {/if}
{/snippet}

<li
  class={['row', { open }]}
  tabindex="-1"
  onpointerenter={() => {
    onpoint(true);
  }}
  onpointerleave={() => {
    onpoint(false);
  }}
>
  <div class="head">
    <button class="main" aria-expanded={open} aria-controls={detailId} onclick={ontoggle}>
      <span class="thumb">
        {#if variant.region}
          <CoverageMap family={manifest.id} region={variant.region} regionName={name} />
        {:else}
          <Globe size={20} class="text-primary" />
        {/if}
      </span>
      <span class="min-w-0">
        <span class="flex flex-wrap items-center gap-x-2">
          <span class="max-w-full truncate text-sm font-semibold">{name}</span>
          {#if best}<span class="badge badge-primary badge-sm">{m.gallery_bestMatch()}</span>{/if}
        </span>
        <span class="text-base-content/65 block truncate text-xs tabular-nums">
          {#if hit}
            {hit.coverage === 'core' ? hit.country : m.gallery_search_partOf({ country: hit.country })} ·
          {/if}
          {variantFacts(variant).join(' · ')}
        </span>
      </span>
    </button>

    {#if install}
      <span class="text-primary pe-2 text-xs font-semibold tabular-nums">
        {#if install.progress?.percent !== undefined}
          {install.progress.percent}%
        {:else}
          <span class="loading loading-spinner loading-xs" role="status" aria-label={m.gallery_installing()}></span>
        {/if}
      </span>
    {:else if model && !open && hasUpdate(model, manifest)}
      <span class="badge badge-warning badge-sm">{m.gallery_update()}</span>
    {:else if model && !(open && model.is_default)}
      <span class="text-primary flex items-center gap-1 pe-1 text-xs font-medium">
        <CircleCheckBig size={14} />{model.is_default ? m.gallery_default() : m.gallery_installedBadge()}
      </span>
    {/if}
    {#if !model && !open}
      <!-- Hidden rather than removed during an install, like the buttons in ModelActions. -->
      <button
        class={install ? 'hidden' : 'btn btn-ghost btn-sm btn-square'}
        disabled={actions.busy}
        aria-label={m.gallery_install_named({ model: name })}
        title={m.gallery_install_named({ model: name })}
        onclick={() => {
          actions.install(manifest, variant);
        }}
      >
        <Download size={16} />
      </button>
    {/if}
  </div>

  {#if open}
    <div class="detail" id={detailId} tabindex="-1">
      <ModelActions {manifest} {variant} {model} {actions} />
      {#if core.length > 0 || partial.length > 0}
        <dl class="countries">
          {#if core.length > 0}
            <dt><i class="swatch"></i>{m.gallery_region_covers()}</dt>
            <dd>{@render countries(core)}</dd>
          {/if}
          {#if partial.length > 0}
            <dt><i class="swatch partly"></i>{m.gallery_region_partly()}</dt>
            <dd>{@render countries(partial)}</dd>
          {/if}
        </dl>
      {:else}
        <p class="text-base-content/70 text-xs">{m.gallery_global_description()}</p>
      {/if}
    </div>
  {/if}
</li>

<style>
  .row {
    border-top: 1px solid var(--color-base-300);
  }

  /* They only hold the focus for a control in them that is gone. */
  .row,
  .detail {
    outline: none;
  }

  .row:hover {
    background: var(--color-base-200);
  }

  .row.open {
    background: color-mix(in oklab, var(--color-primary) 7%, var(--color-base-100));
  }

  .head {
    display: flex;
    align-items: center;
    padding-inline-end: 0.5rem;
  }

  .main {
    display: grid;
    flex: 1;
    grid-template-columns: 3.5rem minmax(0, 1fr);
    gap: 0.75rem;
    align-items: center;
    min-width: 0;
    padding: 0.5rem 0.5rem 0.5rem 0.75rem;
    text-align: start;
    cursor: pointer;
  }

  .main:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: -2px;
  }

  .thumb {
    display: grid;
    place-items: center;
  }

  .detail {
    display: grid;
    gap: 0.75rem;
    padding: 0.25rem 0.75rem 0.875rem;
    padding-inline-start: 5rem;
  }

  /* The explorer's list in a small window: the actions need the full width to stay on one line. */
  @container (width < 22rem) {
    .detail {
      padding-inline-start: 0.75rem;
    }
  }

  .countries {
    display: grid;
    gap: 0.125rem;
    font-size: 0.75rem;
    line-height: 1.45;
  }

  .countries dt {
    display: flex;
    align-items: center;
    gap: 0.375rem;
    color: color-mix(in oklab, var(--color-base-content) 65%, transparent);
  }

  .countries dd {
    margin-block-end: 0.375rem;
  }

  .swatch {
    width: 0.625rem;
    height: 0.625rem;
    border-radius: 2px;
    background: var(--map-covered);
  }

  .swatch.partly {
    background: var(--map-partly);
  }
</style>
