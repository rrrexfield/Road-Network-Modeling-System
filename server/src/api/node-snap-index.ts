import { haversineMeters } from '../weights/index.js';

/** 经纬网格边长（度），约 111 m 纬距。 */
const CELL = 0.001;
/** 绕经度一圈的网格列数。 */
const WIDTH = 360 / CELL;
/** 最大扩环圈数；超过后回退全量扫描保证正确性。 */
const MAX_RINGS = 200;
/** 每纬度度对应的球面弧长（米）。 */
const METERS_PER_DEG = (6371000 * Math.PI) / 180;
/** 空环搜索超过该圈数仍未见任何候选节点时直接全量扫描，避免稀疏区大量空 Map 查询。 */
const EMPTY_RING_FALLBACK = 32;

/** 吸附索引所需的最小图接口（Graph / ReadonlyAdjacency 均满足）。 */
interface SnapGraph {
  nodes(): IterableIterator<number>;
  coordinates(id: number): readonly [number, number] | undefined;
}

interface SnapHit {
  nodeId: number;
  lat: number;
  lon: number;
  distanceMeters: number;
}

function wrapCol(x: number): number {
  return ((x % WIDTH) + WIDTH) % WIDTH;
}

function cellKey(y: number, x: number): number {
  // wrapCol(x) ∈ [0, WIDTH)，因此 y * WIDTH + wrapCol(x) 对任意整数 y 一一对应
  return y * WIDTH + wrapCol(x);
}

/**
 * 基于固定经纬网格的最近节点索引：按方环向外扩展搜索，
 * 用当前最优距离与未搜索区域的下界比较实现精确提前终止。
 */
export class NodeSnapIndex {
  private readonly positions = new Map<number, readonly [number, number]>();
  private readonly ids: number[] = [];
  private readonly lats: number[] = [];
  private readonly lons: number[] = [];
  private readonly grid = new Map<number, number[]>();

  constructor(graph: SnapGraph) {
    for (const id of graph.nodes()) {
      const c = graph.coordinates(id);
      if (c === undefined) continue;
      const pos: readonly [number, number] = [c[0], c[1]];
      this.positions.set(id, pos);
      this.ids.push(id);
      this.lats.push(pos[0]);
      this.lons.push(pos[1]);
      const key = cellKey(Math.floor(pos[0] / CELL), Math.floor((pos[1] + 180) / CELL));
      const list = this.grid.get(key);
      if (list === undefined) this.grid.set(key, [id]);
      else list.push(id);
    }
  }

  /** 最近节点 id；度量与原线性扫描 `snapToNode` 完全一致。 */
  nearest(lon: number, lat: number): number | null {
    if (this.ids.length === 0) return null;
    const cosLat = Math.cos((lat * Math.PI) / 180);
    let best: number | null = null;
    let bestDist = Number.POSITIVE_INFINITY;

    const visitCell = (y: number, x: number): void => {
      const list = this.grid.get(cellKey(y, x));
      if (list === undefined) return;
      for (const id of list) {
        const c = this.positions.get(id)!;
        const dy = c[0] - lat;
        const dx = (c[1] - lon) * cosLat;
        const d = dx * dx + dy * dy;
        if (d < bestDist) {
          bestDist = d;
          best = id;
        }
      }
    };

    const rawCx = Math.floor((lon + 180) / CELL);
    const cy = Math.floor(lat / CELL);
    for (let r = 0; r < MAX_RINGS; r++) {
      if (r === 0) visitCell(cy, rawCx);
      else {
        for (let x = rawCx - r; x <= rawCx + r; x++) {
          visitCell(cy - r, x);
          visitCell(cy + r, x);
        }
        for (let y = cy - r + 1; y <= cy + r - 1; y++) {
          visitCell(y, rawCx - r);
          visitCell(y, rawCx + r);
        }
      }
      if (best === null && r >= EMPTY_RING_FALLBACK) break;
      if (best !== null && bestDist < this.outsideLowerBoundSq(lon, lat, rawCx, cy, r, cosLat)) {
        return best;
      }
    }
    return this.bruteForceNearest(lat, lon, cosLat, best, bestDist);
  }

  /** 最近节点及球面距离（米）；给定 maxDistanceM 时超出阈值返回 null。 */
  nearestWithDistance(lon: number, lat: number, maxDistanceM?: number): SnapHit | null {
    if (maxDistanceM === undefined) {
      const id = this.nearest(lon, lat);
      if (id === null) return null;
      const pos = this.positions.get(id)!;
      return {
        nodeId: id,
        lat: pos[0],
        lon: pos[1],
        distanceMeters: haversineMeters(pos, [lat, lon]),
      };
    }
    if (this.ids.length === 0) return null;
    const limitM = maxDistanceM;
    const query: readonly [number, number] = [lat, lon];
    const cosLat = Math.cos((lat * Math.PI) / 180);
    let bestId: number | null = null;
    let bestPos: readonly [number, number] | null = null;
    let bestMeters = Number.POSITIVE_INFINITY;

    const visitCell = (y: number, x: number): void => {
      const list = this.grid.get(cellKey(y, x));
      if (list === undefined) return;
      for (const id of list) {
        const c = this.positions.get(id)!;
        const distM = haversineMeters(c, query);
        if (distM <= limitM && distM < bestMeters) {
          bestMeters = distM;
          bestId = id;
          bestPos = c;
        }
      }
    };

    const rawCx = Math.floor((lon + 180) / CELL);
    const cy = Math.floor(lat / CELL);
    // 距离阈值对应的保守外接半径（米制距离折算成度数后留 0.1% 余量），用于提前终止
    const maxBoundDegSq = ((limitM * 1.001) / METERS_PER_DEG) ** 2;
    let stoppedEarly = false;
    for (let r = 0; r < MAX_RINGS; r++) {
      if (r === 0) visitCell(cy, rawCx);
      else {
        for (let x = rawCx - r; x <= rawCx + r; x++) {
          visitCell(cy - r, x);
          visitCell(cy + r, x);
        }
        for (let y = cy - r + 1; y <= cy + r - 1; y++) {
          visitCell(y, rawCx - r);
          visitCell(y, rawCx + r);
        }
      }
      if (bestId === null && r >= EMPTY_RING_FALLBACK) break;
      if (this.outsideLowerBoundSq(lon, lat, rawCx, cy, r, cosLat) > maxBoundDegSq) {
        stoppedEarly = true;
        break;
      }
    }

    if (!stoppedEarly) {
      // 环数触顶仍未证明阈值外无更近节点时全量扫描兜底
      for (let i = 0; i < this.ids.length; i++) {
        const c: readonly [number, number] = [this.lats[i]!, this.lons[i]!];
        const distM = haversineMeters(c, query);
        if (distM <= limitM && distM < bestMeters) {
          bestMeters = distM;
          bestId = this.ids[i]!;
          bestPos = c;
        }
      }
    }

    return bestId !== null && bestPos !== null
      ? { nodeId: bestId, lat: bestPos[0], lon: bestPos[1], distanceMeters: bestMeters }
      : null;
  }

  /** 未搜索正方形外部节点到查询点的缩放距离平方下界（矩形外部距离取 dx/dy 间隙平方的 max）。 */
  private outsideLowerBoundSq(
    lon: number,
    lat: number,
    rawCx: number,
    cy: number,
    r: number,
    cosLat: number,
  ): number {
    const latMin = (cy - r) * CELL;
    const latMax = (cy + r + 1) * CELL;
    const lonMin = -180 + (rawCx - r) * CELL;
    const lonMax = -180 + (rawCx + r + 1) * CELL;
    const dyGap = Math.max(0, Math.min(lat - latMin, latMax - lat));
    const dxGap = Math.max(0, Math.min(lon - lonMin, lonMax - lon)) * cosLat;
    return Math.max(dxGap * dxGap, dyGap * dyGap);
  }

  private bruteForceNearest(
    lat: number,
    lon: number,
    cosLat: number,
    best: number | null,
    bestDist: number,
  ): number | null {
    for (let i = 0; i < this.ids.length; i++) {
      const dy = this.lats[i]! - lat;
      const dx = (this.lons[i]! - lon) * cosLat;
      const d = dx * dx + dy * dy;
      if (d < bestDist) {
        bestDist = d;
        best = this.ids[i]!;
      }
    }
    return best;
  }
}

const indexCache = new WeakMap<object, NodeSnapIndex>();

function getIndex(graph: SnapGraph): NodeSnapIndex {
  let index = indexCache.get(graph);
  if (index === undefined) {
    index = new NodeSnapIndex(graph);
    indexCache.set(graph, index);
  }
  return index;
}

/** 使用按图实例缓存的网格索引求最近节点 id（等价于 snapToNode 线性扫描）。 */
export function snapToNodeIndexed(graph: SnapGraph, lon: number, lat: number): number | null {
  return getIndex(graph).nearest(lon, lat);
}

/** 使用按图实例缓存的网格索引求最近节点及其米制距离，可选距离上限过滤。 */
export function findNearestNodeIndexed(
  graph: SnapGraph,
  lon: number,
  lat: number,
  maxDistanceM?: number,
): SnapHit | null {
  return getIndex(graph).nearestWithDistance(lon, lat, maxDistanceM);
}
