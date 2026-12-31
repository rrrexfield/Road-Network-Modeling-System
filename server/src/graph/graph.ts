import type { RoadEdge } from '@gisalgo/shared';

const EARTH_RADIUS_M = 6371000;

/** Haversine 数值核心：与 haversine 完全相同的运算顺序，避免构造临时坐标数组。 */
function haversineCoords(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = (d: number): number => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const la1 = toRad(lat1);
  const la2 = toRad(lat2);
  const s =
    Math.sin(dLat / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(s));
}

/** 两点球面距离（米），Haversine 公式。入参为 [lat, lon]。 */
export function haversine(a: readonly [number, number], b: readonly [number, number]): number {
  return haversineCoords(a[0], a[1], b[0], b[1]);
}

/** 图结构跨线程传输快照（结构化克隆 TypedArray，节点 id 用 Float64 容纳超大 OSM id）。 */
export interface GraphTransferData {
  nodeIds: Float64Array;
  lat: Float32Array;
  lon: Float32Array;
  edgeIds: Float64Array;
  edgeFrom: Int32Array;
  edgeTo: Int32Array;
  edgeWayIds: Float64Array;
  edgeLen: Float64Array;
}

/**
 * 有向路网图：邻接表 + Float32Array 紧凑坐标 + 预计算边长。
 * 构造入参直接匹配 C 的 buildTopology() 产物（nodes Map + edges RoadEdge[]），无需适配层。
 */
export class Graph {
  /** 节点 id → 内部连续下标（0..n-1） */
  private nodeIndex = new Map<number, number>();
  /** 稠密下标 → 节点 id（nodeIndex 的逆查询） */
  private ids: number[] = [];
  private lat = new Float32Array(0);
  private lon = new Float32Array(0);
  /** 出边邻接表：节点 id → 以其为起点的边 */
  private outAdj = new Map<number, RoadEdge[]>();
  private edgesById = new Map<number, RoadEdge>();
  private inDeg = new Map<number, number>();
  /** 边 id → 预计算球面长度（米），装载时一次算好，供默认边权 O(1) 读取 */
  private edgeLen = new Map<number, number>();

  constructor(
    nodes?: ReadonlyMap<number, readonly [number, number]>,
    edges?: readonly RoadEdge[],
  ) {
    if (nodes) for (const [id, coord] of nodes) this.addNode(id, coord);
    if (edges) for (const e of edges) this.addEdge(e);
  }

  get nodeCount(): number {
    return this.nodeIndex.size;
  }

  get edgeCount(): number {
    return this.edgesById.size;
  }

  hasNode(id: number): boolean {
    return this.nodeIndex.has(id);
  }

  /** 节点 id → 稠密下标（0..n-1）；不存在返回 undefined。 */
  indexOf(id: number): number | undefined {
    return this.nodeIndex.get(id);
  }

  /** 稠密下标 → 节点 id（indexOf 的逆查询）。 */
  idAt(index: number): number {
    return this.ids[index]!;
  }

  /** 预计算边长（米，Haversine）；未装载的边 id 返回 Infinity。 */
  edgeLength(id: number): number {
    return this.edgeLen.get(id) ?? Infinity;
  }

  /** 按边 id 取边；未装载的边返回 undefined。 */
  edge(id: number): RoadEdge | undefined {
    return this.edgesById.get(id);
  }

  coordinates(id: number): readonly [number, number] | undefined {
    const i = this.nodeIndex.get(id);
    if (i === undefined) return undefined;
    return [this.lat[i]!, this.lon[i]!];
  }

  /** 只读视图：返回内部邻接数组，调用方不得修改；遍历中不得变更图结构。 */
  outEdges(id: number): readonly RoadEdge[] {
    return this.outAdj.get(id) ?? [];
  }

  outDegree(id: number): number {
    return this.outAdj.get(id)?.length ?? 0;
  }

  inDegree(id: number): number {
    return this.inDeg.get(id) ?? 0;
  }

  /** 只读迭代器：遍历中变更图会产生未定义行为。 */
  nodes(): IterableIterator<number> {
    return this.nodeIndex.keys();
  }

  /** 只读迭代器：遍历中变更图会产生未定义行为。 */
  edges(): IterableIterator<RoadEdge> {
    return this.edgesById.values();
  }

  /** 新增节点；坐标非法（非有限数，NaN 坐标会使关联边在寻路中被静默丢弃）时抛错；已存在的 id 忽略。 */
  addNode(id: number, coord: readonly [number, number]): void {
    if (this.nodeIndex.has(id)) return;
    if (!Number.isFinite(coord[0]) || !Number.isFinite(coord[1])) {
      throw new Error(`addNode 坐标非法: ${id} [${coord[0]}, ${coord[1]}]`);
    }
    const i = this.nodeIndex.size;
    this.nodeIndex.set(id, i);
    this.ids.push(id);
    if (i >= this.lat.length) this.grow(i + 1);
    this.lat[i] = coord[0];
    this.lon[i] = coord[1];
  }

  /** 新增边；端点必须已存在，否则抛错。 */
  addEdge(edge: RoadEdge): void {
    if (this.edgesById.has(edge.id)) return;
    if (!this.nodeIndex.has(edge.from) || !this.nodeIndex.has(edge.to)) {
      throw new Error(`addEdge 端点不存在: ${edge.from} → ${edge.to}`);
    }
    this.edgesById.set(edge.id, edge);
    const list = this.outAdj.get(edge.from);
    if (list === undefined) this.outAdj.set(edge.from, [edge]);
    else list.push(edge);
    this.inDeg.set(edge.to, (this.inDeg.get(edge.to) ?? 0) + 1);
    const fromIdx = this.nodeIndex.get(edge.from)!;
    const toIdx = this.nodeIndex.get(edge.to)!;
    this.edgeLen.set(
      edge.id,
      haversineCoords(
        this.lat[fromIdx]!,
        this.lon[fromIdx]!,
        this.lat[toIdx]!,
        this.lon[toIdx]!,
      ),
    );
  }

  removeEdge(edgeId: number): boolean {
    const edge = this.edgesById.get(edgeId);
    if (edge === undefined) return false;
    this.edgesById.delete(edgeId);
    this.edgeLen.delete(edgeId);
    const list = this.outAdj.get(edge.from);
    if (list !== undefined) {
      const idx = list.findIndex((e) => e.id === edgeId);
      if (idx !== -1) list.splice(idx, 1);
    }
    const deg = this.inDeg.get(edge.to);
    if (deg !== undefined) this.inDeg.set(edge.to, deg - 1);
    return true;
  }

  /** 导出 TypedArray 传输快照；坐标与边长保持内部原值，往返后逐位一致。 */
  toTransfer(): GraphTransferData {
    const n = this.nodeIndex.size;
    const nodeIds = new Float64Array(n);
    const lat = new Float32Array(n);
    const lon = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      nodeIds[i] = this.ids[i]!;
      lat[i] = this.lat[i]!;
      lon[i] = this.lon[i]!;
    }
    const m = this.edgesById.size;
    const edgeIds = new Float64Array(m);
    const edgeFrom = new Int32Array(m);
    const edgeTo = new Int32Array(m);
    const edgeWayIds = new Float64Array(m);
    const edgeLen = new Float64Array(m);
    let j = 0;
    for (const e of this.edgesById.values()) {
      edgeIds[j] = e.id;
      edgeFrom[j] = this.nodeIndex.get(e.from)!;
      edgeTo[j] = this.nodeIndex.get(e.to)!;
      edgeWayIds[j] = e.wayId;
      edgeLen[j] = this.edgeLen.get(e.id)!;
      j++;
    }
    return { nodeIds, lat, lon, edgeIds, edgeFrom, edgeTo, edgeWayIds, edgeLen };
  }

  /** 由传输快照直接重建内部索引与邻接表，跳过 Haversine 重算与坐标元组分配。 */
  static fromTransfer(data: GraphTransferData): Graph {
    const g = new Graph();
    const n = data.nodeIds.length;
    for (let i = 0; i < n; i++) {
      const id = data.nodeIds[i]!;
      g.nodeIndex.set(id, i);
      g.ids.push(id);
    }
    g.lat = data.lat.slice();
    g.lon = data.lon.slice();
    const m = data.edgeIds.length;
    for (let j = 0; j < m; j++) {
      const from = g.ids[data.edgeFrom[j]!]!;
      const to = g.ids[data.edgeTo[j]!]!;
      const edge: RoadEdge = {
        id: data.edgeIds[j]!,
        from,
        to,
        wayId: data.edgeWayIds[j]!,
      };
      g.edgesById.set(edge.id, edge);
      const list = g.outAdj.get(from);
      if (list === undefined) g.outAdj.set(from, [edge]);
      else list.push(edge);
      g.inDeg.set(to, (g.inDeg.get(to) ?? 0) + 1);
      g.edgeLen.set(edge.id, data.edgeLen[j]!);
    }
    return g;
  }

  private grow(minSize: number): void {
    let cap = this.lat.length === 0 ? 1 : this.lat.length;
    while (cap < minSize) cap *= 2;
    const nextLat = new Float32Array(cap);
    const nextLon = new Float32Array(cap);
    nextLat.set(this.lat);
    nextLon.set(this.lon);
    this.lat = nextLat;
    this.lon = nextLon;
  }
}
