import type {
  NetworkGenerationInfo,
  NetworkImportDiagnostic,
  NodeUpsertRequest,
  WayUpsertRequest,
} from '@gisalgo/shared';

export type ParseResult<T> = { ok: true; value: T } | { ok: false; message: string };

export function parseSafeInteger(raw: string): number | null {
  const text = raw.trim();
  if (!/^-?\d+$/.test(text)) return null;
  const value = Number(text);
  return Number.isSafeInteger(value) ? value : null;
}

function parseCoordinate(
  raw: string,
  min: number,
  max: number,
  label: string,
): ParseResult<number> {
  const text = raw.trim();
  if (text === '') return { ok: false, message: `${label}不能为空` };
  const value = Number(text);
  if (!Number.isFinite(value) || value < min || value > max) {
    return { ok: false, message: `${label}需在 ${min} 到 ${max} 之间` };
  }
  return { ok: true, value };
}

export function parseNodeForm(input: {
  id: string;
  lon: string;
  lat: string;
}): ParseResult<{ nodeId: number; payload: NodeUpsertRequest }> {
  const nodeId = parseSafeInteger(input.id);
  if (nodeId === null) return { ok: false, message: '节点 ID 必须是安全整数' };
  const lon = parseCoordinate(input.lon, -180, 180, '经度');
  if (!lon.ok) return lon;
  const lat = parseCoordinate(input.lat, -90, 90, '纬度');
  if (!lat.ok) return lat;
  return { ok: true, value: { nodeId, payload: { lon: lon.value, lat: lat.value } } };
}

export function parseNodeIds(raw: string): number[] | null {
  const tokens = raw
    .trim()
    .split(/[\s,，]+/)
    .filter((token) => token.length > 0);
  if (tokens.length < 2) return null;
  const ids: number[] = [];
  for (const token of tokens) {
    const id = parseSafeInteger(token);
    if (id === null) return null;
    ids.push(id);
  }
  return ids;
}

export function parseWayForm(input: {
  id: string;
  highway: string;
  name: string;
  nds: string;
}): ParseResult<{ wayId: number; payload: WayUpsertRequest }> {
  const wayId = parseSafeInteger(input.id);
  if (wayId === null) return { ok: false, message: '道路 ID 必须是安全整数' };
  const highway = input.highway.trim();
  if (highway === '') return { ok: false, message: '请选择道路等级' };
  const nds = parseNodeIds(input.nds);
  if (nds === null) {
    return { ok: false, message: '节点序列需为至少 2 个用逗号或空格分隔的整数节点 ID' };
  }
  const name = input.name.trim();
  return {
    ok: true,
    value: {
      wayId,
      payload: { highway, nds, ...(name === '' ? {} : { name }) },
    },
  };
}

export function formatNetworkGeneration(info: NetworkGenerationInfo): string {
  return `第 ${info.generation.toLocaleString('zh-CN')} 版 · ${info.nodeCount.toLocaleString('zh-CN')} 节点 · ${info.edgeCount.toLocaleString('zh-CN')} 边 · ${info.wayCount.toLocaleString('zh-CN')} 道路`;
}

export function formatImportDiagnostic(item: NetworkImportDiagnostic): string {
  const where = [
    item.elementType !== undefined ? `${item.elementType} ${item.elementId ?? ''}`.trim() : '',
    item.featureIndex !== undefined ? `要素 #${item.featureIndex}` : '',
  ]
    .filter((part) => part !== '')
    .join(' · ');
  return [item.code, where, item.message]
    .filter((part) => part !== undefined && part !== '')
    .join(' · ');
}
