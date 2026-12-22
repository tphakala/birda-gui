import { describe, expect, it } from 'vitest';
import { buildZones, regionBounds, regionExtent, type Position, type RegionShape, type Zone } from './zones';
// Region boundaries from birda's registry for BirdNET+ V3.0.1, and what
// `birda models regions birdnet-plus-v30 --lat --lon` (1.10.0) picked for 200
// points, most of them where equally specific regions compete.
import birda from './zones.fixture.json';

const box = (west: number, south: number, east: number, north: number) => ({
  lon_min: west,
  lat_min: south,
  lon_max: east,
  lat_max: north,
});
const shape = (region: string, bboxes: RegionShape['bboxes'], more: Partial<RegionShape> = {}): RegionShape => ({
  region,
  tier: 50,
  bboxes,
  ...more,
});

const isInside = (ring: Position[], [x, y]: Position): boolean =>
  ring.every(([x1, y1], i) => {
    const [x2, y2] = ring[(i + 1) % ring.length];
    return (x2 - x1) * (y - y1) - (y2 - y1) * (x - x1) >= 0;
  });
const zonesAt = (zones: Zone[], lat: number, lon: number): string[] =>
  zones.filter((z) => z.area.some((ring) => isInside(ring, [lon, lat]))).map((z) => z.region);
/** Area in square degrees; positive for counterclockwise rings. */
const size = (area: Position[][]): number =>
  area.reduce(
    (total, ring) =>
      total +
      ring.reduce((sum, [x1, y1], i) => {
        const [x2, y2] = ring[(i + 1) % ring.length];
        return sum + (x1 * y2 - x2 * y1) / 2;
      }, 0),
    0,
  );

describe('buildZones', () => {
  it('gives every point to the region birda picks, and to no other', () => {
    const zones = buildZones(birda.regions);
    const wrong = (birda.picks as [number, number, string | null][])
      .map(([lat, lon, pick]) => ({ lat, lon, pick: pick === null ? [] : [pick], drawn: zonesAt(zones, lat, lon) }))
      .filter(({ pick, drawn }) => pick.join() !== drawn.join());
    expect(wrong).toEqual([]);
  });

  it('cuts a more specific region out of a wider one', () => {
    const zones = buildZones([
      shape('wide', [box(0, 0, 10, 10)], { tier: 10 }),
      shape('narrow', [box(4, 4, 6, 6)], { tier: 90 }),
    ]);
    expect(zones.map((z) => [z.region, size(z.area)])).toEqual([
      ['wide', 96],
      ['narrow', 4],
    ]);
  });

  it('splits an area equally specific regions share by the nearest centroid, without gaps or overlaps', () => {
    const zones = buildZones([
      shape('west', [box(0, 0, 20, 10)], { centroid: { lat: 5, lon: 8 } }),
      shape('east', [box(10, 0, 30, 10)], { centroid: { lat: 5, lon: 22 } }),
    ]);
    expect(zonesAt(zones, 5, 14.9)).toEqual(['west']);
    expect(zonesAt(zones, 5, 15.1)).toEqual(['east']);
    expect(size(zones[0].area) + size(zones[1].area)).toBeCloseTo(300, 4);
  });

  it('prefers a region with a centroid, and orders equal ones by slug', () => {
    const shared = [box(0, 0, 2, 2)];
    const centroid = { lat: 1, lon: 1 };
    expect(buildZones([shape('a', shared), shape('b', shared, { centroid })]).map((z) => z.region)).toEqual(['b']);
    expect(buildZones([shape('b', shared), shape('a', shared)]).map((z) => z.region)).toEqual(['a']);
    expect(
      buildZones([shape('b', shared, { centroid }), shape('a', shared, { centroid })]).map((z) => z.region),
    ).toEqual(['a']);
  });

  it('outlines a zone with closed lines only, none of them between its own cells', () => {
    const [wide] = buildZones([
      shape('wide', [box(0, 0, 10, 10)], { tier: 10 }),
      shape('narrow', [box(4, 4, 6, 6)], { tier: 90 }),
    ]);
    const length = wide.outline.reduce((sum, [a, b]) => sum + Math.hypot(b[0] - a[0], b[1] - a[1]), 0);
    // The outer edge and the hole.
    expect(length).toBeCloseTo(40 + 8, 6);
    for (const zone of buildZones(birda.regions)) {
      const ends = new Map<string, number>();
      for (const point of zone.outline.flat()) ends.set(point.join(), (ends.get(point.join()) ?? 0) + 1);
      expect([...ends].filter(([, count]) => count % 2 === 1)).toEqual([]);
    }
  });

  it('puts the name inside the zone, at the centroid when that is in it', () => {
    const zones = buildZones(birda.regions);
    for (const { region, label } of zones) expect(zonesAt(zones, label[1], label[0])).toContain(region);
    expect(zones.find((z) => z.region === 'nordic')?.label).toEqual([17.685, 62.88]);
  });
});

describe('regionExtent', () => {
  it('counts overlapping boxes once', () => {
    const { area, outline } = regionExtent([box(0, 0, 10, 10), box(5, 0, 15, 10)]);
    expect(size(area)).toBe(150);
    expect(outline.reduce((sum, [a, b]) => sum + Math.hypot(b[0] - a[0], b[1] - a[1]), 0)).toBe(50);
  });
});

describe('regionBounds', () => {
  it('surrounds the boxes', () => {
    expect(regionBounds([box(-10, 35, 4, 45), box(6, 36, 29, 47)])).toEqual([-10, 35, 29, 47]);
  });

  it('goes across the antimeridian when that keeps the boxes together', () => {
    const hawaii = box(-161, 18, -154, 23);
    const newZealand = box(166, -48, 179, -34);
    const australia = box(138, -44, 154, -24);
    expect(regionBounds([hawaii, newZealand, australia])).toEqual([138, -48, 206, 23]);
    expect(regionBounds([box(-180, -20, -178, -15), box(177, -20, 180, -15)])).toEqual([177, -20, 182, -15]);
  });
});
