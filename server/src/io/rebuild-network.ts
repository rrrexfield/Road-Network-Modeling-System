import type { TravelMode } from '@gisalgo/shared';
import {
  buildTopology,
  buildModalTopology,
  importOsmRestrictions,
  type ModalTopologyResult,
  type TopologyResult,
} from '../topology/index.js';
import { toLoadedNetwork, type NetworkDocument } from './network-document.js';
import { TurnRestrictionStore, type TurnRestoreResult } from './turn-restriction-store.js';
import type { LoadedNetwork } from './loader.js';

export interface RebuiltModeTurns extends TurnRestoreResult {
  source: 'snapshot' | 'osm';
  saved: boolean;
  importReport: ReturnType<typeof importOsmRestrictions>;
}
export interface RebuiltNetwork {
  loaded: LoadedNetwork;
  base: TopologyResult;
  modal: Partial<Record<TravelMode, ModalTopologyResult>>;
  turns: Partial<Record<TravelMode, RebuiltModeTurns>>;
}

/**
 * 对编辑后的完整输入全量重建，默认仅base；模式显式指定，重新执行方向/准入/节点过滤。
 * 禁转按各模式新图匹配；不复用旧edgeId、不落库、不替换全局运行时。
 * 失配返回诊断和可匹配部分，调用方必须先检查issues，不能当作完整成功发布。
 */
export function rebuildNetworkTopology(
  document: NetworkDocument,
  options: { modes?: readonly TravelMode[] } = {},
): RebuiltNetwork {
  const modes = [...new Set(options.modes ?? [])];
  for (const mode of modes)
    if (!['car', 'walk', 'bike', 'bus'].includes(mode)) throw new Error(`未知交通模式: ${mode}`);
  const base = buildTopology(document.nodes, document.ways);
  const modal: RebuiltNetwork['modal'] = {};
  const turns: RebuiltNetwork['turns'] = {};
  for (const mode of modes) {
    const rebuilt = buildModalTopology(document.nodes, document.ways, mode, document.nodeTags);
    modal[mode] = rebuilt;
    const importReport = importOsmRestrictions(document.relations, rebuilt.topology.edges, mode);
    const snapshot = document.turns?.[mode];
    // 无人工快照时，从编辑后的关系重新导入；显式空人工快照不能回退OSM。
    const restored = snapshot?.saved
      ? TurnRestrictionStore.match(rebuilt.topology, snapshot.records)
      : {
          pairs: importReport.restrictions.map(({ viaNode, fromEdge, toEdge }) => ({
            viaNode,
            fromEdge,
            toEdge,
          })),
          issues: [],
        };
    turns[mode] = {
      ...restored,
      source: snapshot?.saved ? 'snapshot' : 'osm',
      saved: snapshot?.saved ?? false,
      importReport,
    };
  }
  // 丢弃旧展示/统计缓存，返回编辑后的新LoadedNetwork；输入本身不变。
  const loaded = toLoadedNetwork({ ...document, meta: undefined, geojson: undefined });
  loaded.meta.source = 'network-rebuild';
  return { loaded, base, modal, turns };
}
