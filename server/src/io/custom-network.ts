import type { NetworkDocument } from './network-document.js';
import { TurnRestrictionStore } from './turn-restriction-store.js';

export interface CustomNetworkV1 {
  format: 'gisalgo-custom';
  version: 1;
  nodes: [number, number, number][];
  ways: NetworkDocument['ways'];
  nodeTags: [number, { k: string; v: string }[]][];
  relations: NetworkDocument['relations'];
  turns?: NetworkDocument['turns'];
  // meta/GeoJSON是可重建缓存，不导出，避免编辑后旧缓存遮盖实际输入。
  transferPoints?: NetworkDocument['transferPoints'];
  dataWarnings?: string[];
}
const object = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);
const id = (v: unknown): v is number => Number.isSafeInteger(v);
const rawTags = (v: unknown): boolean =>
  Array.isArray(v) &&
  v.every((t) => object(t) && typeof t.k === 'string' && typeof t.v === 'string');

/** 版本化纯数据导出，无文件IO；返回深拷贝，meta/geojson由加载时重建。 */
export function exportCustomNetwork(document: NetworkDocument): CustomNetworkV1 {
  const data: CustomNetworkV1 = {
    format: 'gisalgo-custom',
    version: 1,
    nodes: [...document.nodes].map(([nodeId, [lat, lon]]) => [nodeId, lat, lon]),
    ways: document.ways,
    nodeTags: [...document.nodeTags],
    relations: document.relations,
    ...(document.turns === undefined ? {} : { turns: document.turns }),
    ...(document.transferPoints === undefined ? {} : { transferPoints: document.transferPoints }),
    ...(document.dataWarnings === undefined ? {} : { dataWarnings: document.dataWarnings }),
  };
  // 和导入共用验证，JSON序列化前拒绝非有限坐标，不让NaN静默变null。
  validateCustomNetwork(data);
  return structuredClone(data);
}

/** 接收JSON.parse后的值，校验后重建Map；不构图、不自动写入SQLite。 */
export function importCustomNetwork(value: unknown): {
  network: NetworkDocument;
  diagnostics: never[];
} {
  const { data, nodes, nodeTags } = validateCustomNetwork(value);
  return {
    network: {
      nodes,
      nodeTags,
      ways: structuredClone(data.ways),
      relations: structuredClone(data.relations),
      ...(data.turns === undefined ? {} : { turns: structuredClone(data.turns) }),
      ...(data.transferPoints === undefined
        ? {}
        : { transferPoints: structuredClone(data.transferPoints) }),
      ...(data.dataWarnings === undefined ? {} : { dataWarnings: [...data.dataWarnings] }),
    },
    diagnostics: [],
  };
}

function validateCustomNetwork(value: unknown) {
  const fail = (): never => {
    throw new Error('非法gisalgo-custom v1路网');
  };
  if (!object(value) || value.format !== 'gisalgo-custom' || value.version !== 1) fail();
  const data = value as unknown as CustomNetworkV1;
  if (
    !Array.isArray(data.nodes) ||
    !Array.isArray(data.ways) ||
    !Array.isArray(data.nodeTags) ||
    !Array.isArray(data.relations)
  )
    fail();
  const nodes = new Map<number, [number, number]>();
  for (const row of data.nodes) {
    if (
      !Array.isArray(row) ||
      row.length !== 3 ||
      !id(row[0]) ||
      !Number.isFinite(row[1]) ||
      Math.abs(row[1]) > 90 ||
      !Number.isFinite(row[2]) ||
      Math.abs(row[2]) > 180 ||
      nodes.has(row[0])
    )
      fail();
    nodes.set(row[0], [row[1], row[2]]);
  }
  const wayIds = new Set<number>();
  for (const way of data.ways) {
    if (
      !object(way) ||
      !id(way.id) ||
      wayIds.has(way.id) ||
      typeof way.highway !== 'string' ||
      !object(way.tags) ||
      !Object.values(way.tags).every((v) => typeof v === 'string') ||
      !Array.isArray(way.nds) ||
      way.nds.length < 2 ||
      !way.nds.every(id) ||
      (way.name !== undefined && typeof way.name !== 'string')
    )
      fail();
    wayIds.add(way.id);
  }
  const nodeTags = new Map<number, { k: string; v: string }[]>();
  for (const row of data.nodeTags) {
    if (
      !Array.isArray(row) ||
      row.length !== 2 ||
      !id(row[0]) ||
      !nodes.has(row[0]) ||
      nodeTags.has(row[0]) ||
      !rawTags(row[1])
    )
      fail();
    nodeTags.set(row[0], structuredClone(row[1]));
  }
  const relationIds = new Set<number>();
  for (const r of data.relations) {
    if (
      !object(r) ||
      !id(r.id) ||
      relationIds.has(r.id) ||
      !rawTags(r.tags) ||
      !Array.isArray(r.members) ||
      !r.members.every(
        (m) =>
          object(m) &&
          ['node', 'way', 'relation'].includes(m.type) &&
          id(m.ref) &&
          typeof m.role === 'string',
      )
    )
      fail();
    relationIds.add(r.id);
  }
  if (data.turns !== undefined) {
    if (!object(data.turns)) fail();
    for (const [mode, snapshot] of Object.entries(data.turns)) {
      if (
        !['car', 'walk', 'bike', 'bus'].includes(mode) ||
        !object(snapshot) ||
        typeof snapshot.saved !== 'boolean' ||
        !Array.isArray(snapshot.records)
      )
        fail();
      for (const record of snapshot.records) TurnRestrictionStore.validateRecord(record);
    }
  }
  if (
    data.dataWarnings !== undefined &&
    (!Array.isArray(data.dataWarnings) || !data.dataWarnings.every((s) => typeof s === 'string'))
  )
    fail();
  const sourceType = (v: unknown) => v === 'node' || v === 'way';
  if (
    data.transferPoints !== undefined &&
    (!object(data.transferPoints) ||
      !Array.isArray(data.transferPoints.points) ||
      !Array.isArray(data.transferPoints.sources) ||
      !Array.isArray(data.transferPoints.issues) ||
      !data.transferPoints.points.every(
        (p) =>
          object(p) &&
          id(p.id) &&
          ['parking', 'bus', 'subway'].includes(p.kind) &&
          Array.isArray(p.position) &&
          p.position.length === 2 &&
          p.position.every(Number.isFinite) &&
          Math.abs(p.position[0]!) <= 180 &&
          Math.abs(p.position[1]!) <= 90 &&
          (p.name === undefined || typeof p.name === 'string'),
      ) ||
      !data.transferPoints.sources.every(
        (s) =>
          object(s) &&
          id(s.pointId) &&
          sourceType(s.sourceType) &&
          id(s.sourceId) &&
          Array.isArray(s.modes) &&
          s.modes.every((m) => ['car', 'walk', 'bike', 'bus'].includes(m)) &&
          ['osm-node', 'bounding-box-center'].includes(s.positionMethod),
      ) ||
      !data.transferPoints.issues.every(
        (i) =>
          object(i) && sourceType(i.sourceType) && id(i.sourceId) && typeof i.reason === 'string',
      ))
  )
    fail();
  return { data, nodes, nodeTags };
}
