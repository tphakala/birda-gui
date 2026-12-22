<script lang="ts">
  import ModelActions from './ModelActions.svelte';
  import { Cpu, ExternalLink } from '@lucide/svelte';
  import * as m from '$paraglide/messages';
  import { familyLogo } from '$lib/gallery/logos';
  import { familyOf, globalVariant } from '$lib/gallery/logic';
  import { galleryStore } from '$lib/stores/gallery.svelte';
  import type { GalleryActions } from '$lib/gallery/actions';
  import type { AvailableModel, ModelManifest } from '$shared/types';

  /** A family that is one model, without regions to choose from. */
  const { family, manifest, actions }: { family: AvailableModel; manifest: ModelManifest; actions: GalleryActions } =
    $props();

  const logo = $derived(familyLogo(family.id));
  const model = $derived(galleryStore.installed.find((mo) => familyOf(mo) === family.id));
</script>

<article class="border-base-300 rounded-box grid gap-4 border p-5">
  <header class="flex items-start gap-4">
    {#if logo}
      <img src={logo} alt="" class="size-14 rounded-lg" />
    {:else}
      <span class="bg-base-300 grid size-14 place-items-center rounded-lg"><Cpu size={26} /></span>
    {/if}
    <div class="min-w-0 flex-1">
      <h3 class="text-lg font-semibold">{family.name}</h3>
      <p class="text-base-content/65 text-sm">{family.vendor}</p>
    </div>
    <ModelActions {manifest} variant={globalVariant(manifest)} {model} {actions} />
  </header>
  <p class="max-w-prose text-sm">{family.description}</p>
  <p class="text-base-content/65 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
    <span>{m.gallery_version({ version: manifest.version })}</span>
    <a href={manifest.license.url} target="_blank" rel="noopener noreferrer" class="link flex items-center gap-1">
      {manifest.license.type}<ExternalLink size={12} />
    </a>
    {#if !manifest.license.commercial_use}<span>{m.gallery_terms_nonCommercial()}</span>{/if}
  </p>
</article>
