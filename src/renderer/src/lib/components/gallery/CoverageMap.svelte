<script lang="ts">
  import { Map as MapIcon } from '@lucide/svelte';
  import * as m from '$paraglide/messages';

  const { family, region, regionName }: { family: string; region: string; regionName: string } = $props();

  const src = $derived(`birda-map://${family}/${encodeURIComponent(region)}`);
  let loadedSrc = $state('');
  let failedSrc = $state('');
</script>

<span class="coverage">
  {#if failedSrc === src}
    <MapIcon size={18} class="opacity-40" aria-label={m.gallery_coverage_unavailable()} />
  {:else}
    <img
      {src}
      alt={m.gallery_coverage_alt({ region: regionName })}
      loading="lazy"
      decoding="async"
      class:loaded={loadedSrc === src}
      onload={() => (loadedSrc = src)}
      onerror={() => (failedSrc = src)}
    />
  {/if}
</span>

<style>
  .coverage {
    display: grid;
    place-items: center;
    width: 100%;
    aspect-ratio: 4 / 3;
    overflow: hidden;
    border-radius: var(--radius-field);
    background: var(--color-base-300);
  }

  img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    opacity: 0;
    /* Defined once by ModelGallery. */
    filter: url('#coverage-colors');
  }

  img.loaded {
    opacity: 1;
  }

  @media (prefers-reduced-motion: no-preference) {
    img {
      transition: opacity 0.2s;
    }
  }
</style>
