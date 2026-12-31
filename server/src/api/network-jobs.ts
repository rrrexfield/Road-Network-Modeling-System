import type { WayProperties, TopologyStats } from '@gisalgo/shared';
import type { TravelMode } from '@gisalgo/shared';
import { Worker } from 'node:worker_threads';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import {
  rebuildNetworkTopology,
  type LoadedNetwork,
  type LoadedWay,
  type NetworkDocument,
} from '../io/index.js';
import {
  Graph,
  CompressedGraph,
  computeTopologyStats,
  compressTopology,
  type GraphTransferData,
} from '../graph/index.js';
import {
  buildModalTopology,
  CompressionWayIndex,
  type ModalTopologyResult,
} from '../topology/index.js';
import { buildModalRoadFeatures } from './modal-features.js';
import {
  buildTransferLinks,
  type ModalNodeTables,
  type TransferLinkEntry,
} from './transfer-links.js';
import type { TransferPointData } from '../io/index.js';

/** 发送给 worker 的输入快照；同一 snapshotKey 只在首条任务中携带，worker 侧缓存。 */
export interface WorkerSnapshotInput {
  nodes: Map<number, [number, number]>;
  ways: LoadedWay[];
  nodeTags?: Map<number, { k: string; v: string }[]>;
}

/** 压缩任务的紧凑边表：TypedArray 可零拷贝 transfer，避免逐边克隆上百万个对象。 */
export interface CompactModalEdges {
  nodes: Map<number, [number, number]>;
  ids: Float64Array;
  from: Float64Array;
  to: Float64Array;
  wayIds: Float64Array;
}

export interface RebuildWorkerResult {
  meta: LoadedNetwork['meta'];
  geojsonJson: string;
  graphTransfer: GraphTransferData;
  topologyStats: TopologyStats;
  topologyCoords: { ids: Float64Array; lats: Float64Array; lons: Float64Array };
}

export type JobPriority = 'normal' | 'low';

/** 主线程重建后的统一结果（worker 与同步兜底同形）。 */
export interface RebuiltGraphBundle {
  loaded: LoadedNetwork;
  graph: Graph;
  topologyStats: TopologyStats;
  topologyNodes: Map<number, [number, number]>;
  wayProps: Map<number, WayProperties>;
}

export type WorkerJobPayload =
  | { kind: 'rebuild'; document: NetworkDocument }
  | {
      kind: 'modal-topology';
      snapshotKey: string;
      input?: WorkerSnapshotInput;
      mode: TravelMode;
    }
  | {
      kind: 'modal-features';
      snapshotKey: string;
      input?: WorkerSnapshotInput;
      mode: TravelMode;
    }
  | {
      kind: 'compress';
      snapshotKey: string;
      input?: WorkerSnapshotInput;
      edges: CompactModalEdges;
      ways: Map<number, WayProperties>;
      protectedNodes: number[];
    }
  | {
      kind: 'transfer-links';
      snapshotKey: string;
      input?: WorkerSnapshotInput;
      transferPoints: TransferPointData;
      modes: TravelMode[];
    };

interface WorkerResponse {
  id: number;
  ok: boolean;
  result?: unknown;
  error?: string;
}

/** worker 基础设施不可用（崩溃/无法启动），调用方应回退主线程同步执行。 */
export class WorkerInfrastructureError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WorkerInfrastructureError';
  }
}

let workerInstance: Worker | null = null;
let workerFailed = false;
let nextJobId = 1;
const normalQueue: QueuedJob[] = [];
const lowQueue: QueuedJob[] = [];
let activeJob: QueuedJob | null = null;
const sentSnapshots = new Set<string>();
const terminatingWorkers = new WeakSet<Worker>();

function getWorker(): Worker {
  if (workerFailed) throw new WorkerInfrastructureError('后台 worker 已停用');
  if (workerInstance !== null) return workerInstance;
  try {
    // 用 createRequire 解析 tsx loader（包默认导出即 dist/loader.mjs），兼容 Vitest 的模块运行器与 tsx watch。
    const loaderUrl = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
    const created = new Worker(new URL('./network-worker.ts', import.meta.url), {
      execArgv: ['--import', loaderUrl],
    });
    created.unref();
    created.on('message', (message: WorkerResponse) => {
      const current = activeJob;
      if (current === null || current.id !== message.id) return;
      activeJob = null;
      if (message.ok) current.resolve(message.result);
      else if (message.error !== undefined && message.error.startsWith('WORKER_INFRA:')) {
        current.reject(new WorkerInfrastructureError(message.error));
      } else current.reject(new Error(message.error ?? '后台任务失败'));
      pumpQueue();
    });
    created.on('error', (error) => failWorkerJobs(`后台 worker 异常: ${error.message}`));
    created.on('exit', (code) => {
      if (terminatingWorkers.has(created)) return;
      if (code !== 0) failWorkerJobs(`后台 worker 退出（code=${code}）`);
      else if (
        workerInstance === created &&
        (activeJob !== null || normalQueue.length > 0 || lowQueue.length > 0)
      ) {
        failWorkerJobs('后台 worker 意外退出');
      }
    });
    workerInstance = created;
    sentSnapshots.clear();
    return created;
  } catch (error) {
    workerFailed = true;
    throw new WorkerInfrastructureError(
      `无法启动后台 worker: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

interface QueuedJob {
  id: number;
  job: WorkerJobPayload;
  transfer: ArrayBuffer[];
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

function drainAllQueues(error: Error): void {
  const all = [
    ...(activeJob !== null ? [activeJob] : []),
    ...normalQueue.splice(0),
    ...lowQueue.splice(0),
  ];
  activeJob = null;
  for (const q of all) q.reject(error);
}

function failWorkerJobs(reason: string): void {
  workerFailed = true;
  workerInstance = null;
  sentSnapshots.clear();
  drainAllQueues(new WorkerInfrastructureError(reason));
}

function pumpQueue(): void {
  if (activeJob !== null || workerFailed) return;
  const next = normalQueue.shift() ?? lowQueue.shift();
  if (next === undefined) return;
  activeJob = next;
  try {
    const worker = getWorker();
    worker.postMessage({ id: next.id, job: next.job }, next.transfer);
  } catch (error) {
    activeJob = null;
    next.reject(
      new WorkerInfrastructureError(
        `发送后台任务失败: ${error instanceof Error ? error.message : String(error)}`,
      ),
    );
    pumpQueue();
  }
}

/**
 * 客户端单在途队列：同一时刻只向 worker 投递一个重型任务（限制峰值内存），
 * 普通交互任务优先于预热任务（`priority = 'low'`），预热只在无交互任务排队时执行。
 */
function postJob(
  job: WorkerJobPayload,
  transfer?: ArrayBuffer[],
  priority: JobPriority = 'normal',
): Promise<unknown> {
  try {
    getWorker();
  } catch (error) {
    return Promise.reject(
      error instanceof WorkerInfrastructureError
        ? error
        : new WorkerInfrastructureError(String(error)),
    );
  }
  return new Promise((resolve, reject) => {
    const entry: QueuedJob = { id: nextJobId++, job, transfer: transfer ?? [], resolve, reject };
    if (priority === 'low') lowQueue.push(entry);
    else normalQueue.push(entry);
    pumpQueue();
  });
}

/** 测试用：关闭 worker，释放后台线程（不影响后续再次按需启动）。 */
export async function closeNetworkJobsWorker(): Promise<void> {
  const worker = workerInstance;
  workerInstance = null;
  workerFailed = false;
  sentSnapshots.clear();
  drainAllQueues(new WorkerInfrastructureError('后台 worker 已手动关闭'));
  if (worker !== null) {
    terminatingWorkers.add(worker);
    await worker.terminate();
  }
}

/** 重置 worker 可用标记（测试注入失败兜底场景后恢复用）。 */
export function resetNetworkJobsForTest(): void {
  drainAllQueues(new WorkerInfrastructureError('后台 worker 已重置'));
  workerFailed = false;
  workerInstance = null;
  sentSnapshots.clear();
}

function snapshotEnvelope(input: WorkerSnapshotInput, snapshotKey: string) {
  const cached = sentSnapshots.has(snapshotKey);
  sentSnapshots.add(snapshotKey);
  return cached ? { snapshotKey } : { snapshotKey, input };
}

function toCompactEdges(edges: readonly { id: number; from: number; to: number; wayId: number }[], nodes: Map<number, [number, number]>): CompactModalEdges {
  const ids = new Float64Array(edges.length);
  const from = new Float64Array(edges.length);
  const to = new Float64Array(edges.length);
  const wayIds = new Float64Array(edges.length);
  for (let i = 0; i < edges.length; i++) {
    const e = edges[i]!;
    ids[i] = e.id;
    from[i] = e.from;
    to[i] = e.to;
    wayIds[i] = e.wayId;
  }
  return { nodes, ids, from, to, wayIds };
}

/**
 * 在后台 worker 中执行全量重建（拓扑 + Graph + 拓扑统计），失败回退主线程同步执行。
 * 领域错误（worker 正常回复的错误消息）原样抛出，不重复执行。
 */
/** worker 回来的 Float64 坐标三元组 → Map（保持双精度，供 statsInput 使用）。 */
function buildTopologyNodesFromCoords(c: {
  ids: Float64Array;
  lats: Float64Array;
  lons: Float64Array;
}): Map<number, [number, number]> {
  const map = new Map<number, [number, number]>();
  for (let i = 0; i < c.ids.length; i++) map.set(c.ids[i]!, [c.lats[i]!, c.lons[i]!]);
  return map;
}

/** 测试用：当前是否有可用 worker（用于断言测试确实覆盖了 worker 路径而非主线程兜底）。 */
export function isNetworkJobsWorkerActiveForTest(): boolean {
  return workerInstance !== null && !workerFailed;
}

/** 从主线程已有的 document 与 worker 回来的图组装统一 bundle（避免跨线程重复搬运大 Map）。 */
function assembleBundle(
  graph: Graph,
  topologyStats: TopologyStats,
  document: NetworkDocument,
  meta: LoadedNetwork['meta'],
  geojson: LoadedNetwork['geojson'],
  topologyNodes: Map<number, [number, number]>,
): RebuiltGraphBundle {
  const wayProps = new Map<number, WayProperties>();
  for (const way of document.ways) {
    if (!Number.isSafeInteger(way.id) || wayProps.has(way.id)) continue;
    const properties: WayProperties = { id: way.id, highway: way.highway, tags: { ...way.tags } };
    if (way.name !== undefined) properties.name = way.name;
    wayProps.set(way.id, properties);
  }
  const loaded: LoadedNetwork = {
    ...document,
    meta,
    geojson,
    transferPoints: document.transferPoints ?? { points: [], sources: [], issues: [] },
    dataWarnings: document.dataWarnings ?? [],
  };
  return { loaded, graph, topologyStats, topologyNodes, wayProps };
}

export async function runRebuildJob(document: NetworkDocument): Promise<RebuiltGraphBundle> {
  try {
    const result = (await postJob({ kind: 'rebuild', document })) as RebuildWorkerResult;
    return assembleBundle(
      Graph.fromTransfer(result.graphTransfer),
      result.topologyStats,
      document,
      result.meta,
      JSON.parse(result.geojsonJson) as LoadedNetwork['geojson'],
      buildTopologyNodesFromCoords(result.topologyCoords),
    );
  } catch (error) {
    if (!(error instanceof WorkerInfrastructureError)) throw error;
    const rebuilt = rebuildNetworkTopology(document);
    const graph = new Graph(rebuilt.base.nodes, rebuilt.base.edges);
    return assembleBundle(
      graph,
      computeTopologyStats(graph),
      document,
      rebuilt.loaded.meta,
      rebuilt.loaded.geojson,
      rebuilt.base.nodes,
    );
  }
}

export async function runModalTopologyJob(
  input: WorkerSnapshotInput,
  snapshotKey: string,
  mode: TravelMode,
  priority: JobPriority = 'normal',
): Promise<ModalTopologyResult> {
  try {
    return (await postJob(
      {
        kind: 'modal-topology',
        mode,
        ...snapshotEnvelope(input, snapshotKey),
      },
      undefined,
      priority,
    )) as ModalTopologyResult;
  } catch (error) {
    if (!(error instanceof WorkerInfrastructureError)) throw error;
    return buildModalTopology(input.nodes, input.ways, mode, input.nodeTags);
  }
}

export async function runModalFeaturesJob(
  input: WorkerSnapshotInput,
  snapshotKey: string,
  mode: TravelMode,
  priority: JobPriority = 'normal',
): Promise<string> {
  try {
    return (await postJob(
      {
        kind: 'modal-features',
        mode,
        ...snapshotEnvelope(input, snapshotKey),
      },
      undefined,
      priority,
    )) as string;
  } catch (error) {
    if (!(error instanceof WorkerInfrastructureError)) throw error;
    const built = buildModalTopology(input.nodes, input.ways, mode, input.nodeTags);
    return JSON.stringify(buildModalRoadFeatures(input.ways, input.nodes, built.topology));
  }
}

export async function runCompressJob(
  input: WorkerSnapshotInput,
  snapshotKey: string,
  nodes: Map<number, [number, number]>,
  edges: readonly { id: number; from: number; to: number; wayId: number }[],
  ways: Map<number, WayProperties>,
  protectedNodes: ReadonlySet<number>,
): Promise<{ graph: CompressedGraph; protectedNodeCount: number; buildMs: number }> {
  const startedAt = performance.now();
  const wayIndex = () => new CompressionWayIndex(ways);
  try {
    const compact = toCompactEdges(edges, nodes);
    const transfer = [compact.ids.buffer, compact.from.buffer, compact.to.buffer, compact.wayIds.buffer];
    const raw = (await postJob(
      {
        kind: 'compress',
        ...snapshotEnvelope(input, snapshotKey),
        edges: compact,
        ways,
        protectedNodes: [...protectedNodes],
      },
      transfer as ArrayBuffer[],
    )) as {
      keptNodes: [number, [number, number]][];
      compressedEdges: ConstructorParameters<typeof CompressedGraph>[1];
      stats: ConstructorParameters<typeof CompressedGraph>[3];
      protectedNodeCount: number;
      buildMs: number;
    };
    const originalEdges = new Map(edges.map((e) => [e.id, e]));
    return {
      graph: new CompressedGraph(new Map(raw.keptNodes), raw.compressedEdges, originalEdges, raw.stats),
      protectedNodeCount: raw.protectedNodeCount,
      buildMs: raw.buildMs,
    };
  } catch (error) {
    if (!(error instanceof WorkerInfrastructureError)) throw error;
    const built = compressTopology({
      nodes,
      edges: edges as never,
      protectedNodes,
      wayBoundary: wayIndex(),
    });
    return {
      graph: built,
      protectedNodeCount: protectedNodes.size,
      buildMs: Math.round(performance.now() - startedAt),
    };
  }
}

export async function runTransferLinksJob(
  input: WorkerSnapshotInput,
  snapshotKey: string,
  transferPoints: TransferPointData,
  modes: TravelMode[],
  fallbackTables: ModalNodeTables,
  priority: JobPriority = 'normal',
): Promise<TransferLinkEntry[]> {
  try {
    return (await postJob(
      {
        kind: 'transfer-links',
        ...snapshotEnvelope(input, snapshotKey),
        transferPoints,
        modes,
      },
      undefined,
      priority,
    )) as TransferLinkEntry[];
  } catch (error) {
    if (!(error instanceof WorkerInfrastructureError)) throw error;
    return buildTransferLinks(transferPoints, fallbackTables);
  }
}
