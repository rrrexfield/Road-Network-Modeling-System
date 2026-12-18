import type { RoadFeature } from '@gisalgo/shared';

export type RoadLodLevel = 'full' | 'medium' | 'coarse';
export type RoadCoordinate = [number, number];

export interface RoadBounds {
  minLon: number;
  minLat: number;
  maxLon: number;
  maxLat: number;
}

export interface RoadRenderItem {
  readonly feature: RoadFeature;
  readonly bbox: RoadBounds;
  readonly paths: Readonly<Record<RoadLodLevel, RoadCoordinate[]>>;
  readonly vertexCounts: Readonly<Record<RoadLodLevel, number>>;
}

export interface RoadRenderModel {
  readonly items: readonly RoadRenderItem[];
  readonly bounds: RoadBounds | null;
  readonly totalWayCount: number;
  readonly totalVertexCount: number;
  readonly buildMs: number;
}

export interface RoadViewportResult {
  readonly bounds: RoadBounds;
  readonly zoom: number;
  readonly lod: RoadLodLevel;
  readonly items: RoadRenderItem[];
  readonly visibleWayCount: number;
  readonly renderedVertexCount: number;
  readonly queryMs: number;
}

export const ROAD_LOD_FULL_MIN_ZOOM = 13.5;
export const ROAD_LOD_MEDIUM_MIN_ZOOM = 11.5;
export const ROAD_LOD_TOLERANCES_METERS: Readonly<Record<RoadLodLevel, number>> = {
  full: 0,
  medium: 6,
  coarse: 24,
};
export const ROAD_VIEWPORT_BUFFER_RATIO = 0.35;

type SharedEndpointIndex = ReadonlyMap<number, ReadonlySet<number>>;

function roundCoord(value: number): number {
  return Math.round(value * 1e7);
}

function boundsOfCoordinates(coordinates: readonly RoadCoordinate[]): RoadBounds {
  let minLon = Infinity;
  let minLat = Infinity;
  let maxLon = -Infinity;
  let maxLat = -Infinity;
  for (const [lon, lat] of coordinates) {
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  }
  return { minLon, minLat, maxLon, maxLat };
}

function mergeBounds(a: RoadBounds | null, b: RoadBounds): RoadBounds {
  if (a === null) return b;
  return {
    minLon: Math.min(a.minLon, b.minLon),
    minLat: Math.min(a.minLat, b.minLat),
    maxLon: Math.max(a.maxLon, b.maxLon),
    maxLat: Math.max(a.maxLat, b.maxLat),
  };
}

/** 当前缩放级别使用的 LOD：高缩放全量、中缩放 6m 容差、低缩放 24m 容差。 */
export function roadLodForZoom(zoom: number): RoadLodLevel {
  if (zoom >= ROAD_LOD_FULL_MIN_ZOOM) return 'full';
  if (zoom >= ROAD_LOD_MEDIUM_MIN_ZOOM) return 'medium';
  return 'coarse';
}

/** 将视口向外扩张，避免拖出当前视口时边缘道路闪空。 */
export function padRoadBounds(bounds: RoadBounds, ratio = ROAD_VIEWPORT_BUFFER_RATIO): RoadBounds {
  const pad = Math.max(0, ratio);
  const lonPad = (bounds.maxLon - bounds.minLon) * pad;
  const latPad = (bounds.maxLat - bounds.minLat) * pad;
  return {
    minLon: bounds.minLon - lonPad,
    minLat: Math.max(-90, bounds.minLat - latPad),
    maxLon: bounds.maxLon + lonPad,
    maxLat: Math.min(90, bounds.maxLat + latPad),
  };
}

function boundsIntersect(a: RoadBounds, b: RoadBounds): boolean {
  return (
    a.maxLon >= b.minLon && a.minLon <= b.maxLon && a.maxLat >= b.minLat && a.minLat <= b.maxLat
  );
}

/**
 * 记录所有 Way 的端点（按 1e-7 度取整）。Way 的中间折点若同时是其他 Way 的端点，
 * 说明它是拓扑连接点，不能当作普通度-2 折点简化掉。
 */
function buildSharedEndpointIndex(features: readonly RoadFeature[]): SharedEndpointIndex {
  const index = new Map<number, Set<number>>();
  const add = (coord: RoadCoordinate): void => {
    const lon = roundCoord(coord[0]);
    const lat = roundCoord(coord[1]);
    let lats = index.get(lon);
    if (lats === undefined) {
      lats = new Set<number>();
      index.set(lon, lats);
    }
    lats.add(lat);
  };
  for (const feature of features) {
    const coordinates = feature.geometry.coordinates;
    if (coordinates.length < 2) continue;
    add(coordinates[0]!);
    add(coordinates[coordinates.length - 1]!);
  }
  return index;
}

function isSharedEndpoint(coord: RoadCoordinate, index: SharedEndpointIndex): boolean {
  return index.get(roundCoord(coord[0]))?.has(roundCoord(coord[1])) ?? false;
}

/** Douglas-Peucker：在局部等距投影下仅保留偏离弦超过容差的点。 */
function simplifyChain(
  coordinates: readonly RoadCoordinate[],
  start: number,
  end: number,
  metersPerLon: number,
  metersPerLat: number,
  toleranceSquared: number,
): RoadCoordinate[] {
  const length = end - start + 1;
  if (length <= 2) return [coordinates[start]!, coordinates[end]!];

  const keep = new Uint8Array(length);
  keep[0] = 1;
  keep[length - 1] = 1;
  const stack: number[] = [start, end];

  while (stack.length > 0) {
    const b = stack.pop()!;
    const a = stack.pop()!;
    let maxDistanceSquared = toleranceSquared;
    let split = -1;
    const ax = coordinates[a]![0] * metersPerLon;
    const ay = coordinates[a]![1] * metersPerLat;
    const bx = coordinates[b]![0] * metersPerLon;
    const by = coordinates[b]![1] * metersPerLat;
    const dx = bx - ax;
    const dy = by - ay;
    const segmentLengthSquared = dx * dx + dy * dy;

    for (let i = a + 1; i < b; i += 1) {
      const px = coordinates[i]![0] * metersPerLon;
      const py = coordinates[i]![1] * metersPerLat;
      let distanceSquared: number;
      if (segmentLengthSquared === 0) {
        distanceSquared = (px - ax) ** 2 + (py - ay) ** 2;
      } else {
        let t = ((px - ax) * dx + (py - ay) * dy) / segmentLengthSquared;
        if (t < 0) t = 0;
        else if (t > 1) t = 1;
        const qx = px - (ax + t * dx);
        const qy = py - (ay + t * dy);
        distanceSquared = qx * qx + qy * qy;
      }
      if (distanceSquared > maxDistanceSquared) {
        maxDistanceSquared = distanceSquared;
        split = i;
      }
    }

    if (split !== -1) {
      keep[split - start] = 1;
      stack.push(a, split, split, b);
    }
  }

  const simplified: RoadCoordinate[] = [];
  for (let i = 0; i < length; i += 1) {
    if (keep[i] === 1) simplified.push(coordinates[start + i]!);
  }
  return simplified;
}

/**
 * 按 Way 内的度-2 折点链做 LOD：在共享端点处切链，只压缩链内部偏离弦不超过容差的节点。
 * 坐标对象直接复用原数组，避免复制数值。
 */
export function simplifyRoadCoordinates(
  coordinates: readonly RoadCoordinate[],
  toleranceMeters: number,
  sharedEndpoints?: SharedEndpointIndex,
): RoadCoordinate[] {
  if (coordinates.length <= 2 || toleranceMeters <= 0) return coordinates as RoadCoordinate[];

  const latitudeRadians = (coordinates[0]![1] * Math.PI) / 180;
  const metersPerLon = 111_320 * Math.cos(latitudeRadians);
  const metersPerLat = 110_540;
  const toleranceSquared = toleranceMeters * toleranceMeters;
  const result: RoadCoordinate[] = [];
  let chainStart = 0;

  for (let index = 1; index < coordinates.length; index += 1) {
    const lastPoint = index === coordinates.length - 1;
    const sharedPoint =
      !lastPoint &&
      sharedEndpoints !== undefined &&
      isSharedEndpoint(coordinates[index]!, sharedEndpoints);
    if (!lastPoint && !sharedPoint) continue;

    const chain = simplifyChain(
      coordinates,
      chainStart,
      index,
      metersPerLon,
      metersPerLat,
      toleranceSquared,
    );
    if (result.length === 0) result.push(...chain);
    else result.push(...chain.slice(1));
    chainStart = index;
  }

  return result.length === coordinates.length ? (coordinates as RoadCoordinate[]) : result;
}

/** 一次性建立三档几何与 Way 包围盒；颜色/权重切换不重复做这一步。 */
export function buildRoadRenderModel(features: readonly RoadFeature[]): RoadRenderModel {
  const startedAt = performance.now();
  const sharedEndpoints = buildSharedEndpointIndex(features);
  const items: RoadRenderItem[] = [];
  let bounds: RoadBounds | null = null;
  let totalVertexCount = 0;

  for (const feature of features) {
    const full = feature.geometry.coordinates;
    if (full.length < 2) continue;
    const bbox = boundsOfCoordinates(full);
    const medium = simplifyRoadCoordinates(
      full,
      ROAD_LOD_TOLERANCES_METERS.medium,
      sharedEndpoints,
    );
    const coarse = simplifyRoadCoordinates(
      full,
      ROAD_LOD_TOLERANCES_METERS.coarse,
      sharedEndpoints,
    );
    items.push({
      feature,
      bbox,
      paths: { full, medium, coarse },
      vertexCounts: { full: full.length, medium: medium.length, coarse: coarse.length },
    });
    bounds = mergeBounds(bounds, bbox);
    totalVertexCount += full.length;
  }

  return {
    items,
    bounds,
    totalWayCount: items.length,
    totalVertexCount,
    buildMs: performance.now() - startedAt,
  };
}

/** 视口裁剪 + 缩放 LOD：返回当前视口（含缓冲）应提交给 Deck 的 Way 子集。 */
export function queryRoadViewport(
  model: RoadRenderModel,
  bounds: RoadBounds,
  zoom: number,
  options: { bufferRatio?: number } = {},
): RoadViewportResult {
  const startedAt = performance.now();
  const lod = roadLodForZoom(zoom);
  const padded = padRoadBounds(bounds, options.bufferRatio ?? ROAD_VIEWPORT_BUFFER_RATIO);
  const items: RoadRenderItem[] = [];
  let renderedVertexCount = 0;

  if (model.bounds !== null && boundsIntersect(model.bounds, padded)) {
    for (const item of model.items) {
      if (!boundsIntersect(item.bbox, padded)) continue;
      items.push(item);
      renderedVertexCount += item.vertexCounts[lod];
    }
  }

  return {
    bounds,
    zoom,
    lod,
    items,
    visibleWayCount: items.length,
    renderedVertexCount,
    queryMs: performance.now() - startedAt,
  };
}

/** Deck 拾取到的是 RoadRenderItem，属性面板和事件回调需要还原原始 RoadFeature。 */
export function unwrapRoadFeature(value: unknown): RoadFeature | null {
  if (typeof value !== 'object' || value === null) return null;
  const item = value as Partial<RoadRenderItem>;
  if (
    item.feature !== undefined &&
    item.feature !== null &&
    item.feature.type === 'Feature' &&
    item.feature.geometry?.type === 'LineString'
  ) {
    return item.feature;
  }
  const feature = value as RoadFeature;
  if (
    feature.type === 'Feature' &&
    feature.geometry?.type === 'LineString' &&
    Array.isArray(feature.geometry.coordinates)
  ) {
    return feature;
  }
  return null;
}
