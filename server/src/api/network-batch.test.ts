import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import Fastify from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import type {
  NetworkBatchOperation,
  NetworkNodeDetail,
  NetworkWayDetail,
  NearestNetworkNodeResponse,
  NetworkEditResponse,
} from '@gisalgo/shared';
import { Graph } from '../graph/index.js';
import { rebuildNetworkTopology, type LoadedNetwork } from '../io/index.js';
import { buildTopology } from '../topology/index.js';
import { registerRoutes } from './routes.js';
import { createNetworkRuntime } from './network-runtime.js';
import { createModalRuntimeRegistry } from './modal-runtime.js';
import { isNetworkJobsWorkerActiveForTest, runRebuildJob } from './network-jobs.js';
import { fromLoadedNetwork } from '../io/index.js';

const BASE_NODES: [number, [number, number]][] = [
  [1, [30.5, 114.3]],
  [2, [30.5, 114.31]],
  [3, [30.5, 114.32]],
  [4, [30.51, 114.31]],
];

const BASE_WAYS = [
  { id: 100, highway: 'primary', tags: {}, nds: [1, 2] },
  { id: 200, highway: 'secondary', tags: {}, nds: [2, 3] },
  { id: 300, highway: 'residential', tags: {}, nds: [2, 4] },
];

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) {
    if (!resolve(directory).startsWith(resolve(tmpdir()) + sep))
      throw new Error('测试清理路径越界');
    rmSync(directory, { recursive: true });
  }
});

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
      generatedAt: '2026-12-30T00:00:00.000Z',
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

async function buildApp() {
  const network = makeNetwork();
  const topology = buildTopology(network.nodes, network.ways);
  const graph = new Graph(topology.nodes, topology.edges);
  const wayHighway = new Map([...topology.ways].map(([id, way]) => [id, way.highway]));
  const counts = { nodeCount: graph.nodeCount, edgeCount: graph.edgeCount, wayCount: topology.ways.size };
  const pathDeps = { graph, wayHighway };
  const databasePath = (() => {
    const dir = mkdtempSync(join(tmpdir(), 'gisalgo-batch-test-'));
    directories.push(dir);
    return join(dir, 'turns.sqlite');
  })();
  const modal = createModalRuntimeRegistry(network, { databasePath, dataset: 'batch-test' });
  const runtime = createNetworkRuntime({ network, counts, pathDeps, modal });
  const app = Fastify();
  await registerRoutes(app, network, counts, pathDeps, modal, runtime);
  return { app, network, runtime };
}

describe('批量编辑与详情接口', () => {
  it('批量一次创建两节点与一条道路：generation 只 +1，详情与路径立即可见', async () => {
    const { app } = await buildApp();
    const before = (await app.inject({ method: 'GET', url: '/api/health' })).json();
    const operations: NetworkBatchOperation[] = [
      { op: 'upsertNode', nodeId: -100001, input: { lon: 114.29, lat: 30.49 } },
      { op: 'upsertNode', nodeId: -100002, input: { lon: 114.28, lat: 30.49 } },
      {
        op: 'upsertWay',
        wayId: -100001,
        input: { highway: 'residential', name: '测试新路', nds: [-100001, -100002] },
      },
    ];
    const res = await app.inject({
      method: 'POST',
      url: '/api/network/batch',
      payload: { operations },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as NetworkEditResponse;
    expect(body.generation).toBe(1);
    expect(body.nodeCount).toBe(before.nodeCount + 2);
    expect(body.wayCount).toBe(before.wayCount + 1);

    const way = await app.inject({ method: 'GET', url: '/api/network/ways/-100001' });
    expect(way.statusCode).toBe(200);
    expect((way.json() as NetworkWayDetail).nds).toEqual([-100001, -100002]);

    const path = await app.inject({
      method: 'GET',
      url: '/api/path?from=114.29,30.49&to=114.28,30.49',
    });
    expect(path.statusCode).toBe(200);
    await app.close();
  });

  it('整批最终校验：先删被引用节点再删引用道路也可一次通过', async () => {
    const { app } = await buildApp();
    const res = await app.inject({
      method: 'POST',
      url: '/api/network/batch',
      payload: {
        operations: [
          { op: 'deleteNode', nodeId: 1 },
          { op: 'deleteWay', wayId: 100 },
        ],
      },
    });
    expect(res.statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/network/ways/100' })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/api/network/nodes/1' })).statusCode).toBe(404);
    await app.close();
  });

  it('批量回滚：整批中仍有道路引用被删节点时返回 409，旧运行时不变', async () => {
    const { app } = await buildApp();
    const res = await app.inject({
      method: 'POST',
      url: '/api/network/batch',
      payload: {
        operations: [
          { op: 'deleteWay', wayId: 100 },
          { op: 'deleteNode', nodeId: 2 },
        ],
      },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.message).toContain('200');
    expect((await app.inject({ method: 'GET', url: '/api/network/ways/100' })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/network/nodes/2' })).statusCode).toBe(200);
    const health = (await app.inject({ method: 'GET', url: '/api/health' })).json();
    expect(health.wayCount).toBe(3);
    await app.close();
  });

  it('并发异步编辑串行执行：generation 精确递增、不丢更新', async () => {
    const { app } = await buildApp();
    const responses = await Promise.all([
      app.inject({ method: 'PUT', url: '/api/network/nodes/1', payload: { lon: 114.3, lat: 30.501 } }),
      app.inject({ method: 'PUT', url: '/api/network/nodes/3', payload: { lon: 114.32, lat: 30.501 } }),
      app.inject({ method: 'PUT', url: '/api/network/nodes/4', payload: { lon: 114.311, lat: 30.51 } }),
    ]);
    for (const r of responses) expect(r.statusCode).toBe(200);
    const generations = responses.map((r) => r.json().generation).sort((a, b) => a - b);
    expect(generations).toEqual([1, 2, 3]);
    const node4 = (await app.inject({ method: 'GET', url: '/api/network/nodes/4' })).json();
    expect(node4.lon).toBe(114.311);
    await app.close();
  });

  it('节点详情含引用道路，批量参数非法返回 400', async () => {
    const { app } = await buildApp();
    const detail = (await app.inject({ method: 'GET', url: '/api/network/nodes/2' })).json() as NetworkNodeDetail;
    expect(detail.referencingWays.map((w) => w.wayId).sort((a, b) => a - b)).toEqual([100, 200, 300]);
    expect(detail.lon).toBeCloseTo(114.31, 6);

    const bad1 = await app.inject({ method: 'POST', url: '/api/network/batch', payload: { operations: [] } });
    expect(bad1.statusCode).toBe(400);
    const bad2 = await app.inject({
      method: 'POST',
      url: '/api/network/batch',
      payload: { operations: [{ op: 'upsertWay', wayId: 5, input: { highway: 'residential', nds: [1] } }] },
    });
    expect(bad2.statusCode).toBe(400);
    await app.close();
  });

  it('最近任意节点接口：阈值内命中，超阈值 404，非法坐标 400', async () => {
    const { app } = await buildApp();
    const ok = await app.inject({
      method: 'GET',
      url: '/api/network/nodes/nearest?lon=114.30001&lat=30.5',
    });
    expect(ok.statusCode).toBe(200);
    const node = ok.json() as NearestNetworkNodeResponse;
    expect(node.nodeId).toBe(1);
    expect(node.distanceMeters).toBeGreaterThan(0);

    const miss = await app.inject({
      method: 'GET',
      url: '/api/network/nodes/nearest?lon=115&lat=30.5&maxDistanceM=50',
    });
    expect(miss.statusCode).toBe(404);
    const bad = await app.inject({
      method: 'GET',
      url: '/api/network/nodes/nearest?lon=999&lat=30.5',
    });
    expect(bad.statusCode).toBe(400);
    await app.close();
  });
});

describe('后台 worker 重建与同步重建一致性', () => {
  it('runRebuildJob 与主线程 rebuildNetworkTopology + Graph 结果逐位一致', async () => {
    const network = makeNetwork();
    const document = fromLoadedNetwork(network);
    document.nodes.set(-1, [30.52, 114.4]);
    document.nodes.set(-2, [30.521, 114.401]);
    document.ways.push({ id: -10, highway: 'primary', tags: {}, nds: [-1, -2] });

    const sync = rebuildNetworkTopology(document);
    const syncGraph = new Graph(sync.base.nodes, sync.base.edges);
    const workerResult = await runRebuildJob(document);
    expect(isNetworkJobsWorkerActiveForTest()).toBe(true);

    expect(workerResult.graph.nodeCount).toBe(syncGraph.nodeCount);
    expect(workerResult.graph.edgeCount).toBe(syncGraph.edgeCount);
    expect(workerResult.topologyNodes).toEqual(sync.base.nodes);
    for (const id of syncGraph.nodes()) {
      expect(workerResult.graph.coordinates(id)).toEqual(syncGraph.coordinates(id));
    }
    for (const eid of [...syncGraph.edges()].map((e) => e.id)) {
      expect(workerResult.graph.edgeLength(eid)).toBe(syncGraph.edgeLength(eid));
    }
    expect(workerResult.loaded.geojson.features.length).toBe(sync.loaded.geojson.features.length);
  });
});
