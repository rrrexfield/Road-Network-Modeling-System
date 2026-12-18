import type { NetworkMeta, RoadFeature, RoadFeatureCollection, TravelMode } from '@gisalgo/shared';
import type { StableTurnRecord } from './turn-restriction-store.js';
import type { LoadedNetwork, LoadedWay } from './loader.js';
import type { OsmRelation } from './osm-relations.js';
import type { TransferPointData } from './transfer-points.js';

/** C内部统一输入；已有运行时的附加字段可保留，新XML输入由转换入口补齐。 */
export interface NetworkDocument {
  nodes: Map<number, [number, number]>;
  ways: LoadedWay[];
  nodeTags: Map<number, { k: string; v: string }[]>;
  relations: OsmRelation[];
  meta?: NetworkMeta;
  geojson?: RoadFeatureCollection;
  transferPoints?: TransferPointData;
  dataWarnings?: string[];
  /** 各模式当前规则；saved=true且records为空表示用户明确清空。 */
  turns?: Partial<Record<TravelMode, { saved: boolean; records: StableTurnRecord[] }>>;
}

/** 共享只读数据引用，无文件IO。编辑时请创建新document并丢弃旧meta/geojson缓存。 */
export function fromLoadedNetwork(network: LoadedNetwork): NetworkDocument {
  return { ...network };
}

/**
 * 转为A现有运行时输入。保留已有附加字段；新document生成meta/GeoJSON。
 * 不构图、不覆盖文件；坐标由内部[lat,lon]转换为GeoJSON[lon,lat]。
 * 缺失节点处拆成独立连续片段，避免跨缺口画线。O(节点数+道路引用数)。
 */
export function toLoadedNetwork(document: NetworkDocument): LoadedNetwork {
  let segmentCount = 0;
  const features: RoadFeature[] = [];
  for (const way of document.ways) {
    let coordinates: [number, number][] = [];
    const flush = () => {
      if (coordinates.length >= 2)
        features.push({
          type: 'Feature',
          geometry: { type: 'LineString', coordinates },
          properties: {
            id: way.id,
            highway: way.highway,
            tags: way.tags,
            ...(way.name === undefined ? {} : { name: way.name }),
          },
        });
      coordinates = [];
    };
    for (const id of way.nds) {
      const p = document.nodes.get(id);
      if (!p) {
        flush();
        continue;
      }
      if (coordinates.length) segmentCount++;
      coordinates.push([p[1], p[0]]);
    }
    flush();
  }
  let minLon = Infinity,
    minLat = Infinity,
    maxLon = -Infinity,
    maxLat = -Infinity;
  for (const [lat, lon] of document.nodes.values()) {
    minLon = Math.min(minLon, lon);
    maxLon = Math.max(maxLon, lon);
    minLat = Math.min(minLat, lat);
    maxLat = Math.max(maxLat, lat);
  }
  return {
    ...document,
    meta: document.meta ?? {
      source: 'osm-xml',
      generatedAt: new Date().toISOString(),
      nodeCount: document.nodes.size,
      wayCount: document.ways.length,
      segmentCount,
      bbox: document.nodes.size ? [minLon, minLat, maxLon, maxLat] : [0, 0, 0, 0],
    },
    geojson: document.geojson ?? { type: 'FeatureCollection', features },
    transferPoints: document.transferPoints ?? { points: [], sources: [], issues: [] },
    dataWarnings: document.dataWarnings ?? [],
  };
}
