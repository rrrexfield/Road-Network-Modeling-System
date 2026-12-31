/**
 * 服务端入口:装载路网 → 构建有向拓扑与图 → 注册 REST/WS,监听 3100。
 */
import Fastify from 'fastify';
import cors from '@fastify/cors';
import websocket from '@fastify/websocket';
import { fileURLToPath } from 'node:url';
import type { TrafficEvent } from '@gisalgo/shared';
import { loadNetwork } from './io/loader.js';
import { createNetworkRuntime, registerRoutes } from './api/routes.js';
import { createModalRuntimeRegistry, setActiveModalRuntimeRegistry } from './api/index.js';
import { buildTopology, createTopologyReport } from './topology/index.js';
import { Graph, computeTopologyStats } from './graph/index.js';
import { registerWeightRoutes, type StatsInput } from './weights/index.js';

const DATA_URL = new URL('../../data/derived/wuhan-roads.json', import.meta.url);
const TURNS_DB_PATH = fileURLToPath(
  new URL('../../data/derived/wuhan-turns.sqlite', import.meta.url),
);
const PORT = 3100;

/**
 * 服务端预置交通事件场景(Sprint 3 · issue #65)。
 *
 * 先用空数组:拥堵时间槽由查询串 `hour=` 启用,事件需要具体 wayId 才有意义
 * (预置场景的选取属演示标定,不在启动时凭空捏造)。`/api/path` 与 `/api/stats`
 * 共用这一份场景;查询串 `events=off` 可按次关闭。
 */
const TRAFFIC_EVENTS: readonly TrafficEvent[] = [];

async function main(): Promise<void> {
  const app = Fastify({ logger: true });
  await app.register(cors, { origin: true });
  await app.register(websocket);

  const network = loadNetwork(DATA_URL);
  app.log.info(
    `路网载入完成: nodes=${network.nodes.size.toLocaleString()} ` +
      `ways=${network.ways.length.toLocaleString()}`,
  );

  const topology = buildTopology(network.nodes, network.ways);
  const graph = new Graph(topology.nodes, topology.edges);
  const topologyStats = computeTopologyStats(graph);
  const wayHighway = new Map([...topology.ways].map(([wayId, way]) => [wayId, way.highway]));
  const report = createTopologyReport(topology);

  app.log.info(
    `拓扑组装完成: nodes=${graph.nodeCount.toLocaleString()} ` +
      `edges=${graph.edgeCount.toLocaleString()} ` +
      `ways=${topology.ways.size.toLocaleString()} ` +
      `issues=${topology.issues.length.toLocaleString()} ` +
      `excludedByDirection=${report.excludedDirectionWays.length.toLocaleString()}`,
  );

  let missingWayHighway = 0;
  for (const edge of topology.edges) {
    if (!wayHighway.has(edge.wayId)) missingWayHighway += 1;
  }
  if (missingWayHighway > 0) {
    app.log.warn(`有 ${missingWayHighway} 条边的 wayId 未找到 highway 映射,统计将按 unknown 兜底`);
  }

  // 作业二:多模态运行时按需构建(装载策略决策见 docs/多模态路网设计.md)
  const modal = createModalRuntimeRegistry(network, {
    databasePath: TURNS_DB_PATH,
    dataset: 'wuhan-current-source',
    // 节点准入诊断(issue #56):某个模态首次构建时,把受限节点与被移除的边记进日志。
    onRuntimeReady: (mode, report) => {
      if (!report.checked) {
        app.log.warn(`模态 ${mode}:未提供节点标签,节点权限未检查`);
        return;
      }
      if (report.excludedNodes.length === 0) return;
      const reasons = new Map<string, number>();
      for (const item of report.excludedNodes) {
        reasons.set(item.reason, (reasons.get(item.reason) ?? 0) + 1);
      }
      const detail = [...reasons.entries()]
        .map(([reason, count]) => `${reason}×${count}`)
        .join(', ');
      app.log.info(
        `模态 ${mode} 节点准入:排除 ${report.excludedNodes.length} 个受限节点、` +
          `${report.excludedEdgeCount} 条相邻边(${detail})`,
      );
    },
  });
  setActiveModalRuntimeRegistry(modal);
  if (modal.ready) {
    app.log.info(
      '多模态运行时已就绪:首次请求某模态时才构建该模态子图与禁转表,禁转快照写入 data/derived/wuhan-turns.sqlite',
    );
  } else {
    app.log.warn(`多模态接口暂不可用:${modal.unavailableReason ?? '派生数据不可用'}`);
  }

  const counts = {
    nodeCount: graph.nodeCount,
    edgeCount: graph.edgeCount,
    wayCount: topology.ways.size,
  };
  const pathDeps = { graph, wayHighway, trafficEvents: TRAFFIC_EVENTS };
  const statsInput: StatsInput = {
    nodes: topology.nodes,
    edges: topology.edges,
    wayHighway,
    edgeLength: (edge) => graph.edgeLength(edge.id),
    // 传全量 way 标签表以启用属性完整率(issue #23 / #47);
    // 口径为「按 way 统计」,故不能按参与构边的 way 过滤。
    ways: topology.ways,
  };
  // 作业四(issue #81):运行时编辑/导入通过此实例原子替换共享对象并递增 generation。
  const networkRuntime = createNetworkRuntime({
    network,
    counts,
    pathDeps,
    statsInput,
    modal,
    initialTopologyStats: topologyStats,
  });

  await registerRoutes(app, network, counts, pathDeps, modal, networkRuntime);
  await app.register(registerWeightRoutes, {
    network: statsInput,
    topology: topologyStats,
    events: TRAFFIC_EVENTS,
    getGeneration: () => networkRuntime.generation,
    getTopology: () => networkRuntime.topologyStats,
  });
  

  await app.listen({ port: PORT, host: '127.0.0.1' });
  // 启动后后台预热四模态路网图与默认汽车路径图（worker 执行，不阻塞主线程；MODAL_PREWARM=0 关闭）。
  if (process.env.MODAL_PREWARM !== '0') void modal.prewarm();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
