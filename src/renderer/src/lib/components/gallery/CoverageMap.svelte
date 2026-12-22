<script lang="ts">
  import { Map as MapIcon } from '@lucide/svelte';
  import * as m from '$paraglide/messages';

  const { family, region, regionName }: { family: string; region: string; regionName: string } = $props();

  const src = $derived(`birda-map://${family}/${encodeURIComponent(region)}`);
  // Starts over with each address, so one that failed is tried again when it comes back.
  let image = $derived<{ src: string; state?: 'loaded' | 'failed' }>({ src });
</script>

<span class="coverage">
  {#if image.state === 'failed'}
    <MapIcon size={18} class="opacity-40" aria-label={m.gallery_coverage_unavailable()} />
  {:else}
    <img
      src={image.src}
      alt={m.gallery_coverage_alt({ region: regionName })}
      loading="lazy"
      decoding="async"
      class={{ loaded: image.state === 'loaded' }}
      onload={() => (image = { src, state: 'loaded' })}
      onerror={() => (image = { src, state: 'failed' })}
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
