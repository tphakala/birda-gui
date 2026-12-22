<script lang="ts">
  import FamilyLogo from './FamilyLogo.svelte';
  import * as m from '$paraglide/messages';
  import { formatNumber } from '$lib/utils/format';
  import { globalVariant, regionalVariants } from '$lib/gallery/logic';
  import { galleryStore } from '$lib/stores/gallery.svelte';
  import type { AvailableModel } from '$shared/types';

  /** What sets a family apart in one line: its size and regions when it has any, else birda's description. */
  function summary(family: AvailableModel): string {
    const manifest = galleryStore.manifests[family.id];
    const regions = regionalVariants(manifest).length;
    if (!manifest || regions === 0) return family.description;
    const species = globalVariant(manifest)?.classes;
    return species === undefined
      ? m.gallery_family_regions({ regions })
      : m.gallery_family_speciesAndRegions({ species: formatNumber(species), regions });
  }
</script>

<fieldset class="families">
  <legend class="sr-only">{m.gallery_family_label()}</legend>
  {#each galleryStore.available as family (family.id)}
    <label class="family">
      <input type="radio" name="model-family" class="sr-only" value={family.id} bind:group={galleryStore.family} />
      <FamilyLogo id={family.id} class="size-8" />
      <span class="min-w-0">
        <span class="block truncate text-sm font-semibold" title={family.name}>{family.name}</span>
        <span class="text-base-content/65 block truncate text-xs" title={summary(family)}>{summary(family)}</span>
      </span>
    </label>
  {/each}
</fieldset>

<style>
  .families {
    display: grid;
    grid-auto-flow: column;
    grid-auto-columns: minmax(0, 1fr);
    gap: 0.625rem;
  }

  .family {
    display: flex;
    align-items: center;
    gap: 0.625rem;
    padding: 0.5rem 0.75rem;
    border: 1px solid var(--color-base-300);
    border-radius: var(--radius-box);
    background: var(--color-base-100);
    cursor: pointer;
  }

  .family:hover {
    background: var(--color-base-200);
  }

  .family:has(input:checked) {
    border-color: var(--color-primary);
    background: color-mix(in oklab, var(--color-primary) 7%, var(--color-base-100));
    box-shadow: inset 0 0 0 1px var(--color-primary);
  }

  .family:has(input:focus-visible) {
    outline: 2px solid var(--color-primary);
    outline-offset: 2px;
  }
</style>
