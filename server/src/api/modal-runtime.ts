/**
 * 多模态运行时:按需构建指定交通模态的子图、禁转服务与道路 GeoJSON,并做容量受限缓存。
 *
 * 装载策略(2026-11-04,A 决策,实测数据见 docs/多模态路网设计.md):
 * 采用**方案 A 按需懒加载**。武汉实测单模态完整运行时(拓扑 + 禁转索引 + 禁转表)约占
 * 620 MB 堆,四模态全部常驻约 2.5 GB 堆 / 3.0 GB RSS,启动即占用远超作业四「启动 < 3s」
 * 与 8 GB 笔记本的内存预算,故否决方案 B(启动构建全部四份)。
 * 重运行时按 LRU 淘汰(默认同一时刻只驻留 1 个模态);道路 GeoJSON 序列化结果单独缓存
 * (每模态约 26 MB),使地图切换不必重建图。
 */
import type { ModalWarmupStatus, TransferPoint, TravelMode } from '@gisalgo/shared';
import {
  compressTopology,
  createAdjacencyView,
  type CompressedGraph,
  type CompressionStats,
  type ReadonlyAdjacency,
} from '../graph/index.js';
import {
  getTransferPoints,
  PersistentTurnService,
  type LoadedNetwork,
  type TransferPointData,
} from '../io/index.js';
import {
  buildModalTopology,
  collectCompressionProtectedNodes,
  CompressionWayIndex,
  matchTransferConnections,
  type ModalTopologyResult,
  type NodeAccessReport,
  type TopologyResult,
} from '../topology/index.js';
import { IntersectionIndex } from './intersection-index.js';
import { buildModalRoadFeatures } from './modal-features.js';
import {
  runCompressJob,
  runModalFeaturesJob,
  runModalTopologyJob,
  runTransferLinksJob,
  type JobPriority,
  type WorkerSnapshotInput,
} from './network-jobs.js';
import {
  buildTransferLinks,
  CANDIDATE_RADIUS_METERS,
  type TransferLinkEntry,
} from './transfer-links.js';

/** 服务端支持的交通模态,与 shared 的 TravelMode 取值一致。 */
export const TRAVEL_MODES: readonly TravelMode[] = ['car', 'walk', 'bike', 'bus'];

/** 判断查询参数是否为受支持的模态。 */
export function isTravelMode(value: unknown): value is TravelMode {
  return typeof value === 'string' && (TRAVEL_MODES as readonly string[]).includes(value);
}

/**
 * 单个模态的压缩图视图。
 *
 * 压缩图按 `(mode, 禁转表版本号)` 惰性构建并缓存在 `ModalRuntime` 实例上——
 * 缓存随运行时的 LRU 淘汰一起释放，不会把已被淘汰的模态图钉在内存里。
 */
export interface CompressionView {
  graph: CompressedGraph;
  stats: CompressionStats;
  /** 构建时使用的禁转表版本号；版本变化后下次取图会重建。 */
  turnVersion: number;
  /** 进入保留集的节点数（禁转 via + 换乘端点 + 属性/方向边界等）。 */
  protectedNodeCount: number;
  /** 最近一次构建耗时（毫秒）。 */
  buildMs: number;
}

/**
 * 单个模态的运行时产物。
 *
 * 图与 way→等级表**惰性构建**：只有路径查询才需要（62.8 万节点 / ~100 万边），
 * 转向读写只依赖拓扑与禁转服务，不应白白承担构造成本。
 */
export class ModalRuntime {
  private graphCache: ReadonlyAdjacency | null = null;
  private wayHighwayCache: ReadonlyMap<number, string> | null = null;
  private intersectionIndexCache: IntersectionIndex | null = null;
  private wayNamesCache: ReadonlyMap<number, string> | null = null;
  private wayIndexCache: CompressionWayIndex | null = null;
  private transferProtectedCache: ReadonlySet<number> | null = null;
  private compressedCache: { version: number; view: CompressionView } | null = null;
  private compressedPending: {
    version: number;
    promise: Promise<{ view: CompressionView; fresh: boolean }>;
  } | null = null;

  constructor(
    readonly mode: TravelMode,
    /** 该模态独立构建的拓扑。边 ID 只在本模态内有效，不能跨模态复用。 */
    readonly topology: TopologyResult,
    /** 禁转门面：禁转表 + OSM 导入 + SQLite 持久化。 */
    readonly service: PersistentTurnService,
    /** 准入排除清单（等级 / 权限 / 方向）。 */
    readonly excludedWays: { wayId: number; reason: string }[],
    /**
     * 节点准入诊断（issue #56 的节点权限过滤）。
     *
     * `checked=false` 表示本次构图**没有**传入节点标签表，不等于权限已核验；
     * `excludedNodes` 列出被排除的节点与原因（如闸机需许可、条件准入）。
     */
    readonly nodeAccess: NodeAccessReport,
    /** 转换点数据；用于把换乘端点并入压缩保留集。 */
    readonly transferPoints: TransferPointData,
    private readonly asyncContext?: {
      snapshotKey: () => string;
      snapshotInput: () => WorkerSnapshotInput;
    },
  ) {}

  /** 该模态的只读邻接视图；首次访问才构建（轻量：不预计算边长/出入度/紧凑坐标）。 */
  get graph(): ReadonlyAdjacency {
    if (this.graphCache === null) {
      this.graphCache = createAdjacencyView(this.topology.nodes, this.topology.edges);
    }
    return this.graphCache;
  }

  /** 该模态的 wayId → highway 表，供里程/时间权重查表。 */
  get wayHighway(): ReadonlyMap<number, string> {
    if (this.wayHighwayCache === null) {
      this.wayHighwayCache = new Map(
        [...this.topology.ways].map(([wayId, way]) => [wayId, way.highway]),
      );
    }
    return this.wayHighwayCache;
  }

  /** 该模态的 wayId → 道路名；无名道路不在表中。 */
  get wayNames(): ReadonlyMap<number, string> {
    if (this.wayNamesCache === null) {
      const names = new Map<number, string>();
      for (const [wayId, way] of this.topology.ways) {
        if (way.name !== undefined) names.set(wayId, way.name);
      }
      this.wayNamesCache = names;
    }
    return this.wayNamesCache;
  }

  /** 该模态的路口就近索引；首次访问才构建（issue #43）。 */
  get intersectionIndex(): IntersectionIndex {
    if (this.intersectionIndexCache === null) {
      this.intersectionIndexCache = new IntersectionIndex(this.topology.nodes, this.topology.edges);
    }
    return this.intersectionIndexCache;
  }

  /**
   * 取该模态的压缩图视图（作业三，issue #69）。
   *
   * 缓存键 = 禁转表版本号：禁转保存后版本 +1，下次取图自动重建；只保留一个版本，
   * 缓存挂在实例上，随运行时 LRU 淘汰一起释放。压缩函数本身是纯函数，不缓存不持久化。
   *
   * 换乘端点用 C 的 `matchTransferConnections` 在本模态节点表上匹配：
   * `buildTransferLinks` 需要另一模态的节点表，单模态请求里构造其它模态会触发
   * LRU 抖动与 GB 级内存；匹配结果覆盖该模态全部潜在换乘端点，是连接表端点的
   * **保守超集**（只会多保留节点，不会漏保护）。
   */
  compressedView(): { view: CompressionView; fresh: boolean } {
    const state = this.service.getCompressionState();
    if (this.compressedCache !== null && this.compressedCache.version === state.version) {
      return { view: this.compressedCache.view, fresh: false };
    }
    const startedAt = performance.now();
    const protectedNodes = this.protectedNodesForCompression();
    if (this.wayIndexCache === null) {
      this.wayIndexCache = new CompressionWayIndex(this.topology.ways);
    }
    const graph = compressTopology({
      nodes: this.topology.nodes,
      edges: this.topology.edges,
      protectedNodes,
      wayBoundary: this.wayIndexCache,
    });
    const view: CompressionView = {
      graph,
      stats: graph.stats,
      turnVersion: state.version,
      protectedNodeCount: protectedNodes.size,
      buildMs: Math.round(performance.now() - startedAt),
    };
    this.compressedCache = { version: state.version, view };
    return { view, fresh: true };
  }

  /** 异步构建压缩图视图：计算放在后台 worker，主线程事件循环不被阻塞；同版本并发去重。 */
  compressedViewAsync(): Promise<{ view: CompressionView; fresh: boolean }> {
    const state = this.service.getCompressionState();
    if (this.compressedCache !== null && this.compressedCache.version === state.version) {
      return Promise.resolve({ view: this.compressedCache.view, fresh: false });
    }
    if (this.compressedPending !== null && this.compressedPending.version === state.version) {
      return this.compressedPending.promise;
    }
    if (this.asyncContext === undefined) return Promise.resolve(this.compressedView());

    const protectedNodes = this.protectedNodesForCompression();
    const snapshotKey = this.asyncContext.snapshotKey();
    const task = runCompressJob(
      this.asyncContext.snapshotInput(),
      snapshotKey,
      this.topology.nodes,
      this.topology.edges,
      this.topology.ways,
      protectedNodes,
    ).then(({ graph, protectedNodeCount, buildMs }) => {
      const view: CompressionView = {
        graph,
        stats: graph.stats,
        turnVersion: state.version,
        protectedNodeCount,
        buildMs,
      };
      // 若构建期间禁转已更新，不覆盖更新版本的缓存。
      if (this.service.getCompressionState().version === state.version) {
        this.compressedCache = { version: state.version, view };
      }
      return { view, fresh: true };
    });
    this.compressedPending = { version: state.version, promise: task };
    const cleanup = () => {
      if (this.compressedPending?.promise === task) this.compressedPending = null;
    };
    void task.then(cleanup, cleanup);
    return task;
  }

  private protectedNodesForCompression(): ReadonlySet<number> {
    const state = this.service.getCompressionState();
    // 禁转绕行可能需要在 via 的相邻节点掉头，把 via 的一邻域也纳入保守保留集。
    const viaSet = new Set(state.protectedNodeIds);
    const turnViaNodeIds = new Set(state.protectedNodeIds);
    for (const edge of this.topology.edges) {
      if (viaSet.has(edge.from)) turnViaNodeIds.add(edge.to);
      if (viaSet.has(edge.to)) turnViaNodeIds.add(edge.from);
    }
    return collectCompressionProtectedNodes(this.topology.nodes, {
      turnViaNodeIds,
      transferNodeIds: this.transferProtectedNodes(),
    });
  }

  private transferProtectedNodes(): ReadonlySet<number> {
    if (this.transferProtectedCache !== null) return this.transferProtectedCache;
    const report = matchTransferConnections(
      this.transferPoints,
      { [this.mode]: this.topology.nodes },
      CANDIDATE_RADIUS_METERS[this.mode],
    );
    const nodes = new Set<number>();
    for (const match of report.matches) {
      if (match.mode === this.mode) nodes.add(match.nodeId);
    }
    this.transferProtectedCache = nodes;
    return nodes;
  }
}

export interface ModalRuntimeOptions {
  /** SQLite 快照文件路径;实际数据集按模态区分。 */
  databasePath: string;
  /** 持久化数据集前缀,实际数据集为 `${dataset}:${mode}`。 */
  dataset: string;
  /** 同时驻留的重运行时个数,默认 1;调大可换取模态切换速度,代价是内存线性增长。 */
  capacity?: number;
  /**
   * 运行时构建完成后的回调(用于把节点准入诊断记进服务日志,issue #56)。
   * 缺省则不记录——诊断仍保留在 `ModalRuntime.nodeAccess` 上。
   */
  onRuntimeReady?: (mode: TravelMode, report: NodeAccessReport) => void;
}

/**
 * 多模态运行时的注册表。
 *
 * 派生数据缺少 Sprint2 字段(relations / transferPoints / nodeTags)时不做构建,
 * 由调用方读取 `unavailableReason` 返回 503,其余接口不受影响。
 */
export class ModalRuntimeRegistry {
  private readonly runtimeCache = new Map<TravelMode, ModalRuntime>();
  private readonly features = new Map<TravelMode, string>();
  private readonly transferLinkCache = new Map<string, TransferLinkEntry[]>();
  private readonly capacity: number;
  private readonly pendingRuntimes = new Map<TravelMode, Promise<ModalRuntime>>();
  private readonly pendingFeatures = new Map<TravelMode, Promise<string>>();
  private snapshotSeq = 0;
  private warmupState: ModalWarmupStatus = { phase: 'idle', current: null, completed: [] };
  private prewarmPromise: Promise<void> | null = null;

  constructor(
    private network: LoadedNetwork,
    private readonly options: ModalRuntimeOptions,
  ) {
    this.capacity = Math.max(1, options.capacity ?? 1);
  }

  /**
   * 路网编辑/导入后替换底层输入并清空所有运行时与序列化缓存(作业四,issue #81)。
   *
   * 保持注册表实例身份不变,使已注册的路由与 B 持有的活跃注册表同步看到新路网;
   * 旧模态运行时与压缩图缓存随引用释放,下次访问按新拓扑重建并重新从 SQLite 恢复禁转。
   */
  replace(network: LoadedNetwork): void {
    this.network = network;
    this.snapshotSeq += 1;
    this.runtimeCache.clear();
    this.features.clear();
    this.transferLinkCache.clear();
    this.pendingRuntimes.clear();
    this.pendingFeatures.clear();
    this.warmupState = { phase: 'idle', current: null, completed: [] };
  }

  /** 派生数据是否包含 Sprint2 字段。 */
  get ready(): boolean {
    return this.network.dataWarnings.length === 0;
  }

  /** 不可用时的原因;可用时为 null。 */
  get unavailableReason(): string | null {
    return this.network.dataWarnings[0] ?? null;
  }

  /** 取指定模态的运行时;必要时构建,并按 LRU 淘汰旧模态。 */
  runtime(mode: TravelMode): ModalRuntime {
    const cached = this.runtimeCache.get(mode);
    if (cached !== undefined) {
      this.touchRuntime(mode, cached);
      return cached;
    }
    const built = this.build(mode);
    return this.insertRuntime(mode, built);
  }

  /**
   * 异步取模态运行时：拓扑构建在后台 worker 执行，主线程不被秒级构图阻塞；
   * 同一模态并发请求共享同一个进行中的 Promise。
   */
  async runtimeAsync(mode: TravelMode, retriesLeft = 2, priority: JobPriority = 'normal'): Promise<ModalRuntime> {
    if (!this.ready) throw new Error(this.unavailableReason ?? '派生数据缺少 Sprint2 字段');
    const cached = this.runtimeCache.get(mode);
    if (cached !== undefined) {
      this.touchRuntime(mode, cached);
      return cached;
    }
    const pending = this.pendingRuntimes.get(mode);
    if (pending !== undefined) return pending;

    const key = this.snapshotKey();
    const task = runModalTopologyJob(this.snapshotInput(), key, mode, priority).then((built) => {
      // 构建期间若路网被编辑替换，丢弃过期拓扑并按新代次重试。
      if (this.snapshotKey() !== key) {
        if (retriesLeft <= 0) throw new Error('路网在模态构建期间发生变更，请重试');
        return this.runtimeAsync(mode, retriesLeft - 1, priority);
      }
      if (this.runtimeCache.has(mode)) return this.runtime(mode);
      const runtime = this.makeRuntime(mode, built);
      return this.insertRuntime(mode, runtime);
    });
    this.pendingRuntimes.set(mode, task);
    const cleanup = () => {
      if (this.pendingRuntimes.get(mode) === task) this.pendingRuntimes.delete(mode);
    };
    void task.then(cleanup, cleanup);
    return task;
  }

  /**
   * 已初始化(驻留在缓存中)的模态运行时;未初始化返回 undefined。
   * 供导出稳定禁转快照等场景只读取已加载模式,避免为了导出触发全部模态构图。
   */
  cachedRuntime(mode: TravelMode): ModalRuntime | undefined {
    return this.runtimeCache.get(mode);
  }

  /**
   * 取一组模态的运行时(跨模态路径需要**同时**持有多个模态的图)。
   *
   * @param modes 需要的模态序列,按给定顺序返回。
   * @returns 各模态的运行时,顺序与入参一致。
   * @remarks LRU 容量默认为 1,构建后一个模态会把先前的挤出缓存;本方法返回的引用
   * 仍然有效(图已挂在运行时对象上),但**内存峰值是同时存在两套运行时**
   * (武汉实测 car + walk 约 2.3 GB 堆),这是跨模态查询的已知代价。
   * 每次调用只构建一次,不重复构图。
   */
  runtimes(modes: readonly TravelMode[]): ModalRuntime[] {
    return modes.map((mode) => this.runtime(mode));
  }

  /**
   * 指定模态的道路 GeoJSON(已序列化)。
   *
   * 与运行时缓存彼此独立:四个模态的序列化结果可同时保留(合计约 104 MB),
   * 地图切换不必重建图。运行时已缓存该模态时直接复用其拓扑,否则临时构建一次。
   */
  featuresJson(mode: TravelMode): string {
    const cached = this.features.get(mode);
    if (cached !== undefined) return cached;
    const runtime = this.runtimeCache.get(mode);
    const topology = runtime !== undefined ? runtime.topology : this.buildModalTopology(mode);
    const json = JSON.stringify(buildModalRoadFeatures(this.network.ways, this.network.nodes, topology));
    this.features.set(mode, json);
    return json;
  }

  /** 异步取模态道路 GeoJSON：未缓存时在后台 worker 构图并序列化，结果缓存于 `features`。 */
  async featuresJsonAsync(mode: TravelMode, retriesLeft = 2, priority: JobPriority = 'normal'): Promise<string> {
    const cached = this.features.get(mode);
    if (cached !== undefined) return cached;
    if (!this.ready) throw new Error(this.unavailableReason ?? '派生数据缺少 Sprint2 字段');
    const pending = this.pendingFeatures.get(mode);
    if (pending !== undefined) return pending;

    const key = this.snapshotKey();
    const task = runModalFeaturesJob(this.snapshotInput(), key, mode, priority).then((json) => {
      if (this.snapshotKey() !== key) {
        if (retriesLeft <= 0) throw new Error('路网在路网图序列化期间发生变更，请重试');
        return this.featuresJsonAsync(mode, retriesLeft - 1, priority);
      }
      this.features.set(mode, json);
      return json;
    });
    this.pendingFeatures.set(mode, task);
    const cleanup = () => {
      if (this.pendingFeatures.get(mode) === task) this.pendingFeatures.delete(mode);
    };
    void task.then(cleanup, cleanup);
    return task;
  }

  /** 后台预热状态（供 GET /api/modal-status 查询与前端进度条显示）。 */
  getStatus(): ModalWarmupStatus {
    return {
      ...this.warmupState,
      completed: [...this.warmupState.completed],
    };
  }

  /**
   * 启动后后台预热：先串行生成四个模态的道路 GeoJSON（缓存字符串独立于运行时 LRU，不占模态名额），
   * 再预热默认 `car` 运行时与常用 `car,walk` 换乘连接表。单步失败不中断后续步骤，只记入 message。
   */
  prewarm(): Promise<void> {
    if (this.prewarmPromise !== null) return this.prewarmPromise;
    if (!this.ready) {
      this.warmupState = {
        phase: 'error',
        current: null,
        completed: [],
        message: this.unavailableReason ?? '派生数据缺少 Sprint2 字段',
      };
      return Promise.resolve();
    }
    const labels: Record<TravelMode, string> = {
      car: '汽车',
      walk: '步行',
      bike: '自行车',
      bus: '公交',
    };
    this.warmupState = { phase: 'warming', current: '预热四模态路网图…', completed: [] };
    const errors: string[] = [];
    const key = this.snapshotKey();
    this.prewarmPromise = (async () => {
      for (const mode of TRAVEL_MODES) {
        const label = `${labels[mode]}路网图`;
        this.warmupState = { ...this.getStatus(), phase: 'warming', current: `正在预热：${label}` };
        try {
          await this.featuresJsonAsync(mode, 2, 'low');
          this.warmupState.completed.push(label);
        } catch (error) {
          errors.push(`${label}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      this.warmupState = { ...this.getStatus(), phase: 'warming', current: '正在预热：汽车路径图' };
      try {
        await this.runtimeAsync('car', 2, 'low');
        this.warmupState.completed.push('汽车路径图');
      } catch (error) {
        errors.push(`汽车路径图: ${error instanceof Error ? error.message : String(error)}`);
      }
      try {
        const linkKey = [...(['car', 'walk'] as const)].sort().join(',');
        if (!this.transferLinkCache.has(linkKey) && this.snapshotKey() === key) {
          this.warmupState = { ...this.getStatus(), phase: 'warming', current: '正在预热：换乘连接表' };
          const links = await runTransferLinksJob(
            this.snapshotInput(),
            key,
            this.network.transferPoints,
            ['car', 'walk'],
            {},
            'low',
          );
          if (this.snapshotKey() === key) this.transferLinkCache.set(linkKey, links);
          this.warmupState.completed.push('换乘连接表');
        }
      } catch (error) {
        errors.push(`换乘连接表: ${error instanceof Error ? error.message : String(error)}`);
      }
      this.warmupState = {
        phase: 'ready',
        current: null,
        completed: this.warmupState.completed,
        ...(errors.length > 0 ? { message: errors.join('；') } : {}),
      };
    })();
    return this.prewarmPromise;
  }

  /** 转换点(按模态筛选);直接来自派生文件,不依赖模态图。 */
  transferPoints(mode?: TravelMode): TransferPoint[] {
    return getTransferPoints(this.network.transferPoints, mode);
  }

  /**
   * 取指定模态集合的换乘连接表(issue #34),按模态集合缓存。
   *
   * @param modes 参与换乘的模态(通常 2 个,如 car + walk)。
   * @param tables 各模态的节点表;调用方应传入**本次已构建好的**运行时节点表,
   *   避免本方法再次向 LRU 要运行时而触发重复构图(LRU 容量为 1 时会来回淘汰)。
   * @returns 换乘连接;同一模态集合只计算一次,后续直接命中缓存。
   * @remarks 连接表只依赖各模态的**节点表**(OSM 节点 id 与坐标),不依赖边,
   * 故即使某个模态的运行时被 LRU 淘汰,已缓存的连接表仍然有效。
   * 实测武汉全量四模态构建约 4 s,故缓存是必要的。
   */
  transferLinks(
    modes: readonly TravelMode[],
    tables: Partial<Record<TravelMode, ReadonlyMap<number, readonly [number, number]>>>,
  ): TransferLinkEntry[] {
    const key = [...new Set(modes)].sort().join(',');
    const cached = this.transferLinkCache.get(key);
    if (cached !== undefined) return cached;
    const links = buildTransferLinks(this.network.transferPoints, tables);
    this.transferLinkCache.set(key, links);
    return links;
  }

  /**
   * 构建该模态的拓扑。
   *
   * 传入 `network.nodeTags`,让 C 的节点准入规则（闸机/护栏/条件准入等,issue #56）
   * 真正在网页端生效——否则网页仍是"未检查权限"的旧图,而 CLI 的 turn-runtime 已经过滤过，
   * 两端口径会不一致。
   */
  private buildModalTopology(mode: TravelMode): TopologyResult {
    if (!this.ready) throw new Error(this.unavailableReason ?? '派生数据缺少 Sprint2 字段');
    return buildModalTopology(
      this.network.nodes,
      this.network.ways,
      mode,
      this.network.nodeTags,
    ).topology;
  }

  private build(mode: TravelMode): ModalRuntime {
    if (!this.ready) throw new Error(this.unavailableReason ?? '派生数据缺少 Sprint2 字段');
    const modal = buildModalTopology(
      this.network.nodes,
      this.network.ways,
      mode,
      this.network.nodeTags,
    );
    return this.makeRuntime(mode, modal);
  }

  private makeRuntime(mode: TravelMode, modal: ModalTopologyResult): ModalRuntime {
    const service = new PersistentTurnService(modal.topology, {
      databasePath: this.options.databasePath,
      dataset: `${this.options.dataset}:${mode}`,
      mode,
      relations: this.network.relations,
    });
    this.options.onRuntimeReady?.(mode, modal.nodeAccess);
    return new ModalRuntime(
      mode,
      modal.topology,
      service,
      modal.excludedWays,
      modal.nodeAccess,
      this.network.transferPoints,
      { snapshotKey: () => this.snapshotKey(), snapshotInput: () => this.snapshotInput() },
    );
  }

  private touchRuntime(mode: TravelMode, runtime: ModalRuntime): void {
    this.runtimeCache.delete(mode);
    this.runtimeCache.set(mode, runtime);
  }

  private insertRuntime(mode: TravelMode, runtime: ModalRuntime): ModalRuntime {
    if (this.runtimeCache.has(mode)) return this.runtime(mode);
    this.runtimeCache.set(mode, runtime);
    while (this.runtimeCache.size > this.capacity) {
      const oldest = this.runtimeCache.keys().next();
      if (oldest.done === true) break;
      this.runtimeCache.delete(oldest.value);
    }
    return runtime;
  }

  private snapshotKey(): string {
    return `gen:${this.snapshotSeq}`;
  }

  private snapshotInput(): WorkerSnapshotInput {
    return {
      nodes: this.network.nodes,
      ways: this.network.ways,
      nodeTags: this.network.nodeTags,
    };
  }
}

/** 创建多模态运行时注册表;跨模块只经本工厂获取,不直接 new。 */
export function createModalRuntimeRegistry(
  network: LoadedNetwork,
  options: ModalRuntimeOptions,
): ModalRuntimeRegistry {
  return new ModalRuntimeRegistry(network, options);
}

let activeRegistry: ModalRuntimeRegistry | null = null;
/**
 * 记录进程内唯一的多模态运行时。
 *
 * B 的路径搜索(issue #28)必须与 REST 层共用同一份禁转服务:编辑器保存的禁转
 * 立即改变路径结果,若各自持有实例则内存态会分叉(磁盘一致、内存不一致)。
 */
export function setActiveModalRuntimeRegistry(registry: ModalRuntimeRegistry): void {
  activeRegistry = registry;
}

/** 取进程内已初始化的多模态运行时;未初始化时抛错。 */
export function getActiveModalRuntimeRegistry(): ModalRuntimeRegistry {
  if (activeRegistry === null) throw new Error('多模态运行时尚未初始化');
  return activeRegistry;
}
