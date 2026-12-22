<script lang="ts">
  import { Cpu } from '@lucide/svelte';
  import { familyLogo } from '$lib/gallery/logos';

  /** The logo of a model family, or a plain icon for a model nobody has a logo for. */
  const { id, class: size }: { /** Registry id. */ id: string; /** Size classes. */ class: string } = $props();

  const logo = $derived(familyLogo(id));
</script>

{#if logo}
  <img src={logo} alt="" class="rounded-field shrink-0 object-cover {size}" />
{:else}
  <span class="bg-base-300 rounded-field grid shrink-0 place-items-center {size}"><Cpu class="size-1/2" /></span>
{/if}
