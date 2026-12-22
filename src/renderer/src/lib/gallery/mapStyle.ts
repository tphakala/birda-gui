import type { ExpressionSpecification, StyleSpecification } from 'maplibre-gl';

/** Colors of the region map. MapLibre cannot read the theme's CSS variables, so each theme has its own set. */
export interface MapColors {
  /** Land no region covers. */
  land: string;
  water: string;
  zone: string;
  zoneHover: string;
  installed: string;
  installedHover: string;
  /** Countries a region covers in full, on its coverage image. */
  covered: string;
  /** Lines between zones. */
  zoneBorder: string;
  countryBorder: string;
  /** Names from the base map. */
  place: string;
  regionName: string;
  halo: string;
  /** The selected region and the place marker. */
  accent: string;
}

const LIGHT: MapColors = {
  land: '#f1f3f5',
  water: '#dce6ef',
  zone: '#b9d0ea',
  zoneHover: '#98bae0',
  installed: '#5d94d1',
  installedHover: '#4880c0',
  covered: '#3f7fc6',
  zoneBorder: '#ffffff',
  countryBorder: '#4b6584',
  place: '#26364d',
  regionName: '#0f2f5c',
  halo: '#ffffff',
  accent: '#023e8a',
};

const DARK: MapColors = {
  land: '#232c3d',
  water: '#0e1526',
  zone: '#2d4a73',
  zoneHover: '#3b5f92',
  installed: '#4a86d8',
  installedHover: '#6099e6',
  covered: '#5b96e6',
  zoneBorder: '#0e1526',
  countryBorder: '#9db4d3',
  place: '#dbe5f2',
  regionName: '#eaf2fd',
  halo: '#0e1526',
  accent: '#8fbcff',
};

export const mapColors = (dark: boolean): MapColors => (dark ? DARK : LIGHT);

/** The flat colors of the publisher's coverage images: sea, land, covered in full, covered in part. */
const PUBLISHED = ['#e9f0f4', '#dfe3e8', '#2f9e6b', '#bfe3d0'];

const channels = (hex: string): number[] => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255);

/**
 * An feColorMatrix that redraws the publisher's coverage images in the map's
 * colors. Four colors fix a linear map of RGB exactly, and blended edges stay
 * blends of the same two colors.
 */
export function coverageColorMatrix(colors: MapColors): string {
  // Solves [r g b 1] * M = target for the four colors by Gauss-Jordan elimination.
  const targets = [colors.water, colors.land, colors.covered, colors.zone].map(channels);
  const rows = PUBLISHED.map((color, i) => [...channels(color), 1, ...targets[i]]);
  for (let pivot = 0; pivot < 4; pivot++) {
    const best = rows.slice(pivot).reduce((a, b) => (Math.abs(b[pivot]) > Math.abs(a[pivot]) ? b : a));
    rows.splice(rows.indexOf(best), 1);
    rows.splice(pivot, 0, best);
    for (const row of rows) {
      if (row === best) continue;
      const factor = row[pivot] / best[pivot];
      best.forEach((value, i) => (row[i] -= factor * value));
    }
  }
  const output = [4, 5, 6].map((channel) => {
    const [r, g, b, offset] = rows.map((row, i) => row[channel] / row[i]);
    return [r, g, b, 0, offset];
  });
  return [...output, [0, 0, 0, 1, 0]].map((row) => row.map((v) => v.toFixed(5)).join(' ')).join(' ');
}

/** Region layers go below this one, so the sea hides the parts of a zone that lie on it. */
export const FIRST_BASE_LAYER = 'country-borders';

const placeName = (locale: string): ExpressionSpecification => [
  'coalesce',
  ['get', `name:${locale}`],
  ['get', 'name:latin'],
  ['get', 'name'],
];

/** A quiet base map: land and sea in flat colors, country borders, and country and city names once zoomed in. */
export function baseMapStyle(colors: MapColors, locale: string): StyleSpecification {
  return {
    version: 8,
    glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
    sources: { base: { type: 'vector', url: 'https://tiles.openfreemap.org/planet' } },
    layers: [
      { id: 'land', type: 'background', paint: { 'background-color': colors.land } },
      {
        id: FIRST_BASE_LAYER,
        type: 'line',
        source: 'base',
        'source-layer': 'boundary',
        filter: ['all', ['==', ['get', 'admin_level'], 2], ['!=', ['get', 'maritime'], 1]],
        paint: {
          'line-color': colors.countryBorder,
          'line-opacity': ['interpolate', ['linear'], ['zoom'], 1, 0.18, 4, 0.45],
          'line-width': ['interpolate', ['linear'], ['zoom'], 1, 0.5, 5, 1],
        },
      },
      {
        id: 'water',
        type: 'fill',
        source: 'base',
        'source-layer': 'water',
        filter: ['!=', ['get', 'brunnel'], 'tunnel'],
        paint: { 'fill-color': colors.water },
      },
      {
        id: 'cities',
        type: 'symbol',
        source: 'base',
        'source-layer': 'place',
        minzoom: 5,
        filter: ['==', ['get', 'class'], 'city'],
        layout: {
          'text-field': placeName(locale),
          'text-font': ['Noto Sans Regular'],
          'text-size': 11,
          'text-max-width': 8,
        },
        paint: { 'text-color': colors.place, 'text-halo-color': colors.halo, 'text-halo-width': 1 },
      },
      {
        id: 'countries',
        type: 'symbol',
        source: 'base',
        'source-layer': 'place',
        minzoom: 3,
        filter: ['==', ['get', 'class'], 'country'],
        layout: {
          'text-field': placeName(locale),
          'text-font': ['Noto Sans Regular'],
          'text-size': ['interpolate', ['linear'], ['zoom'], 3, 10, 6, 13],
          'text-max-width': 7,
        },
        paint: { 'text-color': colors.place, 'text-halo-color': colors.halo, 'text-halo-width': 1.2 },
      },
    ],
  };
}
