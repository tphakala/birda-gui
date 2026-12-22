<script lang="ts">
  import {
    CircleLayer,
    FeatureState,
    FillLayer,
    GeoJSONSource,
    LineLayer,
    Marker,
    SymbolLayer,
  } from 'svelte-maplibre-gl';
  import type {
    ExpressionSpecification,
    Map,
    MapLayerMouseEvent,
    MapLibreEvent,
    MapMouseEvent,
    SymbolLayerSpecification,
  } from 'maplibre-gl';
  import { Maximize, Minus, Plus } from '@lucide/svelte';
  import { untrack } from 'svelte';
  import AppMap from '../AppMap.svelte';
  import * as m from '$paraglide/messages';
  import { getLocale } from '$paraglide/runtime';
  import { baseMapStyle, FIRST_BASE_LAYER, mapColors } from '$lib/gallery/mapStyle';
  import {
    buildZones,
    regionBounds,
    regionExtent,
    type Bounds,
    type Position,
    type RegionShape,
  } from '$lib/gallery/zones';
  import { isDark } from '$lib/stores/app.svelte';
  import { variantFacts } from '$lib/stores/gallery.svelte';
  import type { GeoPoint, ManifestVariant } from '$shared/types';

  const {
    regions,
    installed,
    selected,
    highlighted,
    place,
    focus,
    onpick,
    onmove,
  }: {
    /** One variant per region, with boxes. */
    regions: (ManifestVariant & RegionShape)[];
    /** Slugs of installed regions. */
    installed: Set<string>;
    selected: string | undefined;
    /** Region to light up because the pointer is on it outside the map. */
    highlighted: string | undefined;
    place: GeoPoint | null;
    /** What to move the map to; each new array moves it. */
    focus: Bounds | null;
    /** Called with the clicked point. */
    onpick: (point: GeoPoint) => void;
    /** The user moved the map, by hand or with its buttons. */
    onmove: () => void;
  } = $props();

  /** The whole world as far as any region reaches. */
  const WORLD: Bounds = [-168, -56, 179, 78];
  // Names of the easternmost islands need room on the right.
  const WORLD_FIT = { padding: { top: 8, bottom: 8, left: 8, right: 52 } };
  /** A zone narrower than this many degrees is an island group that needs a marker while zoomed out. */
  const SMALL_ZONE_DEGREES = 8;
  /** Zoom at which a zone of one degree is wide enough on screen to do without its marker. */
  const ONE_DEGREE_ZOOM = 5.5;

  let map = $state.raw<Map>();
  let pointed = $state.raw<{ region: string; x: number; y: number }>();

  const colors = $derived(mapColors(isDark()));
  const style = $derived(baseMapStyle(colors, getLocale()));

  const zones = $derived(buildZones(regions));
  const extent = $derived(regionExtent(regions.find((r) => r.region === selected)?.bboxes ?? []));

  const collection = <T,>(features: T[]) => ({ type: 'FeatureCollection' as const, features });
  const polygons = (rings: Position[][]) => ({
    type: 'MultiPolygon' as const,
    coordinates: rings.map((ring) => [[...ring, ring[0]]]),
  });
  const lines = (segments: [Position, Position][]) => ({ type: 'MultiLineString' as const, coordinates: segments });

  const areas = $derived(
    collection(
      zones.map(({ region, area }) => ({
        type: 'Feature' as const,
        properties: { region },
        geometry: polygons(area),
      })),
    ),
  );
  const borders = $derived(lines(zones.flatMap((z) => z.outline)));
  const names = $derived(
    collection(
      zones.map(({ region, region_name: name, bboxes, label }) => {
        const [west, south, east, north] = regionBounds(bboxes);
        const span = Math.max(east - west, north - south);
        return {
          type: 'Feature' as const,
          properties: {
            region,
            name: name ?? region,
            // Zoom from which the zone itself is easy to see; 0 for zones that always are.
            dotUntil: span < SMALL_ZONE_DEGREES ? ONE_DEGREE_ZOOM - Math.log2(span) : 0,
          },
          geometry: { type: 'Point' as const, coordinates: label },
        };
      }),
    ),
  );

  const zoneColor = $derived<ExpressionSpecification>([
    'case',
    ['boolean', ['feature-state', 'installed'], false],
    ['case', ['boolean', ['feature-state', 'hover'], false], colors.installedHover, colors.installed],
    ['case', ['boolean', ['feature-state', 'hover'], false], colors.zoneHover, colors.zone],
  ]);
  const isSmall: ExpressionSpecification = ['<', ['zoom'], ['get', 'dotUntil']];
  const nameLayout = {
    'text-field': ['get', 'name'],
    'text-font': ['Noto Sans Bold'],
    'text-size': ['interpolate', ['linear'], ['zoom'], 1, 10.5, 4, 14],
    'text-max-width': 6,
    'text-padding': 4,
  } satisfies SymbolLayerSpecification['layout'];
  const namePaint = $derived({
    'text-color': colors.regionName,
    'text-halo-color': colors.halo,
    'text-halo-width': 1.4,
  });

  const hovered = $derived(pointed?.region ?? highlighted);
  const pointedRegion = $derived(pointed && regions.find((r) => r.region === pointed?.region));

  function handlePointer(e: MapLayerMouseEvent) {
    const region: unknown = e.features?.[0]?.properties.region;
    pointed = typeof region === 'string' ? { region, x: e.point.x, y: e.point.y } : undefined;
  }

  function handleLeave() {
    pointed = undefined;
  }

  /** Puts the tip beside the pointer, on the side of it that has more room. */
  const tipSide = (at: number, size: number | undefined): string =>
    at > (size ?? 0) / 2 ? 'calc(-100% - 14px)' : '14px';

  const FIT = { padding: 40, maxZoom: 4.5 };

  // The first bounds are shown as the map appears; later ones are moved to. With reduced motion the
  // map moves within the call, and its component then reads its own center and zoom. Tracked here,
  // those would bring the map back to these bounds after every move.
  $effect(() => {
    const target = map;
    const bounds = focus;
    if (target && bounds) untrack(() => target.fitBounds(bounds, FIT));
  });
</script>

<!-- MapLibre throws when a feature state is set before the style has loaded. -->
{#snippet states(source: string)}
  {#if map}
    {#each installed as region (region)}
      <FeatureState {source} id={region} state={{ installed: true }} />
    {/each}
    {#if hovered}<FeatureState {source} id={hovered} state={{ hover: true }} />{/if}
  {/if}
{/snippet}

{#snippet control(label: string, Icon: typeof Plus, move: () => void)}
  <button
    class="btn btn-sm btn-square join-item"
    aria-label={label}
    title={label}
    onclick={() => {
      onmove();
      move();
    }}
  >
    <Icon size={16} />
  </button>
{/snippet}

<div class="relative h-full w-full overflow-hidden">
  <AppMap
    {style}
    class="h-full w-full"
    message={m.gallery_map_unavailable()}
    bounds={WORLD}
    fitBoundsOptions={WORLD_FIT}
    maxZoom={9}
    maxPitch={0}
    dragRotate={false}
    touchPitch={false}
    pitchWithRotate={false}
    attributionControl={{ compact: true }}
    cursor="crosshair"
    onload={(e: MapLibreEvent) => {
      if (focus) e.target.fitBounds(focus, { ...FIT, animate: false });
      map = e.target;
    }}
    onmovestart={(e: MapLibreEvent) => {
      // Only a move the user makes on the map has the event that began it.
      if (e.originalEvent) onmove();
    }}
    onclick={(e: MapMouseEvent) => {
      // The second click of a double click: the first one picked the point, or closed a dialog over the map.
      if (e.originalEvent.detail > 1) return;
      const at = e.lngLat.wrap();
      onpick({ lat: at.lat, lon: at.lng });
    }}
  >
    <GeoJSONSource id="zones" data={areas} promoteId="region" tolerance={0}>
      <FillLayer
        id="zones"
        beforeId={FIRST_BASE_LAYER}
        paint={{ 'fill-color': zoneColor, 'fill-antialias': false }}
        onmousemove={handlePointer}
        onmouseleave={handleLeave}
      />
      {@render states('zones')}
    </GeoJSONSource>
    <GeoJSONSource id="selected-area" data={polygons(extent.area)} tolerance={0}>
      <FillLayer
        id="selected-area"
        beforeId={FIRST_BASE_LAYER}
        paint={{ 'fill-color': colors.accent, 'fill-opacity': 0.25, 'fill-antialias': false }}
      />
    </GeoJSONSource>
    <GeoJSONSource id="zone-borders" data={borders} tolerance={0}>
      <LineLayer
        id="zone-borders"
        beforeId={FIRST_BASE_LAYER}
        layout={{ 'line-cap': 'round' }}
        paint={{ 'line-color': colors.zoneBorder, 'line-width': 1.5 }}
      />
    </GeoJSONSource>
    <GeoJSONSource id="selected-outline" data={lines(extent.outline)} tolerance={0}>
      <LineLayer
        id="selected-outline"
        layout={{ 'line-cap': 'round' }}
        paint={{ 'line-color': colors.accent, 'line-width': 2 }}
      />
    </GeoJSONSource>
    <GeoJSONSource id="region-names" data={names} promoteId="region">
      <CircleLayer
        id="small-regions"
        filter={isSmall}
        paint={{
          'circle-radius': 5,
          'circle-color': zoneColor,
          'circle-stroke-color': colors.accent,
          'circle-stroke-width': 1.5,
        }}
        onmousemove={handlePointer}
        onmouseleave={handleLeave}
      />
      <SymbolLayer
        id="small-region-names"
        filter={isSmall}
        layout={{
          ...nameLayout,
          // Beside the marker rather than on it.
          'text-variable-anchor': ['left', 'right', 'top', 'bottom'],
          'text-radial-offset': 0.8,
          'text-justify': 'auto',
        }}
        paint={namePaint}
      />
      <SymbolLayer id="region-names" filter={['!', isSmall]} layout={nameLayout} paint={namePaint} />
      {@render states('region-names')}
    </GeoJSONSource>
    {#if place}
      <!-- A marker keeps the color it was made with. -->
      {#key colors}
        <Marker lnglat={[place.lon, place.lat]} color={colors.accent} />
      {/key}
    {/if}
  </AppMap>

  {#if map}
    <div class="join join-vertical absolute top-3 right-3 shadow-sm">
      {@render control(m.gallery_map_zoomIn(), Plus, () => map?.zoomIn())}
      {@render control(m.gallery_map_zoomOut(), Minus, () => map?.zoomOut())}
      {@render control(m.gallery_map_world(), Maximize, () => map?.fitBounds(WORLD, WORLD_FIT))}
    </div>
  {/if}

  {#if pointed && pointedRegion}
    <div
      class="region-tip"
      style:left="{pointed.x}px"
      style:top="{pointed.y}px"
      style:translate="{tipSide(pointed.x, map?.getContainer().clientWidth)}
      {tipSide(pointed.y, map?.getContainer().clientHeight)}"
      aria-hidden="true"
    >
      <strong>{pointedRegion.region_name ?? pointedRegion.region}</strong>
      <span>{variantFacts(pointedRegion).join(' · ')}</span>
    </div>
  {/if}
</div>

<style>
  .region-tip {
    position: absolute;
    display: grid;
    padding: 0.375rem 0.625rem;
    border-radius: var(--radius-field);
    background: var(--color-neutral);
    color: var(--color-neutral-content);
    font-size: 0.75rem;
    line-height: 1.35;
    white-space: nowrap;
    pointer-events: none;
  }
</style>
