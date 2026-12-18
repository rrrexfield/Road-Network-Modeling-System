/**
 * 作业四路网导入/导出与编辑路由(issue #81/#83)。
 *
 * - POST /api/import/osm        (Content-Type: application/xml | text/xml, 原始字节流)
 * - POST /api/import/geojson    (GeoJSON FeatureCollection)
 * - POST /api/import/custom     (gisalgo-custom v1 JSON)
 * - GET  /api/export?format=geojson|gisalgo-custom[&includeTopology=1]
 * - PUT    /api/network/nodes/:nodeId  → 创建/更新节点
 * - DELETE /api/network/nodes/:nodeId
 * - PUT    /api/network/ways/:wayId    → 创建/更新道路
 * - DELETE /api/network/ways/:wayId
 *
 * 所有成功变更经 `NetworkRuntime` 全量重建并原子替换内存运行时、递增 generation，
 * 然后通过 `broadcast` 发送 WS `network-updated`；不自动覆盖 `data/derived/` 源文件。
 */
import type { FastifyInstance, FastifyReply } from 'fastify';
import type {
  NetworkEditResponse,
  NetworkExportFormat,
  NetworkGenerationInfo,
  NetworkImportDiagnostic,
  NetworkImportResponse,
  NodeUpsertRequest,
  WayUpsertRequest,
} from '@gisalgo/shared';
import {
  exportCustomNetwork,
  exportGeoJson,
  importCustomNetwork,
  importGeoJson,
  importOsmXml,
  type GeoJsonDiagnostic,
  type OsmXmlDiagnostic,
} from '../io/index.js';
import { NetworkEditError, type NetworkRuntime } from './network-runtime.js';

function sendError(reply: FastifyReply, status: number, message: string): FastifyReply {
  return reply.code(status).send({ error: { message } });
}

function failure(error: unknown): { status: number; message: string } {
  if (error instanceof NetworkEditError) return { status: error.status, message: error.message };
  const message = error instanceof Error ? error.message : String(error);
  if (message.includes('恢复存在失配')) return { status: 409, message };
  return { status: 400, message };
}

/** 路径参数中的安全整数 ID(仅接受十进制整数文本)。 */
export function parsePathId(raw: unknown): number | null {
  if (typeof raw !== 'string' || !/^-?\d+$/.test(raw)) return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) ? value : null;
}

/** 校验 PUT /api/network/nodes/:nodeId 请求体。 */
export function parseNodeUpsertBody(body: unknown): NodeUpsertRequest | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null;
  const raw = body as { lon?: unknown; lat?: unknown; tags?: unknown };
  if (
    typeof raw.lon !== 'number' ||
    !Number.isFinite(raw.lon) ||
    Math.abs(raw.lon) > 180 ||
    typeof raw.lat !== 'number' ||
    !Number.isFinite(raw.lat) ||
    Math.abs(raw.lat) > 90
  ) {
    return null;
  }
  let tags: { k: string; v: string }[] | undefined;
  if (raw.tags !== undefined) {
    if (
      !Array.isArray(raw.tags) ||
      !raw.tags.every(
        (tag) =>
          typeof tag === 'object' &&
          tag !== null &&
          typeof (tag as { k?: unknown }).k === 'string' &&
          typeof (tag as { v?: unknown }).v === 'string',
      )
    ) {
      return null;
    }
    tags = raw.tags.map((tag) => ({
      k: (tag as { k: string }).k,
      v: (tag as { v: string }).v,
    }));
  }
  return { lon: raw.lon, lat: raw.lat, ...(tags === undefined ? {} : { tags }) };
}

/** 校验 PUT /api/network/ways/:wayId 请求体。 */
export function parseWayUpsertBody(body: unknown): WayUpsertRequest | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null;
  const raw = body as { highway?: unknown; name?: unknown; tags?: unknown; nds?: unknown };
  if (typeof raw.highway !== 'string' || raw.highway.trim() === '') return null;
  if (raw.name !== undefined && typeof raw.name !== 'string') return null;
  if (!Array.isArray(raw.nds) || raw.nds.length < 2 || !raw.nds.every(Number.isSafeInteger)) {
    return null;
  }
  let tags: Record<string, string> | undefined;
  if (raw.tags !== undefined) {
    if (typeof raw.tags !== 'object' || raw.tags === null || Array.isArray(raw.tags)) return null;
    const entries = Object.entries(raw.tags);
    if (!entries.every(([, value]) => typeof value === 'string')) return null;
    tags = Object.fromEntries(entries) as Record<string, string>;
  }
  return {
    highway: raw.highway,
    ...(raw.name === undefined ? {} : { name: raw.name }),
    ...(tags === undefined ? {} : { tags }),
    nds: raw.nds as number[],
  };
}

function mapOsmDiagnostics(list: readonly OsmXmlDiagnostic[]): NetworkImportDiagnostic[] {
  return list.map((item) => ({
    code: item.code,
    elementType: item.elementType,
    ...(item.elementId === undefined ? {} : { elementId: item.elementId }),
  }));
}

function mapGeoJsonDiagnostics(list: readonly GeoJsonDiagnostic[]): NetworkImportDiagnostic[] {
  return list.map((item) => ({
    code: item.code,
    message: item.message,
    ...(item.featureIndex === undefined ? {} : { featureIndex: item.featureIndex }),
  }));
}

async function* singleChunk(chunk: Uint8Array): AsyncIterable<Uint8Array> {
  yield chunk;
}

/** 请求体 → 字节分块流；流式请求直接透传，测试/内联字符串/缓冲包装为单块。 */
function toByteChunks(body: unknown): AsyncIterable<Uint8Array> | null {
  if (body === undefined || body === null) return null;
  if (typeof body === 'string') return singleChunk(Buffer.from(body, 'utf8'));
  if (body instanceof Uint8Array) return singleChunk(body);
  if (
    typeof body === 'object' &&
    typeof (body as { [Symbol.asyncIterator]?: unknown })[Symbol.asyncIterator] === 'function'
  ) {
    return body as AsyncIterable<Uint8Array>;
  }
  return null;
}

/** 注册作业四导入/导出/编辑路由。`broadcast` 用于变更成功后推送 WS `network-updated`。 */
export async function registerNetworkRoutes(
  app: FastifyInstance,
  runtime: NetworkRuntime,
  broadcast: (info: NetworkGenerationInfo) => void,
): Promise<void> {
  // 导入 OSM XML 需要把原始请求流交给 C 的流式解析器，不做整包缓冲。
  app.addContentTypeParser(
    ['application/xml', 'text/xml'],
    (_request, payload, done) => {
      done(null, payload);
    },
  );

  app.post('/api/import/osm', async (request, reply) => {
    const chunks = toByteChunks(request.body);
    if (chunks === null) {
      return sendError(
        reply,
        400,
        '请求体必须是 OSM XML 字节流，Content-Type 使用 application/xml 或 text/xml',
      );
    }
    try {
      const result = await importOsmXml(chunks);
      const summary = runtime.applyDocument(result.network);
      broadcast(summary);
      const response: NetworkImportResponse = {
        ...summary,
        format: 'osm',
        diagnosticCount: result.diagnosticCount,
        diagnostics: mapOsmDiagnostics(result.diagnostics),
      };
      return response;
    } catch (error) {
      const mapped = failure(error);
      return sendError(reply, mapped.status, mapped.message);
    }
  });

  app.post('/api/import/geojson', (request, reply) => {
    try {
      const result = importGeoJson(request.body);
      const summary = runtime.applyDocument(result.network);
      broadcast(summary);
      const response: NetworkImportResponse = {
        ...summary,
        format: 'geojson',
        diagnosticCount: result.diagnostics.length,
        diagnostics: mapGeoJsonDiagnostics(result.diagnostics),
      };
      return response;
    } catch (error) {
      const mapped = failure(error);
      return sendError(reply, mapped.status, mapped.message);
    }
  });

  app.post('/api/import/custom', (request, reply) => {
    try {
      const { network } = importCustomNetwork(request.body);
      const summary = runtime.applyDocument(network);
      broadcast(summary);
      const response: NetworkImportResponse = {
        ...summary,
        format: 'gisalgo-custom',
        diagnosticCount: 0,
        diagnostics: [],
      };
      return response;
    } catch (error) {
      const mapped = failure(error);
      return sendError(reply, mapped.status, mapped.message);
    }
  });

  app.get('/api/export', (request, reply) => {
    const query = request.query as { format?: unknown; includeTopology?: unknown };
    const formatRaw = query.format;
    if (formatRaw !== 'geojson' && formatRaw !== 'gisalgo-custom') {
      return sendError(reply, 400, 'format 必须是 geojson 或 gisalgo-custom');
    }
    const format: NetworkExportFormat = formatRaw;
    let includeTopology = false;
    if (query.includeTopology !== undefined) {
      if (query.includeTopology === '1' || query.includeTopology === 'true') includeTopology = true;
      else if (query.includeTopology === '0' || query.includeTopology === 'false') {
        includeTopology = false;
      } else {
        return sendError(reply, 400, 'includeTopology 只接受 1/0/true/false');
      }
    }
    try {
      const document = runtime.exportDocument();
      const body =
        format === 'geojson'
          ? exportGeoJson(document, { includeTopology })
          : exportCustomNetwork(document);
      reply.header('X-Network-Generation', String(runtime.generation));
      reply.type(format === 'geojson' ? 'application/geo+json' : 'application/json');
      return reply.send(JSON.stringify(body));
    } catch (error) {
      const mapped = failure(error);
      return sendError(reply, mapped.status, mapped.message);
    }
  });

  app.put('/api/network/nodes/:nodeId', (request, reply) => {
    const nodeId = parsePathId((request.params as { nodeId?: unknown }).nodeId);
    if (nodeId === null) return sendError(reply, 400, 'nodeId 必须是安全整数');
    const payload = parseNodeUpsertBody(request.body);
    if (payload === null) {
      return sendError(
        reply,
        400,
        '请求体必须为 { lon, lat, tags? }:lon/lat 为合法经纬度,tags 为 { k, v } 字符串数组',
      );
    }
    try {
      const response: NetworkEditResponse = runtime.upsertNode(nodeId, payload);
      broadcast(response);
      return response;
    } catch (error) {
      const mapped = failure(error);
      return sendError(reply, mapped.status, mapped.message);
    }
  });

  app.delete('/api/network/nodes/:nodeId', (request, reply) => {
    const nodeId = parsePathId((request.params as { nodeId?: unknown }).nodeId);
    if (nodeId === null) return sendError(reply, 400, 'nodeId 必须是安全整数');
    try {
      const response: NetworkEditResponse = runtime.deleteNode(nodeId);
      broadcast(response);
      return response;
    } catch (error) {
      const mapped = failure(error);
      return sendError(reply, mapped.status, mapped.message);
    }
  });

  app.put('/api/network/ways/:wayId', (request, reply) => {
    const wayId = parsePathId((request.params as { wayId?: unknown }).wayId);
    if (wayId === null) return sendError(reply, 400, 'wayId 必须是安全整数');
    const payload = parseWayUpsertBody(request.body);
    if (payload === null) {
      return sendError(
        reply,
        400,
        '请求体必须为 { highway, name?, tags?, nds }:nds 至少 2 个整数节点 ID，tags 值为字符串',
      );
    }
    try {
      const response: NetworkEditResponse = runtime.upsertWay(wayId, payload);
      broadcast(response);
      return response;
    } catch (error) {
      const mapped = failure(error);
      return sendError(reply, mapped.status, mapped.message);
    }
  });

  app.delete('/api/network/ways/:wayId', (request, reply) => {
    const wayId = parsePathId((request.params as { wayId?: unknown }).wayId);
    if (wayId === null) return sendError(reply, 400, 'wayId 必须是安全整数');
    try {
      const response: NetworkEditResponse = runtime.deleteWay(wayId);
      broadcast(response);
      return response;
    } catch (error) {
      const mapped = failure(error);
      return sendError(reply, mapped.status, mapped.message);
    }
  });
}
