import type {
  NetworkBatchOperation,
  NetworkEditResponse,
  NetworkNodeDetail,
  NetworkWayDetail,
  NearestNetworkNodeResponse,
  NodeUpsertRequest,
  TopologyStats,
  WayProperties,
  WayUpsertRequest,
} from '@gisalgo/shared';
import { Graph, computeTopologyStats } from '../graph/index.js';
import {
  fromLoadedNetwork,
  rebuildNetworkTopology,
  type LoadedNetwork,
  type NetworkDocument,
} from '../io/index.js';
import type { StatsInput } from '../weights/index.js';
import { TRAVEL_MODES, type ModalRuntimeRegistry } from './modal-runtime.js';
import { runRebuildJob, type RebuiltGraphBundle } from './network-jobs.js';
import { findNearestNodeIndexed } from './node-snap-index.js';

/** 可由编辑/导入在运行时替换的计数(与 routes.ts 的 NetworkCounts 结构一致)。 */
export interface MutableNetworkCounts {
  nodeCount: number;
  edgeCount: number;
  wayCount: number;
}

/** 路径路由持有的可变图引用；替换快照时就地更新字段，路由闭包无需重建。 */
export interface MutablePathDeps {
  graph: Graph;
  wayHighway: ReadonlyMap<number, string>;
}

/** 路网运行时绑定的活对象；它们与已注册路由/权重插件共享同一引用。 */
export interface NetworkRuntimeBindings {
  network: LoadedNetwork;
  counts: MutableNetworkCounts;
  pathDeps: MutablePathDeps;
  statsInput?: StatsInput;
  modal?: ModalRuntimeRegistry;
  initialTopologyStats?: TopologyStats;
}

/** 编辑请求的业务错误(带 HTTP 状态码)，由路由层映射为统一错误信封。 */
export class NetworkEditError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'NetworkEditError';
  }
}

function wayHighwayMap(wayProps: Map<number, WayProperties>): Map<number, string> {
  return new Map([...wayProps].map(([wayId, way]) => [wayId, way.highway]));
}

/**
 * 进程内路网运行时(作业四 issue #81)。
 *
 * 维护当前 `NetworkDocument` 与 generation，负责编辑/导入后的全量重建与原子替换：
 * 先完成 `rebuildNetworkTopology`、`Graph` 与拓扑统计构建，成功后再替换共享对象，
 * 清空 `ModalRuntimeRegistry` 缓存并递增 generation；失败时保持旧路网不变。
 * HTTP 路由使用异步版本在后台 worker 构建，并用 Promise 队列串行化并发变更。
 */
export class NetworkRuntime {
  private currentDocument: NetworkDocument;
  private generationValue = 0;
  private topologyStatsValue: TopologyStats;
  private mutationTail: Promise<unknown> = Promise.resolve();

  constructor(private readonly bindings: NetworkRuntimeBindings) {
    this.currentDocument = fromLoadedNetwork(bindings.network);
    this.topologyStatsValue =
      bindings.initialTopologyStats ?? computeTopologyStats(bindings.pathDeps.graph);
  }

  /** 当前内存路网版本；每次成功的编辑/导入后 +1。 */
  get generation(): number {
    return this.generationValue;
  }

  /** 当前拓扑指标(编辑/导入后随新图更新，供统计插件缓存失效与重算)。 */
  get topologyStats(): TopologyStats {
    return this.topologyStatsValue;
  }

  /** 当前版本与规模计数(编辑/导入响应与 WS 广播载荷)。 */
  summary(): NetworkEditResponse {
    return {
      generation: this.generationValue,
      nodeCount: this.bindings.counts.nodeCount,
      edgeCount: this.bindings.counts.edgeCount,
      wayCount: this.bindings.counts.wayCount,
    };
  }

  /**
   * 导出用的当前文档：附带已初始化模态的稳定禁转快照。
   *
   * 只为已驻留在 `ModalRuntimeRegistry` 缓存中的模态读取快照（不为导出触发全模态构图）；
   * 快照恢复失配时 `getStableSnapshot` 会抛错，调用方应按 409 拒绝不完整导出。
   */
  exportDocument(): NetworkDocument {
    const registry = this.bindings.modal;
    const turns: NonNullable<NetworkDocument['turns']> = { ...(this.currentDocument.turns ?? {}) };
    let hasTurns = this.currentDocument.turns !== undefined;
    for (const mode of TRAVEL_MODES) {
      const runtime = registry?.cachedRuntime(mode);
      if (runtime === undefined) continue;
      const { saved, records } = runtime.service.getStableSnapshot();
      turns[mode] = { saved, records };
      hasTurns = true;
    }
    const document: NetworkDocument = { ...this.currentDocument };
    if (hasTurns) document.turns = turns;
    return document;
  }

  /**
   * 用新的完整文档全量重建并替换运行时（同步主线程版，供单测与兜底）。
   * @throws 重建失败时抛出，当前内存状态与 generation 保持不变。
   */
  applyDocument(document: NetworkDocument): NetworkEditResponse {
    const rebuilt = rebuildNetworkTopology(document);
    const graph = new Graph(rebuilt.base.nodes, rebuilt.base.edges);
    const bundle: RebuiltGraphBundle = {
      loaded: rebuilt.loaded,
      graph,
      topologyStats: computeTopologyStats(graph),
      topologyNodes: rebuilt.base.nodes,
      wayProps: rebuilt.base.ways,
    };
    return this.commitBundle(bundle, document.turns);
  }

  /** 异步全量重建并替换：计算在后台 worker 执行，不阻塞主线程事件循环。 */
  applyDocumentAsync(document: NetworkDocument): Promise<NetworkEditResponse> {
    return this.runExclusive(() => this.applyDocumentUnlocked(document));
  }

  /** 节点详情与引用道路列表（画布编辑与删除影响范围提示）。 */
  getNodeDetail(nodeId: number): NetworkNodeDetail {
    const point = this.currentDocument.nodes.get(nodeId);
    if (point === undefined) throw new NetworkEditError(404, `节点不存在: ${nodeId}`);
    const referencingWays = this.currentDocument.ways
      .filter((way) => way.nds.includes(nodeId))
      .map((way) => ({
        wayId: way.id,
        highway: way.highway,
        ...(way.name !== undefined ? { name: way.name } : {}),
      }));
    return {
      nodeId,
      lon: point[1],
      lat: point[0],
      tags: (this.currentDocument.nodeTags.get(nodeId) ?? []).map((tag) => ({ ...tag })),
      referencingWays,
    };
  }

  /** 道路详情与折点坐标（替代前端全量导出读取 nds 的做法）。 */
  getWayDetail(wayId: number): NetworkWayDetail {
    const way = this.currentDocument.ways.find((item) => item.id === wayId);
    if (way === undefined) throw new NetworkEditError(404, `道路不存在: ${wayId}`);
    const positions = way.nds.map((nodeId): [number, number] | null => {
      const p = this.currentDocument.nodes.get(nodeId);
      return p === undefined ? null : [p[1], p[0]];
    });
    return {
      wayId: way.id,
      highway: way.highway,
      ...(way.name !== undefined ? { name: way.name } : {}),
      tags: { ...way.tags },
      nds: [...way.nds],
      positions,
    };
  }

  /** 基础图最近任意节点（空间网格索引；不限路口度），超出阈值返回 null。 */
  findNearestNode(
    lon: number,
    lat: number,
    maxDistanceM: number,
  ): NearestNetworkNodeResponse | null {
    const found = findNearestNodeIndexed(this.bindings.pathDeps.graph, lon, lat, maxDistanceM);
    if (found === null) return null;
    return {
      nodeId: found.nodeId,
      position: [found.lon, found.lat],
      distanceMeters: found.distanceMeters,
    };
  }

  /** 创建/更新节点；坐标为 WGS84 经纬度。 */
  upsertNode(nodeId: number, input: NodeUpsertRequest): NetworkEditResponse {
    return this.applyDocument(this.buildUpsertNodeDocument(nodeId, input));
  }

  upsertNodeAsync(nodeId: number, input: NodeUpsertRequest): Promise<NetworkEditResponse> {
    return this.runExclusive(() =>
      this.applyDocumentUnlocked(this.buildUpsertNodeDocument(nodeId, input)),
    );
  }

  /** 删除节点；仍被任何道路引用时返回 409，避免产生悬空引用。 */
  deleteNode(nodeId: number): NetworkEditResponse {
    return this.applyDocument(this.buildDeleteNodeDocument(nodeId));
  }

  deleteNodeAsync(nodeId: number): Promise<NetworkEditResponse> {
    return this.runExclusive(() =>
      this.applyDocumentUnlocked(this.buildDeleteNodeDocument(nodeId)),
    );
  }

  /** 创建/更新道路；全部 nds 节点必须已存在。 */
  upsertWay(wayId: number, input: WayUpsertRequest): NetworkEditResponse {
    return this.applyDocument(this.buildUpsertWayDocument(wayId, input));
  }

  upsertWayAsync(wayId: number, input: WayUpsertRequest): Promise<NetworkEditResponse> {
    return this.runExclusive(() =>
      this.applyDocumentUnlocked(this.buildUpsertWayDocument(wayId, input)),
    );
  }

  /** 删除道路；不存在返回 404。 */
  deleteWay(wayId: number): NetworkEditResponse {
    return this.applyDocument(this.buildDeleteWayDocument(wayId));
  }

  deleteWayAsync(wayId: number): Promise<NetworkEditResponse> {
    return this.runExclusive(() =>
      this.applyDocumentUnlocked(this.buildDeleteWayDocument(wayId)),
    );
  }

  /**
   * 批量原子编辑：整批按给定顺序应用到副本后统一做最终引用校验，
   * 只重建一次、只递增一次 generation；任一步失败旧运行时完全不变。
   */
  applyBatchAsync(operations: readonly NetworkBatchOperation[]): Promise<NetworkEditResponse> {
    return this.runExclusive(async () => {
      if (operations.length === 0) {
        throw new NetworkEditError(400, '批量操作列表不能为空');
      }
      const document = this.cloneDocument();
      applyOperationsToDocument(document, operations);
      validateFinalDocument(document, operations);
      return this.applyDocumentUnlocked(document);
    });
  }

  private runExclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.mutationTail.then(fn, fn);
    this.mutationTail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async applyDocumentUnlocked(document: NetworkDocument): Promise<NetworkEditResponse> {
    const bundle = await runRebuildJob(document);
    return this.commitBundle(bundle, document.turns);
  }

  /** 所有构建已在 worker 或主线程成功后，唯一执行原子替换的代码路径。 */
  private commitBundle(
    bundle: RebuiltGraphBundle,
    turns: NetworkDocument['turns'],
  ): NetworkEditResponse {
    const { loaded, graph, topologyStats, topologyNodes, wayProps } = bundle;
    const wayHighway = wayHighwayMap(wayProps);
    this.bindings.modal?.replace(loaded);

    const network = this.bindings.network;
    network.meta = loaded.meta;
    network.nodes = loaded.nodes;
    network.ways = loaded.ways;
    network.geojson = loaded.geojson;
    network.nodeTags = loaded.nodeTags;
    network.relations = loaded.relations;
    network.transferPoints = loaded.transferPoints;
    network.dataWarnings = loaded.dataWarnings;

    this.bindings.pathDeps.graph = graph;
    this.bindings.pathDeps.wayHighway = wayHighway;

    const statsInput = this.bindings.statsInput;
    if (statsInput !== undefined) {
      statsInput.nodes = topologyNodes;
      statsInput.edges = [...graph.edges()];
      statsInput.wayHighway = wayHighway;
      statsInput.ways = wayProps;
      statsInput.edgeLength = (edge) => graph.edgeLength(edge.id);
    }

    const counts = this.bindings.counts;
    counts.nodeCount = graph.nodeCount;
    counts.edgeCount = graph.edgeCount;
    counts.wayCount = wayProps.size;

    this.topologyStatsValue = topologyStats;
    this.currentDocument = {
      nodes: loaded.nodes,
      ways: loaded.ways,
      nodeTags: loaded.nodeTags,
      relations: loaded.relations,
      transferPoints: loaded.transferPoints,
      dataWarnings: loaded.dataWarnings,
      ...(turns === undefined ? {} : { turns }),
    };
    this.generationValue += 1;
    return this.summary();
  }

  private buildUpsertNodeDocument(nodeId: number, input: NodeUpsertRequest): NetworkDocument {
    const document = this.cloneDocument();
    document.nodes.set(nodeId, [input.lat, input.lon]);
    if (input.tags !== undefined) {
      if (input.tags.length === 0) document.nodeTags.delete(nodeId);
      else document.nodeTags.set(nodeId, input.tags.map(({ k, v }) => ({ k, v })));
    }
    return document;
  }

  private buildDeleteNodeDocument(nodeId: number): NetworkDocument {
    if (!this.currentDocument.nodes.has(nodeId)) {
      throw new NetworkEditError(404, `节点不存在: ${nodeId}`);
    }
    const referencedBy = this.currentDocument.ways
      .filter((way) => way.nds.includes(nodeId))
      .map((way) => way.id);
    if (referencedBy.length > 0) {
      throw new NetworkEditError(
        409,
        `节点 ${nodeId} 仍被道路引用: ${referencedBy.join(', ')}；请先修改或删除这些道路`,
      );
    }
    const document = this.cloneDocument();
    document.nodes.delete(nodeId);
    document.nodeTags.delete(nodeId);
    return document;
  }

  private buildUpsertWayDocument(wayId: number, input: WayUpsertRequest): NetworkDocument {
    const missing = [...new Set(input.nds.filter((id) => !this.currentDocument.nodes.has(id)))];
    if (missing.length > 0) {
      throw new NetworkEditError(400, `道路端点节点不存在: ${missing.join(', ')}`);
    }
    const document = this.cloneDocument();
    upsertWayInDocument(document, wayId, input);
    return document;
  }

  private buildDeleteWayDocument(wayId: number): NetworkDocument {
    if (!this.currentDocument.ways.some((item) => item.id === wayId)) {
      throw new NetworkEditError(404, `道路不存在: ${wayId}`);
    }
    const document = this.cloneDocument();
    document.ways = document.ways.filter((item) => item.id !== wayId);
    return document;
  }

  /** 复制当前业务数据以便编辑；丢弃 meta/geojson 缓存，由重建重新生成。 */
  private cloneDocument(): NetworkDocument {
    const document = this.currentDocument;
    return {
      nodes: new Map(document.nodes),
      ways: document.ways.map((way) => ({ ...way, tags: { ...way.tags }, nds: [...way.nds] })),
      nodeTags: new Map(
        [...document.nodeTags].map(([nodeId, tags]) => [nodeId, tags.map((tag) => ({ ...tag }))]),
      ),
      relations: [...document.relations],
      ...(document.transferPoints === undefined
        ? {}
        : { transferPoints: document.transferPoints }),
      ...(document.dataWarnings === undefined
        ? {}
        : { dataWarnings: [...document.dataWarnings] }),
      ...(document.turns === undefined ? {} : { turns: document.turns }),
    };
  }
}

function upsertWayInDocument(
  document: NetworkDocument,
  wayId: number,
  input: WayUpsertRequest,
): void {
  const way = {
    id: wayId,
    highway: input.highway,
    tags: { ...(input.tags ?? {}) },
    nds: [...input.nds],
    ...(input.name === undefined ? {} : { name: input.name }),
  };
  const index = document.ways.findIndex((item) => item.id === wayId);
  if (index >= 0) document.ways[index] = way;
  else document.ways.push(way);
}

function applyOperationsToDocument(
  document: NetworkDocument,
  operations: readonly NetworkBatchOperation[],
): void {
  for (const op of operations) {
    if (op.op === 'upsertNode') {
      document.nodes.set(op.nodeId, [op.input.lat, op.input.lon]);
      if (op.input.tags !== undefined) {
        if (op.input.tags.length === 0) document.nodeTags.delete(op.nodeId);
        else document.nodeTags.set(op.nodeId, op.input.tags.map(({ k, v }) => ({ k, v })));
      }
    } else if (op.op === 'deleteNode') {
      if (!document.nodes.has(op.nodeId)) {
        throw new NetworkEditError(404, `节点不存在: ${op.nodeId}`);
      }
      document.nodes.delete(op.nodeId);
      document.nodeTags.delete(op.nodeId);
    } else if (op.op === 'upsertWay') {
      upsertWayInDocument(document, op.wayId, op.input);
    } else {
      if (!document.ways.some((item) => item.id === op.wayId)) {
        throw new NetworkEditError(404, `道路不存在: ${op.wayId}`);
      }
      document.ways = document.ways.filter((item) => item.id !== op.wayId);
    }
  }
}

function validateFinalDocument(
  document: NetworkDocument,
  operations: readonly NetworkBatchOperation[],
): void {
  const deletedNodeIds = new Set(
    operations.filter((op) => op.op === 'deleteNode').map((op) => op.nodeId),
  );
  for (const way of document.ways) {
    if (way.nds.length < 2) {
      throw new NetworkEditError(400, `道路 ${way.id} 的节点数必须至少为 2`);
    }
    const missing = [...new Set(way.nds.filter((id) => !document.nodes.has(id)))];
    if (missing.length === 0) continue;
    const deletedRefs = missing.filter((id) => deletedNodeIds.has(id));
    if (deletedRefs.length > 0) {
      const referencing = document.ways
        .filter((item) => deletedRefs.some((id) => item.nds.includes(id)))
        .map((item) => item.id);
      throw new NetworkEditError(
        409,
        `删除节点后仍被道路引用: ${referencing.join(', ')}（缺失节点 ${missing.join(', ')}）`,
      );
    }
    throw new NetworkEditError(400, `道路 ${way.id} 的端点节点不存在: ${missing.join(', ')}`);
  }
}

/** 创建进程内路网运行时(组装层调用；测试可直接构造绑定)。 */
export function createNetworkRuntime(bindings: NetworkRuntimeBindings): NetworkRuntime {
  return new NetworkRuntime(bindings);
}
