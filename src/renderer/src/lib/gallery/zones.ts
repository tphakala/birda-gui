import type { BoundingBox, GeoPoint } from '$shared/types';

/** Longitude, latitude: GeoJSON order. */
export type Position = [number, number];

/** West, south, east, north. */
export type Bounds = [number, number, number, number];

/** What a region's zone is computed from. Slugs are unique within one list. */
export interface RegionShape {
  region: string;
  tier?: number | undefined;
  centroid?: GeoPoint | undefined;
  bboxes: BoundingBox[];
}

/** A region with the part of the world where birda picks it over every other. */
export type Zone<T extends RegionShape = RegionShape> = T & {
  /** Convex counterclockwise rings that touch but never overlap, within the zone and between zones. */
  area: Position[][];
  /** The zone's outer edge as separate segments. */
  outline: [Position, Position][];
  /** A point inside the zone to put the region's name at. */
  label: Position;
};

type Vector = [number, number, number];

/** Largest cell that is cut along a straight line, in degrees. The true border is a great circle. */
const CUT_STEP = 1;

// Box edges and cuts are compared as numbers, so every coordinate is rounded once, to about 10 cm.
const round = (degrees: number): number => Math.round(degrees * 1e6) / 1e6;

const contains = (box: BoundingBox, lat: number, lon: number): boolean =>
  box.lat_min <= lat && lat <= box.lat_max && box.lon_min <= lon && lon <= box.lon_max;

function toVector(lon: number, lat: number): Vector {
  const phi = (lat * Math.PI) / 180;
  const lambda = (lon * Math.PI) / 180;
  return [Math.cos(phi) * Math.cos(lambda), Math.cos(phi) * Math.sin(lambda), Math.sin(phi)];
}

function rectangle(west: number, south: number, east: number, north: number): Position[] {
  return [
    [west, south],
    [east, south],
    [east, north],
    [west, north],
  ];
}

/** The part of a convex ring that is nearer to `keep` than to `other`; fewer than three points when there is none. */
function cutNearer(ring: Position[], keep: Vector, other: Vector): Position[] {
  const lead = ring.map(([lon, lat]) => {
    const v = toVector(lon, lat);
    return v[0] * (keep[0] - other[0]) + v[1] * (keep[1] - other[1]) + v[2] * (keep[2] - other[2]);
  });
  const kept: Position[] = [];
  ring.forEach((p, i) => {
    const j = (i + 1) % ring.length;
    const q = ring[j];
    if (lead[i] >= 0) kept.push(p);
    if (lead[i] * lead[j] < 0) {
      const t = lead[i] / (lead[i] - lead[j]);
      kept.push([round(p[0] + t * (q[0] - p[0])), round(p[1] + t * (q[1] - p[1]))]);
    }
  });
  return kept;
}

/** Splits a cell several equally specific regions cover, giving each the part nearest to its centroid. */
function shareCell(rivals: RegionShape[], cell: Position[], give: (region: string, ring: Position[]) => void): void {
  const located = rivals.flatMap((r) =>
    r.centroid ? [{ region: r.region, at: toVector(r.centroid.lon, r.centroid.lat) }] : [],
  );
  // birda sorts a region without a centroid after those with one, and equal distances by slug.
  if (located.length === 0) {
    give(rivals.map((r) => r.region).sort()[0], cell);
    return;
  }
  const contenders = located.filter(
    (r) => !located.some((o) => o.region < r.region && o.at.every((value, axis) => value === r.at[axis])),
  );

  const [[west, south], , [east, north]] = cell;
  const columns = Math.ceil((east - west) / CUT_STEP);
  const rows = Math.ceil((north - south) / CUT_STEP);
  for (let x = 0; x < columns; x++) {
    for (let y = 0; y < rows; y++) {
      const part = rectangle(
        round(west + ((east - west) * x) / columns),
        round(south + ((north - south) * y) / rows),
        round(west + ((east - west) * (x + 1)) / columns),
        round(south + ((north - south) * (y + 1)) / rows),
      );
      for (const r of contenders) {
        const ring = contenders.reduce((left, o) => (o === r ? left : cutNearer(left, r.at, o.at)), part);
        if (ring.length > 2) give(r.region, ring);
      }
    }
  }
}

/** The edges of `area` that no other ring of it shares. */
function outlineOf(area: Position[][]): [Position, Position][] {
  // Rings meet along lines of constant longitude or latitude, where one ring's
  // edge may span several of its neighbors'. Cutting each edge at every vertex
  // on its line makes shared edges equal and opposite, so they cancel out.
  const stops = new Map<string, Set<number>>();
  const stopsOn = (line: string): Set<number> => {
    let set = stops.get(line);
    if (!set) stops.set(line, (set = new Set()));
    return set;
  };
  for (const [lon, lat] of area.flat()) {
    stopsOn(`lon ${lon}`).add(lat);
    stopsOn(`lat ${lat}`).add(lon);
  }

  const edges = new Map<string, [Position, Position]>();
  const addEdge = (from: Position, to: Position): void => {
    if (!edges.delete(`${to.join()} ${from.join()}`)) edges.set(`${from.join()} ${to.join()}`, [from, to]);
  };
  for (const ring of area) {
    ring.forEach((from, i) => {
      const to = ring[(i + 1) % ring.length];
      const along = from[0] === to[0] ? 1 : from[1] === to[1] ? 0 : null;
      if (along === null) {
        addEdge(from, to);
        return;
      }
      const line = along === 1 ? `lon ${from[0]}` : `lat ${from[1]}`;
      const [low, high] = from[along] < to[along] ? [from[along], to[along]] : [to[along], from[along]];
      const cuts = [...stopsOn(line)].filter((stop) => stop >= low && stop <= high).sort((a, b) => a - b);
      if (from[along] > to[along]) cuts.reverse();
      const points = cuts.map((stop): Position => (along === 1 ? [from[0], stop] : [stop, from[1]]));
      for (let k = 1; k < points.length; k++) addEdge(points[k - 1], points[k]);
    });
  }
  return [...edges.values()];
}

/** Whether a point is inside a convex counterclockwise ring, its edge included. */
function insideRing(ring: Position[], [lon, lat]: Position): boolean {
  return ring.every(([x1, y1], i) => {
    const [x2, y2] = ring[(i + 1) % ring.length];
    return (x2 - x1) * (lat - y1) - (y2 - y1) * (lon - x1) >= 0;
  });
}

const center = (ring: Position[]): Position => [
  ring.reduce((sum, p) => sum + p[0], 0) / ring.length,
  ring.reduce((sum, p) => sum + p[1], 0) / ring.length,
];

/** The region's centroid when it lies in the zone, else the middle of the ring farthest from the zone's edge. */
function labelPoint(shape: RegionShape, area: Position[][], outline: [Position, Position][]): Position {
  if (shape.centroid) {
    const centroid: Position = [shape.centroid.lon, shape.centroid.lat];
    if (area.some((ring) => insideRing(ring, centroid))) return centroid;
  }
  let best = center(area[0]);
  let farthest = -1;
  for (const point of area.map(center)) {
    // Degrees of longitude shrink toward the poles.
    const squeeze = Math.cos((point[1] * Math.PI) / 180);
    let nearest = Infinity;
    for (const [from, to] of outline) {
      const ax = (from[0] - point[0]) * squeeze;
      const ay = from[1] - point[1];
      const dx = (to[0] - from[0]) * squeeze;
      const dy = to[1] - from[1];
      const t = Math.min(1, Math.max(0, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1)));
      nearest = Math.min(nearest, Math.hypot(ax + t * dx, ay + t * dy));
    }
    if (nearest > farthest) {
      farthest = nearest;
      best = point;
    }
  }
  return best;
}

/** Splits the area some boxes cover into cells, each with the shapes that cover all of it. */
function cellsOf<T extends { bboxes: BoundingBox[] }>(shapes: T[]): { cell: Position[]; covering: T[] }[] {
  const boxes = shapes.flatMap((s) => s.bboxes);
  const steps = (edges: number[]): number[] => [...new Set(edges.map(round))].sort((a, b) => a - b);
  const lons = steps(boxes.flatMap((b) => [b.lon_min, b.lon_max]));
  const lats = steps(boxes.flatMap((b) => [b.lat_min, b.lat_max]));
  const cells: { cell: Position[]; covering: T[] }[] = [];
  for (let x = 1; x < lons.length; x++) {
    for (let y = 1; y < lats.length; y++) {
      const [west, east, south, north] = [lons[x - 1], lons[x], lats[y - 1], lats[y]];
      const covering = shapes.filter((s) => s.bboxes.some((b) => contains(b, (south + north) / 2, (west + east) / 2)));
      if (covering.length > 0) cells.push({ cell: rectangle(west, south, east, north), covering });
    }
  }
  return cells;
}

/**
 * Splits the world into the zones where birda picks each region, by the rule in
 * birda's `src/registry/region.rs`: the highest tier whose boxes contain the
 * point, then the nearest centroid, then the slug. birda also rounds distances to
 * whole kilometers, which moves a border by at most about that much; ask birda
 * for the pick at a point. A region that is never picked has no zone.
 */
export function buildZones<T extends RegionShape>(regions: T[]): Zone<T>[] {
  const areas = new Map<string, Position[][]>();
  const give = (region: string, ring: Position[]): void => {
    const area = areas.get(region);
    if (area) area.push(ring);
    else areas.set(region, [ring]);
  };

  for (const { cell, covering } of cellsOf(regions)) {
    const tier = Math.max(...covering.map((r) => r.tier ?? -1));
    const rivals = covering.filter((r) => (r.tier ?? -1) === tier);
    if (rivals.length === 1) give(rivals[0].region, cell);
    else shareCell(rivals, cell, give);
  }

  return regions.flatMap((shape) => {
    const area = areas.get(shape.region);
    if (!area) return [];
    const outline = outlineOf(area);
    return [{ ...shape, area, outline, label: labelPoint(shape, area, outline) }];
  });
}

/** Everywhere a region's boxes reach, including places where birda picks another region. */
export function regionExtent(bboxes: BoundingBox[]): Pick<Zone, 'area' | 'outline'> {
  const area = cellsOf([{ bboxes }]).map(({ cell }) => cell);
  return { area, outline: outlineOf(area) };
}

/** The limits of some boxes, on whichever side of the world keeps them closest together. East can pass 180. */
export function regionBounds(bboxes: BoundingBox[]): Bounds {
  const fromWest = [...bboxes].sort((a, b) => a.lon_min - b.lon_min);
  let west = fromWest[0].lon_min;
  let east = Math.max(...bboxes.map((b) => b.lon_max));
  // Starting just past the widest empty stretch leaves that stretch out.
  let widest = west + 360 - east;
  let reached = fromWest[0].lon_max;
  for (const box of fromWest) {
    if (box.lon_min - reached > widest) {
      widest = box.lon_min - reached;
      west = box.lon_min;
      east = reached + 360;
    }
    reached = Math.max(reached, box.lon_max);
  }
  return [west, Math.min(...bboxes.map((b) => b.lat_min)), east, Math.max(...bboxes.map((b) => b.lat_max))];
}
