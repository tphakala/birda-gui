<script lang="ts">
  import { coverageColorMatrix, mapColors } from '$lib/gallery/mapStyle';
  import { appState } from '$lib/stores/app.svelte';
</script>

<!-- The filter every CoverageMap on the page refers to. -->
<svg class="absolute size-0" aria-hidden="true">
  <filter id="coverage-colors" color-interpolation-filters="sRGB">
    <feColorMatrix type="matrix" values={coverageColorMatrix(mapColors(appState.isDark))} />
  </filter>
</svg>
