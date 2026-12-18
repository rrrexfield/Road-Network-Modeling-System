import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import Fastify from 'fastify';
import websocket from '@fastify/websocket';
import { afterEach, describe, expect, it } from 'vitest';
import type {
  NetworkGenerationInfo,
  NetworkImportResponse,
  NetworkStats,
  PathResponse,
  WSMessage,
} from '@gisalgo/shared';
import { Graph, computeTopologyStats } from '../graph/index.js';
import type { LoadedNetwork } from '../io/loader.js';
import { buildTopology } from '../topology/index.js';
import { registerWeightRoutes, type StatsInput } from '../weights/index.js';
import { registerRoutes, createNetworkRuntime } from './routes.js';
import { createModalRuntimeRegistry, type ModalRuntimeRegistry } from './modal-runtime.js';
import {
  parseNodeUpsertBody,
  parsePathId,
  parseWayUpsertBody,
} from './network-routes.js';

/* ---------- 夹具：1—2—3 直线 + 2—4 支路 ---------- */

const BASE_NODES: [number, [number, number]][] = [
  [1, [30.5, 114.3]],
  [2, [30.5, 114.31]],
  [3, [30.5, 114.32]],
  [4, [30.51, 114.31]],
];

interface WayFixture {
  id: number;
  highway: string;
  tags: Record<string, string>;
  nds: number[];
}

const BASE_WAYS: WayFixture[] = [
  { id: 100, highway: 'primary', tags: {}, nds: [1, 2] },
  { id: 200, highway: 'secondary', tags: {}, nds: [2, 3] },
  { id: 300, highway: 'residential', tags: {}, nds: [2, 4] },
];

function makeNetwork(): LoadedNetwork {
  const nodes = new Map(BASE_NODES);
  const ways = BASE_WAYS.map((way) => ({ ...way, tags: { ...way.tags }, nds: [...way.nds] }));
  const features = ways.map((way) => ({
    type: 'Feature' as const,
    geometry: {
      type: 'LineString' as const,
      coordinates: way.nds.map((id) => {
        const p = nodes.get(id)!;
        return [p[1], p[0]] as [number, number];
      }),
    },
    properties: { id: way.id, highway: way.highway, tags: way.tags },
  }));
  return {
    meta: {
      source: 'test',
      generatedAt: '2026-12-18T00:00:00.000Z',
      nodeCount: nodes.size,
      wayCount: ways.length,
      segmentCount: 3,
      bbox: [114.3, 30.5, 114.32, 30.51],
    },
    nodes,
    ways,
    geojson: { type: 'FeatureCollection', features },
    nodeTags: new Map(),
    relations: [],
    transferPoints: { points: [], sources: [], issues: [] },
    dataWarnings: [],
  };
}

const directories: string[] = [];
function databasePath(): string {
  const directory = mkdtempSync(join(tmpdir(), 'gisalgo-network-routes-test-'));
  directories.push(directory);
  return join(directory, 'turns.sqlite');
}
afterEach(() => {
  for (const directory of directories.splice(0)) {
    if (!resolve(directory).startsWith(resolve(tmpdir()) + sep))
      throw new Error('测试清理路径越界');
    rmSync(directory, { recursive: true });
  }
});

async function buildApp(): Promise<{
  app: ReturnType<typeof Fastify>;
  network: LoadedNetwork;
  modal: ModalRuntimeRegistry;
}> {
  const network = makeNetwork();
  const topology = buildTopology(network.nodes, network.ways);
  const graph = new Graph(topology.nodes, topology.edges);
  const wayHighway = new Map([...topology.ways].map(([id, way]) => [id, way.highway]));
  const topologyStats = computeTopologyStats(graph);
  const counts = { nodeCount: graph.nodeCount, edgeCount: graph.edgeCount, wayCount: topology.ways.size };
  const pathDeps = { graph, wayHighway };
  const statsInput: StatsInput = {
    nodes: topology.nodes,
    edges: topology.edges,
    wayHighway,
    edgeLength: (edge) => graph.edgeLength(edge.id),
    ways: topology.ways,
  };
  const modal = createModalRuntimeRegistry(network, {
    databasePath: databasePath(),
    dataset: 'test',
  });
  const runtime = createNetworkRuntime({
    network,
    counts,
    pathDeps,
    statsInput,
    modal,
    initialTopologyStats: topologyStats,
  });
  const app = Fastify();
  await app.register(websocket);
  await registerRoutes(app, network, counts, pathDeps, modal, runtime);
  await app.register(registerWeightRoutes, {
    network: statsInput,
    topology: topologyStats,
    events: [],
    getGeneration: () => runtime.generation,
    getTopology: () => runtime.topologyStats,
  });
  return { app, network, modal };
}

/** 起点节点 1、终点节点 3 的经纬度坐标。 */
const FROM_1 = '114.3,30.5';
const TO_3 = '114.32,30.5';

/* ---------- 解析器 ---------- */

describe('编辑请求解析', () => {
  it('路径 ID 只接受安全整数', () => {
    expect(parsePathId('42')).toBe(42);
    expect(parsePathId('-1')).toBe(-1);
    expect(parsePathId('4.2')).toBeNull();
    expect(parsePathId('abc')).toBeNull();
    expect(parsePathId('9007199254740993')).toBeNull();
  });

  it('节点与道路请求体校验', () => {
    expect(parseNodeUpsertBody({ lon: 114.3, lat: 30.5 })).toEqual({ lon: 114.3, lat: 30.5 });
    expect(parseNodeUpsertBody({ lon: 181, lat: 30.5 })).toBeNull();
    expect(parseNodeUpsertBody({ lon: 114.3, lat: 91 })).toBeNull();
    expect(
      parseNodeUpsertBody({ lon: 114.3, lat: 30.5, tags: [{ k: 'name', v: '节点' }] }),
    ).toEqual({ lon: 114.3, lat: 30.5, tags: [{ k: 'name', v: '节点' }] });
    expect(parseNodeUpsertBody({ lon: '114.3', lat: 30.5 })).toBeNull();
    expect(parseWayUpsertBody({ highway: 'primary', nds: [1, 2] })).toEqual({
      highway: 'primary',
      nds: [1, 2],
    });
    expect(parseWayUpsertBody({ highway: '', nds: [1, 2] })).toBeNull();
    expect(parseWayUpsertBody({ highway: 'primary', nds: [1] })).toBeNull();
    expect(parseWayUpsertBody({ highway: 'primary', nds: [1, 2.5] })).toBeNull();
    expect(parseWayUpsertBody({ highway: 'primary', nds: [1, 2], tags: { name: 1 } })).toBeNull();
  });
});

/* ---------- 在线编辑 ---------- */

describe('在线编辑 REST', () => {
  it('新增节点与道路后立即影响路径、健康计数、模态路网与统计缓存', async () => {
    const { app } = await buildApp();
    try {
      const baselineStats = (await app.inject({ method: 'GET', url: '/api/stats' })).json() as NetworkStats;
      expect(baselineStats.nodeCount).toBe(4);

      const baselinePath = (
        await app.inject({
          method: 'GET',
          url: `/api/path?from=${FROM_1}&to=114.33,30.5`,
        })
      ).json() as PathResponse;
      expect(baselinePath.nodeIds.at(-1)).toBe(3);

      const addNode = await app.inject({
        method: 'PUT',
        url: '/api/network/nodes/5',
        payload: { lon: 114.33, lat: 30.5, tags: [{ k: 'name', v: '新节点' }] },
      });
      expect(addNode.statusCode).toBe(200);
      expect(addNode.json() as NetworkGenerationInfo).toMatchObject({ generation: 1 });

      // 节点尚未接入道路：到其坐标的路径仍吸附到 3；DELETE 被引用前可直接删除
      const addWay = await app.inject({
        method: 'PUT',
        url: '/api/network/ways/400',
        payload: { highway: 'residential', name: '新路', nds: [3, 5] },
      });
      expect(addWay.statusCode).toBe(200);
      expect(addWay.json() as NetworkGenerationInfo).toMatchObject({
        generation: 2,
        nodeCount: 5,
        edgeCount: 8,
        wayCount: 4,
      });

      const health = (await app.inject({ method: 'GET', url: '/api/health' })).json() as {
        nodeCount: number;
        edgeCount: number;
        wayCount: number;
      };
      expect(health).toMatchObject({ nodeCount: 5, edgeCount: 8, wayCount: 4 });

      const editedPath = (
        await app.inject({
          method: 'GET',
          url: `/api/path?from=${FROM_1}&to=114.33,30.5`,
        })
      ).json() as PathResponse;
      expect(editedPath.nodeIds.at(-1)).toBe(5);
      expect(editedPath.edgeIds.length).toBeGreaterThan(0);

      // 模态路网序列化缓存随替换失效
      const modalNetwork = (
        await app.inject({ method: 'GET', url: '/api/network?mode=car' })
      ).json() as { features: unknown[] };
      expect(modalNetwork.features).toHaveLength(4);

      // /api/stats 同查询串命中旧缓存会被 generation 失效并重算
      const afterStats = (await app.inject({ method: 'GET', url: '/api/stats' })).json() as NetworkStats;
      expect(afterStats.nodeCount).toBe(5);
      expect(afterStats.topology?.nodeCount).toBe(5);

      // 仍被道路引用的节点拒绝删除
      const blocked = await app.inject({ method: 'DELETE', url: '/api/network/nodes/5' });
      expect(blocked.statusCode).toBe(409);
      expect(blocked.json()).toMatchObject({ error: { message: expect.stringContaining('引用') } });

      const deleteWay = await app.inject({ method: 'DELETE', url: '/api/network/ways/400' });
      expect(deleteWay.statusCode).toBe(200);
      expect(deleteWay.json() as NetworkGenerationInfo).toMatchObject({ generation: 3 });
      const deleteNode = await app.inject({ method: 'DELETE', url: '/api/network/nodes/5' });
      expect(deleteNode.statusCode).toBe(200);
      expect(deleteNode.json() as NetworkGenerationInfo).toMatchObject({ generation: 4 });
    } finally {
      await app.close();
    }
  });

  it('编辑校验失败返回 400/404 且不递增 generation、不改变路网', async () => {
    const { app } = await buildApp();
    try {
      const cases = [
        app.inject({ method: 'PUT', url: '/api/network/nodes/abc', payload: { lon: 114.3, lat: 30.5 } }),
        app.inject({ method: 'PUT', url: '/api/network/nodes/5', payload: { lon: 114.3, lat: 91 } }),
        app.inject({ method: 'PUT', url: '/api/network/ways/x', payload: { highway: 'primary', nds: [1, 2] } }),
        app.inject({ method: 'PUT', url: '/api/network/ways/400', payload: { highway: 'primary', nds: [1] } }),
        app.inject({ method: 'DELETE', url: '/api/network/nodes/999' }),
        app.inject({ method: 'DELETE', url: '/api/network/ways/999' }),
      ];
      const responses = await Promise.all(cases);
      expect(responses.map((r) => r.statusCode)).toEqual([400, 400, 400, 400, 404, 404]);
      for (const res of responses) {
        expect(res.json()).toMatchObject({ error: { message: expect.any(String) } });
      }

      const ways = await app.inject({
        method: 'PUT',
        url: '/api/network/ways/400',
        payload: { highway: 'primary', nds: [1, 999] },
      });
      expect(ways.statusCode).toBe(400);

      const health = (await app.inject({ method: 'GET', url: '/api/health' })).json() as {
        nodeCount: number;
        wayCount: number;
      };
      expect(health).toMatchObject({ nodeCount: 4, wayCount: 3 });
      const exported = await app.inject({ method: 'GET', url: '/api/export?format=gisalgo-custom' });
      expect(exported.headers['x-network-generation']).toBe('0');
    } finally {
      await app.close();
    }
  });
});

/* ---------- 导入 / 导出 ---------- */

describe('导入与导出 REST', () => {
  it('GeoJSON 扩展往返与普通 GeoJSON 诊断', async () => {
    const { app } = await buildApp();
    try {
      const exported = await app.inject({
        method: 'GET',
        url: '/api/export?format=geojson&includeTopology=1',
      });
      expect(exported.statusCode).toBe(200);
      expect(exported.headers['content-type']).toContain('application/geo+json');
      expect(exported.headers['x-network-generation']).toBe('0');
      const geo = exported.json() as { type: string; 'gisalgo:network'?: unknown };
      expect(geo.type).toBe('FeatureCollection');
      expect(geo['gisalgo:network']).toBeDefined();

      const imported = await app.inject({
        method: 'POST',
        url: '/api/import/geojson',
        payload: geo,
      });
      expect(imported.statusCode).toBe(200);
      const importedBody = imported.json() as NetworkImportResponse;
      expect(importedBody).toMatchObject({
        format: 'geojson',
        generation: 1,
        diagnosticCount: 0,
        diagnostics: [],
        nodeCount: 4,
        wayCount: 3,
      });

      const plain = await app.inject({
        method: 'POST',
        url: '/api/import/geojson',
        payload: {
          type: 'FeatureCollection',
          features: [
            {
              type: 'Feature',
              geometry: {
                type: 'LineString',
                coordinates: [
                  [114.3, 30.5],
                  [114.31, 30.5],
                ],
              },
              properties: { id: 900, highway: 'residential', tags: {} },
            },
          ],
        },
      });
      expect(plain.statusCode).toBe(200);
      const plainBody = plain.json() as NetworkImportResponse;
      expect(plainBody.format).toBe('geojson');
      expect(plainBody.diagnostics.map((item) => item.code)).toContain('missing-topology');
      expect(plainBody.generation).toBe(2);
    } finally {
      await app.close();
    }
  });

  it('gisalgo-custom 导出附带稳定禁转快照并拒绝损坏输入', async () => {
    const { app } = await buildApp();
    try {
      const path = await app.inject({
        method: 'GET',
        url: `/api/path?from=${FROM_1}&to=${TO_3}&mode=car`,
      });
      expect(path.statusCode).toBe(200);

      const exported = await app.inject({ method: 'GET', url: '/api/export?format=gisalgo-custom' });
      expect(exported.statusCode).toBe(200);
      expect(exported.headers['content-type']).toContain('application/json');
      const custom = exported.json() as {
        format: string;
        version: number;
        nodes: unknown[];
        turns?: { car?: { saved: boolean; records: unknown[] } };
      };
      expect(custom).toMatchObject({ format: 'gisalgo-custom', version: 1 });
      expect(custom.turns?.car).toEqual({ saved: false, records: [] });

      const imported = await app.inject({ method: 'POST', url: '/api/import/custom', payload: custom });
      expect(imported.statusCode).toBe(200);
      expect(imported.json() as NetworkImportResponse).toMatchObject({
        format: 'gisalgo-custom',
        generation: 1,
        diagnosticCount: 0,
        diagnostics: [],
        nodeCount: 4,
      });

      const bad = await app.inject({
        method: 'POST',
        url: '/api/import/custom',
        payload: { format: 'gisalgo-custom', version: 2 },
      });
      expect(bad.statusCode).toBe(400);
      expect(bad.json()).toMatchObject({ error: { message: expect.any(String) } });

      const badExport = await app.inject({ method: 'GET', url: '/api/export?format=unknown' });
      expect(badExport.statusCode).toBe(400);
      const badFlag = await app.inject({
        method: 'GET',
        url: '/api/export?format=geojson&includeTopology=yes',
      });
      expect(badFlag.statusCode).toBe(400);
    } finally {
      await app.close();
    }
  });

  it('OSM XML 流式导入替换运行时，非法 XML 返回 400', async () => {
    const { app } = await buildApp();
    try {
      const xml =
        '<?xml version="1.0" encoding="UTF-8"?>' +
        '<osm version="0.6">' +
        '<node id="1" lat="30" lon="114"/><node id="2" lat="30" lon="114.01"/>' +
        '<way id="10"><nd ref="1"/><nd ref="2"/><tag k="highway" v="residential"/></way>' +
        '</osm>';
      const res = await app.inject({
        method: 'POST',
        url: '/api/import/osm',
        headers: { 'content-type': 'application/xml' },
        payload: xml,
      });
      expect(res.statusCode).toBe(200);
      expect(res.json() as NetworkImportResponse).toMatchObject({
        format: 'osm',
        generation: 1,
        diagnosticCount: 0,
        diagnostics: [],
        nodeCount: 2,
        edgeCount: 2,
        wayCount: 1,
      });

      const path = await app.inject({
        method: 'GET',
        url: '/api/path?from=114,30&to=114.01,30',
      });
      expect(path.statusCode).toBe(200);
      expect((path.json() as PathResponse).nodeIds).toEqual([1, 2]);

      const bad = await app.inject({
        method: 'POST',
        url: '/api/import/osm',
        headers: { 'content-type': 'application/xml' },
        payload: '<osm><node',
      });
      expect(bad.statusCode).toBe(400);
      expect(bad.json()).toMatchObject({ error: { message: expect.any(String) } });

      const exported = await app.inject({ method: 'GET', url: '/api/export?format=geojson' });
      expect(exported.headers['x-network-generation']).toBe('1');
    } finally {
      await app.close();
    }
  });
});

/* ---------- WS 广播 ---------- */

async function waitForWs(
  messages: string[],
  predicate: (message: WSMessage) => boolean,
  timeoutMs = 2000,
): Promise<WSMessage> {
  const started = Date.now();
  for (;;) {
    for (const raw of messages) {
      try {
        const parsed = JSON.parse(raw) as WSMessage;
        if (predicate(parsed)) return parsed;
      } catch {
        // 忽略非 JSON
      }
    }
    if (Date.now() - started > timeoutMs) throw new Error('等待 WS 消息超时');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe('WS network-updated 广播', () => {
  it('编辑成功后向已连接客户端推送新 generation 与规模计数', async () => {
    const { app } = await buildApp();
    await app.ready();
    const messages: string[] = [];
    const ws = await app.injectWS('/ws', {}, {
      onInit: (socket: { on: (event: string, cb: (data: unknown) => void) => void }) => {
        socket.on('message', (data: unknown) => {
          messages.push(String(data));
        });
      },
    });
    try {
      await waitForWs(messages, (msg) => msg.type === 'hello');

      const res = await app.inject({
        method: 'PUT',
        url: '/api/network/nodes/5',
        payload: { lon: 114.33, lat: 30.5 },
      });
      expect(res.statusCode).toBe(200);

      const update = await waitForWs(messages, (msg) => msg.type === 'network-updated');
      expect(update).toEqual({
        type: 'network-updated',
        payload: { generation: 1, nodeCount: 4, edgeCount: 6, wayCount: 3 },
      });
    } finally {
      ws.terminate();
      await app.close();
    }
  });
});
