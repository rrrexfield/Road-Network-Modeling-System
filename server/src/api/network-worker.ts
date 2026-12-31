import { parentPort as port } from 'node:worker_threads';
import type { RoadEdge, TravelMode } from '@gisalgo/shared';
import { rebuildNetworkTopology } from '../io/index.js';
import { Graph, computeTopologyStats, compressTopology, type CompressedEdge, type CompressionStats } from '../graph/index.js';
import { buildModalTopology, CompressionWayIndex } from '../topology/index.js';
import type { TransferLinkEntry, ModalNodeTables } from './transfer-links.js';
import { buildTransferLinks } from './transfer-links.js';
import { buildModalRoadFeatures } from './modal-features.js';
import type { WorkerJobPayload, WorkerSnapshotInput } from './network-jobs.js';

interface IncomingMessage {
  id: number;
  job: WorkerJobPayload;
}

let cachedSnapshotKey: string | null = null;
let cachedInput: WorkerSnapshotInput | null = null;
const modalNodesCache = new Map<TravelMode, Map<number, [number, number]>>();

function resolveInput(job: WorkerJobPayload & { snapshotKey: string; input?: WorkerSnapshotInput }): WorkerSnapshotInput {
  if (job.snapshotKey !== cachedSnapshotKey) {
    modalNodesCache.clear();
  }
  if (job.input !== undefined) {
    cachedSnapshotKey = job.snapshotKey;
    cachedInput = job.input;
  }
  if (cachedInput === null || cachedSnapshotKey !== job.snapshotKey) {
    throw new Error('WORKER_INFRA: worker 内缺少对应代次的路网输入快照');
  }
  return cachedInput;
}

function getModalNodes(input: WorkerSnapshotInput, mode: TravelMode): Map<number, [number, number]> {
  const cached = modalNodesCache.get(mode);
  if (cached !== undefined) return cached;
  const built = buildModalTopology(input.nodes, input.ways, mode, input.nodeTags);
  const nodes = new Map(built.topology.nodes);
  // 仅换乘连接任务按需缓存，且最多保留 4 个模态，避免常驻多份大地图拖垮 GC。
  modalNodesCache.set(mode, nodes);
  if (modalNodesCache.size > 4) {
    const oldest = modalNodesCache.keys().next().value;
    if (oldest !== undefined) modalNodesCache.delete(oldest);
  }
  return nodes;
}

function buildCompactEdges(nodes: Map<number, [number, number]>, compact: { ids: Float64Array; from: Float64Array; to: Float64Array; wayIds: Float64Array }) {
  const edges: RoadEdge[] = new Array(compact.ids.length);
  for (let i = 0; i < edges.length; i++) {
    edges[i] = {
      id: compact.ids[i]!,
      from: compact.from[i]!,
      to: compact.to[i]!,
      wayId: compact.wayIds[i]!,
    };
  }
  return edges;
}

if (port === null) throw new Error('network-worker 必须在 worker_threads 中运行');
const portTarget = port;

portTarget.on('message', (message: IncomingMessage) => {
  const { id, job } = message;
  try {
    if (job.kind === 'rebuild') {
      // 先释放 worker 内旧快照输入与模态节点缓存，降低重建峰值堆与 GC 抖动。
      cachedSnapshotKey = null;
      cachedInput = null;
      modalNodesCache.clear();
      const rebuilt = rebuildNetworkTopology(job.document);
      const graph = new Graph(rebuilt.base.nodes, rebuilt.base.edges);
      const graphTransfer = graph.toTransfer();
      // statsInput 需要双精度坐标（Graph 内部为 Float32），用 Float64Array 二进制无损回传。
      const topoIds = new Float64Array(rebuilt.base.nodes.size);
      const topoLats = new Float64Array(rebuilt.base.nodes.size);
      const topoLons = new Float64Array(rebuilt.base.nodes.size);
      let ti = 0;
      for (const [id, pos] of rebuilt.base.nodes) {
        topoIds[ti] = id;
        topoLats[ti] = pos[0];
        topoLons[ti] = pos[1];
        ti++;
      }
      const transfer: ArrayBuffer[] = [
        topoIds.buffer as ArrayBuffer,
        topoLats.buffer as ArrayBuffer,
        topoLons.buffer as ArrayBuffer,
        graphTransfer.nodeIds.buffer as ArrayBuffer,
        graphTransfer.lat.buffer as ArrayBuffer,
        graphTransfer.lon.buffer as ArrayBuffer,
        graphTransfer.edgeIds.buffer as ArrayBuffer,
        graphTransfer.edgeFrom.buffer as ArrayBuffer,
        graphTransfer.edgeTo.buffer as ArrayBuffer,
        graphTransfer.edgeWayIds.buffer as ArrayBuffer,
        graphTransfer.edgeLen.buffer as ArrayBuffer,
      ];
      // 只回传主线程没有或需重算的部分：meta + GeoJSON JSON 字符串 + 图 TypedArray；
      // nodes/ways/nodeTags 主线程的 document 已有，不再重复序列化回去。
      portTarget.postMessage(
        {
          id,
          ok: true,
          result: {
            meta: rebuilt.loaded.meta,
            geojsonJson: JSON.stringify(rebuilt.loaded.geojson),
            graphTransfer,
            topologyStats: computeTopologyStats(graph),
            topologyCoords: { ids: topoIds, lats: topoLats, lons: topoLons },
          },
        },
        transfer,
      );
      return;
    }
    if (job.kind === 'modal-topology') {
      const input = resolveInput(job);
      const built = buildModalTopology(input.nodes, input.ways, job.mode, input.nodeTags);
      portTarget.postMessage({ id, ok: true, result: built });
      return;
    }
    if (job.kind === 'modal-features') {
      const input = resolveInput(job);
      const built = buildModalTopology(input.nodes, input.ways, job.mode, input.nodeTags);
      const json = JSON.stringify(buildModalRoadFeatures(input.ways, input.nodes, built.topology));
      portTarget.postMessage({ id, ok: true, result: json });
      return;
    }
    if (job.kind === 'compress') {
      resolveInput(job);
      const startedAt = performance.now();
      const edges = buildCompactEdges(job.edges.nodes, job.edges);
      const graph = compressTopology({
        nodes: job.edges.nodes,
        edges,
        protectedNodes: new Set(job.protectedNodes),
        wayBoundary: new CompressionWayIndex(job.ways),
      });
      const keptNodes: [number, [number, number]][] = [];
      const compressedEdges: CompressedEdge[] = [];
      for (const nodeId of graph.nodes()) {
        keptNodes.push([nodeId, graph.coordinates(nodeId)! as [number, number]]);
        for (const edge of graph.outEdges(nodeId)) compressedEdges.push(edge);
      }
      const stats: CompressionStats = graph.stats;
      portTarget.postMessage({
        id,
        ok: true,
        result: {
          keptNodes,
          compressedEdges,
          stats,
          protectedNodeCount: job.protectedNodes.length,
          buildMs: Math.round(performance.now() - startedAt),
        },
      });
      return;
    }
    if (job.kind === 'transfer-links') {
      const input = resolveInput(job);
      const tables: ModalNodeTables = {};
      for (const mode of job.modes) tables[mode] = getModalNodes(input, mode);
      const links: TransferLinkEntry[] = buildTransferLinks(job.transferPoints, tables);
      portTarget.postMessage({ id, ok: true, result: links });
      return;
    }
    throw new Error('未知后台任务类型');
  } catch (error) {
    portTarget.postMessage({
      id,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    });
  }
});
