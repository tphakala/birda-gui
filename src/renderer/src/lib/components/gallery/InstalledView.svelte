<script lang="ts">
  import CoverageMap from './CoverageMap.svelte';
  import FamilyLogo from './FamilyLogo.svelte';
  import ModelActions from './ModelActions.svelte';
  import { Cpu } from '@lucide/svelte';
  import * as m from '$paraglide/messages';
  import { familyOf, replacedFamily, variantFor } from '$lib/gallery/logic';
  import { browseModels, familyName, galleryStore, modelTitle, variantFacts } from '$lib/stores/gallery.svelte';
  import type { GalleryActions } from '$lib/gallery/actions';
  import type { InstalledModel, ManifestVariant } from '$shared/types';

  const { actions }: { actions: GalleryActions } = $props();

  // The default first, then by name.
  const models = $derived(
    [...galleryStore.installed].sort(
      (a, b) => Number(b.is_default) - Number(a.is_default) || modelTitle(a).localeCompare(modelTitle(b)),
    ),
  );

  function facts(model: InstalledModel, variant: ManifestVariant | undefined): string {
    const version =
      model.installed_version === undefined ? [] : [m.gallery_version({ version: model.installed_version })];
    const parts = [...variantFacts(variant), ...version];
    // Nothing is known about a model that was added from a file, so show which file.
    return parts.length > 0 ? parts.join(' · ') : (model.path ?? '');
  }
</script>

{#if models.length === 0}
  <div class="text-base-content/65 py-16 text-center">
    <Cpu size={40} class="mx-auto mb-3 opacity-40" />
    <p class="text-base-content font-medium">{m.gallery_installed_empty_title()}</p>
    <p class="mt-1 text-sm">{m.gallery_installed_empty_body()}</p>
    <button
      class="btn btn-primary btn-sm mt-4"
      onclick={() => {
        browseModels();
      }}
    >
      {m.gallery_installed_empty_cta()}
    </button>
  </div>
{:else}
  <div class="grid gap-3 outline-none" tabindex="-1">
    <p class="text-base-content/65 text-sm">{m.gallery_installed_intro()}</p>
    <ul class="border-base-300 rounded-box divide-base-300 divide-y border">
      {#each models as model (model.id)}
        {const manifest = $derived(galleryStore.manifests[familyOf(model)])}
        {const variant = $derived(variantFor(model, manifest))}
        {const replaced = $derived(replacedFamily(model))}
        <li class="flex items-center gap-4 px-4 py-3">
          <span class="thumb">
            {#if manifest && variant?.region}
              <CoverageMap
                family={manifest.id}
                region={variant.region}
                regionName={variant.region_name ?? variant.region}
              />
            {:else}
              <FamilyLogo id={familyOf(model)} class="size-11" />
            {/if}
          </span>
          <div class="min-w-0 flex-1">
            <h3 class="truncate text-sm font-semibold" title={modelTitle(model)}>{modelTitle(model)}</h3>
            <p class="text-base-content/65 truncate text-xs tabular-nums" title={facts(model, variant)}>
              {facts(model, variant)}
            </p>
            {#if replaced}
              <p class="mt-0.5 text-xs">
                {m.gallery_replaced_note()}
                <button
                  class="link link-primary"
                  onclick={() => {
                    browseModels(replaced.by);
                  }}
                >
                  {m.gallery_replaced_browse({ model: familyName(replaced.by) })}
                </button>
              </p>
            {/if}
          </div>
          <ModelActions {manifest} {variant} {model} {actions} />
        </li>
      {/each}
    </ul>
  </div>
{/if}

<style>
  .thumb {
    display: grid;
    flex: none;
    place-items: center;
    width: 4rem;
  }
</style>
