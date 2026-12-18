import type { RoadFeatureCollection } from '@gisalgo/shared';
import {
  exportCustomNetwork,
  importCustomNetwork,
  type CustomNetworkV1,
} from './custom-network.js';
import { toLoadedNetwork, type NetworkDocument } from './network-document.js';

export interface NetworkGeoJson extends RoadFeatureCollection {
  'gisalgo:network'?: CustomNetworkV1;
}
export interface GeoJsonDiagnostic {
  code: 'missing-topology' | 'unsupported-geometry' | 'invalid-road';
  featureIndex?: number;
  message: string;
}
const object = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);

/** RFC7946道路线导出；可选拓扑扩展保留原始业务数据，不复用可能过期的GeoJSON缓存。 */
export function exportGeoJson(
  document: NetworkDocument,
  options: { includeTopology?: boolean } = {},
): NetworkGeoJson {
  // 共用结构验证，拒绝NaN等不能正确序列化的数据。
  const data = exportCustomNetwork(document);
  const network = { ...document, ways: data.ways, meta: undefined, geojson: undefined };
  const geojson = toLoadedNetwork(network).geojson;
  return {
    ...geojson,
    ...(options.includeTopology ? { 'gisalgo:network': data } : {}),
  };
}

/**
 * 导入道路LineString FeatureCollection。普通线的节点只属于该way，不凭坐标跨way接路。
 * 带自有扩展时验证线和拓扑一致后恢复原节点/标签/关系/禁转；不写文件或运行时。
 */
export function importGeoJson(value: unknown): {
  network: NetworkDocument;
  diagnostics: GeoJsonDiagnostic[];
} {
  if (!object(value) || value.type !== 'FeatureCollection' || !Array.isArray(value.features))
    throw new Error('需要GeoJSON FeatureCollection');
  if (value.crs !== undefined) throw new Error('仅支持RFC7946 WGS84，不接受自定义crs');
  const features = value.features;
  if (value['gisalgo:network'] !== undefined) {
    const result = importCustomNetwork(value['gisalgo:network']);
    const expected = toLoadedNetwork(result.network).geojson.features;
    const signature = (f: unknown) => {
      if (!object(f) || !object(f.properties) || !object(f.geometry)) return '';
      const p = f.properties;
      if (!object(p.tags)) return '';
      return JSON.stringify([
        f.type,
        f.geometry.type,
        f.geometry.coordinates,
        p.id,
        p.highway,
        p.name,
        Object.entries(p.tags).sort(([a], [b]) => a.localeCompare(b)),
      ]);
    };
    if (
      features.length !== expected.length ||
      expected.some((f, i) => signature(f) !== signature(features[i]))
    )
      throw new Error('GeoJSON线与gisalgo拓扑扩展不一致，请同步修改拓扑或移除扩展后导入');
    return result;
  }
  const network: NetworkDocument = {
    nodes: new Map(),
    ways: [],
    nodeTags: new Map(),
    relations: [],
  };
  const diagnostics: GeoJsonDiagnostic[] = [
    {
      code: 'missing-topology',
      message: '普通GeoJSON未提供共享节点和禁转信息，各way独立建点，不推断跨way连接。',
    },
  ];
  const reserved = new Set<number>();
  for (const f of value.features) {
    if (!object(f)) continue;
    const candidate = object(f.properties) ? (f.properties.id ?? f.id) : f.id;
    if (Number.isSafeInteger(candidate)) reserved.add(candidate as number);
  }
  let nextNode = -1,
    nextWay = -1;
  const usedWays = new Set<number>();
  for (const [featureIndex, f] of value.features.entries()) {
    if (
      !object(f) ||
      f.type !== 'Feature' ||
      !object(f.geometry) ||
      f.geometry.type !== 'LineString'
    ) {
      diagnostics.push({
        code: 'unsupported-geometry',
        featureIndex,
        message: '仅导入道路LineString，已跳过此要素。',
      });
      continue;
    }
    const p = f.properties;
    const coordinates = f.geometry.coordinates;
    if (
      !object(p) ||
      typeof p.highway !== 'string' ||
      (p.name !== undefined && typeof p.name !== 'string') ||
      (p.tags !== undefined &&
        (!object(p.tags) || !Object.values(p.tags).every((v) => typeof v === 'string'))) ||
      !Array.isArray(coordinates) ||
      coordinates.length < 2 ||
      !coordinates.every(
        (c) =>
          Array.isArray(c) &&
          c.length === 2 &&
          c.every(Number.isFinite) &&
          Math.abs(c[0]) <= 180 &&
          Math.abs(c[1]) <= 90,
      )
    ) {
      diagnostics.push({
        code: 'invalid-road',
        featureIndex,
        message: '道路属性或二维经纬度无效，已跳过整条道路。',
      });
      continue;
    }
    const candidate = p.id ?? f.id;
    while (reserved.has(nextWay)) nextWay--;
    const wayId = Number.isSafeInteger(candidate) ? (candidate as number) : nextWay--;
    if (usedWays.has(wayId)) throw new Error(`重复GeoJSON道路ID: ${wayId}`);
    usedWays.add(wayId);
    const tags = { ...(p.tags as Record<string, string> | undefined) };
    for (const [k, v] of Object.entries(p)) if (typeof v === 'string') tags[k] = v;
    const nds: number[] = [];
    for (const c of coordinates as [number, number][]) {
      const nodeId = nextNode--;
      network.nodes.set(nodeId, [c[1], c[0]]);
      nds.push(nodeId);
    }
    network.ways.push({
      id: wayId,
      highway: p.highway,
      tags,
      nds,
      ...(p.name === undefined ? {} : { name: p.name as string }),
    });
  }
  return { network, diagnostics };
}
