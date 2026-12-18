import type { NetworkEditResponse, NodeUpsertRequest, TopologyStats, WayUpsertRequest } from '@gisalgo/shared';
import { Graph, computeTopologyStats } from '../graph/index.js';
import {
  fromLoadedNetwork,
  rebuildNetworkTopology,
  type LoadedNetwork,
  type NetworkDocument,
} from '../io/index.js';
import type { StatsInput } from '../weights/index.js';
import { TRAVEL_MODES, type ModalRuntimeRegistry } from './modal-runtime.js';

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

/**
 * 进程内路网运行时(作业四 issue #81)。
 *
 * 维护当前 `NetworkDocument` 与 generation，负责编辑/导入后的全量重建与原子替换：
 * 先完成 `rebuildNetworkTopology`、`Graph` 与拓扑统计构建，成功后再替换共享对象，
 * 清空 `ModalRuntimeRegistry` 缓存并递增 generation；失败时保持旧路网不变。
 */
export class NetworkRuntime {
  private currentDocument: NetworkDocument;
  private generationValue = 0;
  private topologyStatsValue: TopologyStats;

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
   * 用新的完整文档全量重建并替换运行时。
   *
   * @throws 重建失败时抛出，当前内存状态与 generation 保持不变。
   */
  applyDocument(document: NetworkDocument): NetworkEditResponse {
    const rebuilt = rebuildNetworkTopology(document);
    const loaded = rebuilt.loaded;
    const topology = rebuilt.base;
    const graph = new Graph(topology.nodes, topology.edges);
    const topologyStats = computeTopologyStats(graph);
    const wayHighway = new Map([...topology.ways].map(([wayId, way]) => [wayId, way.highway]));

    // 所有构建已成功；以下为同步替换，不再有可失败步骤。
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
      statsInput.nodes = topology.nodes;
      statsInput.edges = topology.edges;
      statsInput.wayHighway = wayHighway;
      statsInput.ways = topology.ways;
      statsInput.edgeLength = (edge) => graph.edgeLength(edge.id);
    }

    const counts = this.bindings.counts;
    counts.nodeCount = graph.nodeCount;
    counts.edgeCount = graph.edgeCount;
    counts.wayCount = topology.ways.size;

    this.topologyStatsValue = topologyStats;
    this.currentDocument = {
      nodes: loaded.nodes,
      ways: loaded.ways,
      nodeTags: loaded.nodeTags,
      relations: loaded.relations,
      transferPoints: loaded.transferPoints,
      dataWarnings: loaded.dataWarnings,
      ...(document.turns === undefined ? {} : { turns: document.turns }),
    };
    this.generationValue += 1;
    return this.summary();
  }

  /** 创建/更新节点；坐标为 WGS84 经纬度。 */
  upsertNode(nodeId: number, input: NodeUpsertRequest): NetworkEditResponse {
    const document = this.cloneDocument();
    document.nodes.set(nodeId, [input.lat, input.lon]);
    if (input.tags !== undefined) {
      if (input.tags.length === 0) document.nodeTags.delete(nodeId);
      else document.nodeTags.set(nodeId, input.tags.map(({ k, v }) => ({ k, v })));
    }
    return this.applyDocument(document);
  }

  /** 删除节点；仍被任何道路引用时返回 409，避免产生悬空引用。 */
  deleteNode(nodeId: number): NetworkEditResponse {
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
    return this.applyDocument(document);
  }

  /** 创建/更新道路；全部 nds 节点必须已存在。 */
  upsertWay(wayId: number, input: WayUpsertRequest): NetworkEditResponse {
    const missing = [...new Set(input.nds.filter((id) => !this.currentDocument.nodes.has(id)))];
    if (missing.length > 0) {
      throw new NetworkEditError(400, `道路端点节点不存在: ${missing.join(', ')}`);
    }
    const document = this.cloneDocument();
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
    return this.applyDocument(document);
  }

  /** 删除道路；不存在返回 404。 */
  deleteWay(wayId: number): NetworkEditResponse {
    const index = this.currentDocument.ways.findIndex((way) => way.id === wayId);
    if (index < 0) throw new NetworkEditError(404, `道路不存在: ${wayId}`);
    const document = this.cloneDocument();
    document.ways.splice(index, 1);
    return this.applyDocument(document);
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

/** 创建进程内路网运行时(组装层调用；测试可直接构造绑定)。 */
export function createNetworkRuntime(bindings: NetworkRuntimeBindings): NetworkRuntime {
  return new NetworkRuntime(bindings);
}
