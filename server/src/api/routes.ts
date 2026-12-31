/**
 * REST + WebSocket 路由。
 */
import type { FastifyInstance } from 'fastify';
import type {
  CompressionReportResponse,
  HealthResponse,
  NetworkGenerationInfo,
  PathResponse,
  PathResult,
  TrafficEvent,
  TravelMode,
  WeightProfile,
  WSMessage,
} from '@gisalgo/shared';
import type { LoadedNetwork } from '../io/loader.js';
import {
  astar,
  compressEdgeWeight,
  createHaversineHeuristic,
  dijkstra,
  dijkstraWithTurnRestrictions,
  type AStarTrace,
  type EdgeWeightFn,
  type Graph,
  type HeuristicFn,
  type ReadonlyAdjacency,
  type TurnRestrictionPredicate,
} from '../graph/index.js';
import {
  BIKE_SPEED_KMH,
  createModeEdgeWeight,
  DEFAULT_SPEED_KMH,
  effectiveModeSpeedKmh,
  normalizeCongestionProfile,
  normalizeWeightProfile,
  parseTrafficParams,
  parseWeightProfileParams,
  UNKNOWN_HIGHWAY,
  WALK_SPEED_KMH,
  type TrafficConditions,
} from '../weights/index.js';
import { registerModalRoutes, parseMode } from './modal-routes.js';
import { findMultimodalPath, parseModeSequence, snapToNode } from './multimodal-path.js';
import { type CompressionView, type ModalRuntimeRegistry } from './modal-runtime.js';
import { registerNetworkRoutes } from './network-routes.js';
import type { NetworkRuntime } from './network-runtime.js';

export { createNetworkRuntime } from './network-runtime.js';

interface WsLike {
  send(data: string): void;
  on(event: string, cb: (data: unknown) => void): void;
}

/** 当前装载图的规模计数(有向边口径,与 shared 的 HealthResponse 一致)。 */
export interface NetworkCounts {
  nodeCount: number;
  edgeCount: number;
  wayCount: number;
}

/** 路径查询所需的图依赖;不传则不注册 /api/path。 */
export interface PathDeps {
  graph: Graph;
  /** wayId → highway 等级,供时间权重查表 */
  wayHighway: ReadonlyMap<number, string>;
  /**
   * 服务端预置事件场景（Sprint 3 · issue #65）。
   *
   * 与 `/api/stats` 的 `registerWeightRoutes({ events })` 共用同一份场景；
   * 缺省或空数组表示没有预置事件（查询串 `hour=` 仍启用拥堵时间槽）。
   */
  trafficEvents?: readonly TrafficEvent[];
}

/** 解析 "lon,lat" 形式的查询参数;非法返回 null。 */
export function parseLonLat(raw: string | undefined): [number, number] | null {
  if (raw === undefined) return null;
  const parts = raw.split(',');
  if (parts.length !== 2) return null;
  const lon = Number(parts[0]);
  const lat = Number(parts[1]);
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) return null;
  if (lon < -180 || lon > 180 || lat < -90 || lat > 90) return null;
  return [lon, lat];
}

/**
 * 解析 `compressed` 查询参数（作业三）。
 *
 * @returns 缺省 `false`；`1/true` 为真、`0/false` 为假；其它值返回 null（由调用方报 400）。
 * @remarks 用显式白名单而不是 truthy 判断，避免 `compressed=yes` 被静默当作关闭。
 */
export function parseCompressedFlag(raw: unknown): boolean | null {
  if (raw === undefined) return false;
  if (raw === '1' || raw === 'true') return true;
  if (raw === '0' || raw === 'false') return false;
  return null;
}

/** 路径求解算法；缺省 dijkstra（保持既有行为）。 */
export function parseAlgorithm(raw: unknown): 'dijkstra' | 'astar' | null {
  if (raw === undefined) return 'dijkstra';
  if (raw === 'dijkstra' || raw === 'astar') return raw;
  return null;
}

/** 是否记录 A* 搜索轨迹；缺省关闭。 */
export function parseTraceFlag(raw: unknown): boolean | null {
  if (raw === undefined) return false;
  if (raw === '1' || raw === 'true') return true;
  if (raw === '0' || raw === 'false') return false;
  return null;
}

/**
 * 时间权重下的速度上界（米/秒），供 A* 启发式使用。
 *
 * 有效速度 = (覆盖限速 ?? 模态默认限速) × 全局速度系数 ÷ 拥堵系数 × 事件乘子。
 * 取各等级与覆盖下的最大有效速度；拥堵系数可能 < 1（畅通快于限速），故再除以
 * 最小拥堵系数（截到 1）与最大事件乘子（>1 才计入）。得到的是任意边速度的上界，
 * 因而 `h = 球面距离 / 上界` 可采纳。计算异常一律回退 0（h=0 恒可采纳）。
 */
function maxTimeMetricSpeedMps(
  mode: TravelMode,
  profile: WeightProfile,
  traffic: TrafficConditions | undefined,
): number {
  const highways = new Set<string>([
    ...Object.keys(DEFAULT_SPEED_KMH),
    ...Object.keys(WALK_SPEED_KMH),
    ...Object.keys(BIKE_SPEED_KMH),
    ...Object.keys(profile.speedOverridesKmh),
    UNKNOWN_HIGHWAY,
    'busway',
  ]);
  let maxKmh = 0;
  for (const highway of highways) {
    maxKmh = Math.max(maxKmh, effectiveModeSpeedKmh(mode, highway, profile));
  }
  if (!Number.isFinite(maxKmh) || maxKmh <= 0) return 0;

  let speedMultiplier = 1;
  if (traffic?.congestion !== undefined) {
    const congestion = normalizeCongestionProfile(traffic.congestion);
    const minCurve = Math.min(...congestion.curve.map(([, factor]) => factor));
    const sensitivities = Object.values(congestion.highwaySensitivity);
    const minSensitivity = sensitivities.length === 0 ? 1 : Math.min(...sensitivities);
    const minDivisor = Math.min(1, minCurve * minSensitivity);
    if (!Number.isFinite(minDivisor) || minDivisor <= 0) return 0;
    speedMultiplier /= minDivisor;
  }
  for (const event of traffic?.events ?? []) {
    const factor = event.speedFactor;
    if (typeof factor === 'number' && Number.isFinite(factor) && factor > 1) {
      speedMultiplier *= factor;
    }
  }

  const maxMps = (maxKmh * speedMultiplier) / 3.6;
  return Number.isFinite(maxMps) && maxMps > 0 ? maxMps : 0;
}

/**
 * 构造 A* 启发式。
 *
 * 距离口径用 `h = 球面距离`；时间口径必须显式给出速度上界——graph 模块的缺省
 * 启发式是距离域，对秒权重会高估并破坏最优性。
 */
function aStarHeuristic(
  graph: ReadonlyAdjacency,
  target: number,
  mode: TravelMode,
  profile: WeightProfile,
  traffic: TrafficConditions | undefined,
): HeuristicFn {
  if (profile.metric !== 'time') return createHaversineHeuristic(graph, target, 1);
  return createHaversineHeuristic(graph, target, maxTimeMetricSpeedMps(mode, profile, traffic));
}

/** 首次构建压缩图时记录规模与耗时（命中缓存不打印，避免请求日志噪声）。 */
function logCompressionBuild(
  log: { info: (message: string) => void },
  mode: TravelMode,
  view: CompressionView,
): void {
  const { stats } = view;
  log.info(
    `模态 ${mode} 压缩图构建完成: ${view.buildMs} ms, ` +
      `节点 ${stats.originalNodeCount.toLocaleString()} → ${stats.compressedNodeCount.toLocaleString()}, ` +
      `有向边 ${stats.originalEdgeCount.toLocaleString()} → ${stats.compressedEdgeCount.toLocaleString()}, ` +
      `保留节点 ${view.protectedNodeCount.toLocaleString()}`,
  );
}

/**
 * 把经纬度吸附到最近的图节点。
 *
 * 实现位于 `multimodal-path.ts`(跨模态路径同样需要吸附),此处转出以保持既有引用不变。
 */
export { snapToNode } from './multimodal-path.js';

export async function registerRoutes(
  app: FastifyInstance,
  network: LoadedNetwork,
  counts: NetworkCounts,
  pathDeps?: PathDeps,
  modal?: ModalRuntimeRegistry,
  networkRuntime?: NetworkRuntime,
): Promise<void> {
  // 统一错误形状:契约规定错误响应为 { error: { message } }
  app.setErrorHandler((error, request, reply) => {
    const statusCode = (error as { statusCode?: unknown }).statusCode;
    const status = typeof statusCode === 'number' ? statusCode : 500;
    if (status >= 500) {
      request.log.error({ err: error }, '请求处理失败');
      return reply.code(500).send({ error: { message: '服务器内部错误' } });
    }
    const message = error instanceof Error ? error.message : String(error);
    return reply.code(status).send({ error: { message } });
  });
  app.setNotFoundHandler((request, reply) =>
    reply.code(404).send({ error: { message: `未知路由:${request.method} ${request.url}` } }),
  );

  app.get('/api/health', (): HealthResponse => ({
    status: 'ok',
    nodeCount: counts.nodeCount,
    edgeCount: counts.edgeCount,
    wayCount: counts.wayCount,
    uptime: Math.round(process.uptime()),
  }));

  // 不带 mode 时行为与作业一完全一致;带 mode 时返回该模态实际可通行的道路
  app.get('/api/network', async (request, reply) => {
    const raw = (request.query as { mode?: unknown }).mode;
    if (raw === undefined) return network.geojson;
    const mode = parseMode(raw);
    if (mode === null) {
      return reply
        .code(400)
        .send({ error: { message: 'mode 必须是 car / walk / bike / bus 之一' } });
    }
    if (modal === undefined) {
      return reply.code(501).send({ error: { message: '多模态路网未启用' } });
    }
    if (!modal.ready) {
      return reply
        .code(503)
        .send({ error: { message: modal.unavailableReason ?? '派生数据不可用' } });
    }
    // 预先序列化的 JSON 字符串:避免每次请求重复 stringify 整个路网
    return reply.type('application/json').send(await modal.featuresJsonAsync(mode));
  });

  app.get('/api/modal-status', () =>
    modal !== undefined
      ? modal.getStatus()
      : { phase: 'idle' as const, current: null, completed: [] as string[] },
  );

  if (pathDeps !== undefined) {
    app.get('/api/path', async (request, reply) => {
      // 每次请求读取当前图引用：编辑/导入会就地替换 pathDeps.graph / wayHighway。
      const baseGraph = pathDeps.graph;
      const baseWayHighway = pathDeps.wayHighway;
      const query = request.query as {
        from?: string;
        to?: string;
        metric?: string;
        mode?: unknown;
        modes?: unknown;
        compressed?: unknown;
        algorithm?: unknown;
        trace?: unknown;
      };

      const fromPoint = parseLonLat(query.from);
      const toPoint = parseLonLat(query.to);
      if (fromPoint === null || toPoint === null) {
        return reply.code(400).send({
          error: { message: 'from / to 需为 "经度,纬度"，例如 from=114.305,30.593' },
        });
      }

      // 作业四(issue #81/#82):A* 与搜索轨迹。校验放在模态/运行时检查之前,
      // 保证非法组合即使没有多模态运行时也返回明确的 400。
      const algorithm = parseAlgorithm(query.algorithm);
      if (algorithm === null) {
        return reply.code(400).send({ error: { message: 'algorithm 只接受 dijkstra / astar' } });
      }
      const traceRequested = parseTraceFlag(query.trace);
      if (traceRequested === null) {
        return reply.code(400).send({ error: { message: 'trace 只接受 1/0/true/false' } });
      }
      if (traceRequested && algorithm !== 'astar') {
        return reply
          .code(400)
          .send({ error: { message: 'trace 需要与 algorithm=astar 同时使用' } });
      }
      if (algorithm === 'astar' && query.modes !== undefined) {
        return reply.code(400).send({
          error: { message: 'algorithm=astar 不能与 modes 同时使用:跨模态路径由独立求解器计算' },
        });
      }

      // 权重配置:优化目标由 metric 决定(缺省最短距离,与作业一一致);
      // 速度系数与等级限速覆盖来自查询串(issue #45:权重面板的全局参数作用于路径与统计)。
      const profile = normalizeWeightProfile({
        ...parseWeightProfileParams(query as Record<string, unknown>),
        metric: query.metric === 'time' ? ('time' as const) : ('distance' as const),
      });

      // 交通条件(Sprint 3 · issue #65):`hour=` 启用拥堵时间槽,缺省不启用(零行为变化);
      // 与 /api/stats 共用 parseTrafficParams 的解析口径。
      const traffic = parseTrafficParams(query as Record<string, unknown>, pathDeps.trafficEvents);

      // 压缩图开关(作业三 · issue #69):只对单模态 mode 有意义,基础图没有运行时/版本/保留集。
      const compressedRequested = parseCompressedFlag(query.compressed);
      if (compressedRequested === null) {
        return reply.code(400).send({ error: { message: 'compressed 只接受 1/0/true/false' } });
      }
      if (traceRequested && compressedRequested) {
        return reply.code(400).send({
          error: { message: 'trace 不能与 compressed 同时使用:压缩图边 id 为合成 id,轨迹不可解释' },
        });
      }
      if (compressedRequested && query.modes !== undefined) {
        return reply
          .code(400)
          .send({ error: { message: 'compressed 不能与 modes 同时使用:压缩图只用于单模态路径' } });
      }
      if (compressedRequested && query.mode === undefined) {
        return reply
          .code(400)
          .send({ error: { message: 'compressed 需要同时指定 mode:基础图没有模态压缩图' } });
      }

      // 跨模态路径(issue #34):modes 是有序模态序列,例如 modes=car,walk。
      // 与单模态的 mode 参数互斥——两者语义不同,混用无法判定该走哪套路网。
      if (query.modes !== undefined) {
        if (query.mode !== undefined) {
          return reply
            .code(400)
            .send({ error: { message: 'mode 与 modes 不可同时使用:mode 是单模态,modes 是跨模态序列' } });
        }
        const modes = parseModeSequence(query.modes);
        if (modes === null || modes.length < 2) {
          return reply.code(400).send({
            error: { message: 'modes 需为至少两个不同的交通模态,例如 modes=car,walk' },
          });
        }
        if (modal === undefined) {
          return reply.code(501).send({ error: { message: '多模态路网未启用' } });
        }
        if (!modal.ready) {
          return reply
            .code(503)
            .send({ error: { message: modal.unavailableReason ?? '派生数据不可用' } });
        }
        try {
          for (const mode of modes) await modal.runtimeAsync(mode);
          const result = findMultimodalPath(modes, fromPoint, toPoint, {
            registry: modal,
            network,
            profile,
          });
          if (result === null) {
            return reply.code(404).send({
              error: { message: '起点与终点之间不存在可行的跨模态路径(无可用换乘连接或不可达)' },
            });
          }
          return result.body;
        } catch (error) {
          request.log.error({ err: error }, '跨模态路径求解失败');
          return reply.code(500).send({ error: { message: '跨模态路径求解失败' } });
        }
      }

      // 缺省走基础图（无禁转，与作业一一致）；显式给 mode 走该模态子图并应用禁转判定。
      // 禁转边对与边 ID 都只在所属模态内有效，故必须用同一模态的图 + 禁转服务（issue #38）。
      let activeGraph: ReadonlyAdjacency = baseGraph;
      let activeWayHighway = baseWayHighway;
      // 边权按当前模态取速度：缺省为 car（基础图沿用汽车限速表，行为不变），
      // 显式 mode 时走该模态的速度表（issue #47）。
      let activeMode: TravelMode = 'car';
      let isTurnForbidden: TurnRestrictionPredicate | undefined;
      let compressionView: CompressionView | undefined;
      let turnVersion = 0;
      if (query.mode !== undefined) {
        const mode = parseMode(query.mode);
        if (mode === null) {
          return reply
            .code(400)
            .send({ error: { message: 'mode 必须是 car / walk / bike / bus 之一' } });
        }
        if (modal === undefined) {
          return reply.code(501).send({ error: { message: '多模态路网未启用' } });
        }
        if (!modal.ready) {
          return reply
            .code(503)
            .send({ error: { message: modal.unavailableReason ?? '派生数据不可用' } });
        }
        const runtime = await modal.runtimeAsync(mode);
        activeGraph = runtime.graph;
        activeWayHighway = runtime.wayHighway;
        activeMode = mode;
        isTurnForbidden = (via, from, to) => runtime.service.isForbidden(via, from, to);
        if (compressedRequested) {
          const { view, fresh } = await runtime.compressedViewAsync();
          compressionView = view;
          turnVersion = view.turnVersion;
          if (fresh) logCompressionBuild(request.log, mode, view);
        }
      }

      const startId = snapToNode(activeGraph, fromPoint[0], fromPoint[1]);
      const endId = snapToNode(activeGraph, toPoint[0], toPoint[1]);
      if (startId === null || endId === null) {
        return reply.code(404).send({ error: { message: '路网中没有可吸附的节点' } });
      }

      // metric=time 走 D 的时间权重(里程/有效限速),distance 走里程;
      // 速度来源按当前模态取值(issue #47):car 沿用汽车限速表,walk/bike/bus 用模态速度表。
      // traffic 缺省为 undefined,与 Sprint 2 逐位一致。
      const weight: EdgeWeightFn = createModeEdgeWeight(
        { nodes: network.nodes, wayHighway: activeWayHighway },
        activeMode,
        profile,
        traffic,
      );

      let result: PathResult;
      let trace: AStarTrace | undefined;
      let responseNodeIds: number[];
      let responseEdgeIds: number[];
      let compressionApplied = false;
      if (
        compressionView !== undefined &&
        compressionView.graph.hasNode(startId) &&
        compressionView.graph.hasNode(endId)
      ) {
        // 压缩图:合成边 id 不能直接进禁转表,映射为压缩边内首/末原图边
        // (via 节点全部在保留集,压缩边不会跨过 via)。
        const cg = compressionView.graph;
        const forbidden: TurnRestrictionPredicate = (via, fromEdgeId, toEdgeId) =>
          isTurnForbidden!(
            via,
            cg.edge(fromEdgeId)!.originalEdgeIds.at(-1)!,
            cg.edge(toEdgeId)!.originalEdgeIds[0]!,
          );
        const compressedWeight = compressEdgeWeight(cg, weight) as EdgeWeightFn;
        // trace 与 compressed 已在入口互斥:压缩边 id 无法对应回放图层。
        result =
          algorithm === 'astar'
            ? astar(
                cg,
                startId,
                endId,
                forbidden,
                compressedWeight,
                aStarHeuristic(cg, endId, activeMode, profile, traffic),
              )
            : dijkstraWithTurnRestrictions(cg, startId, endId, forbidden, compressedWeight);
        const expanded = cg.expandPath(result.nodeIds, result.edgeIds);
        responseNodeIds = expanded.nodeIds;
        responseEdgeIds = expanded.edgeIds;
        compressionApplied = true;
      } else if (algorithm === 'astar') {
        // 端点落在被压缩节点上时透明回退原图,避免吸附到很远的保留节点导致路径失真。
        const astarResult = astar(
          activeGraph,
          startId,
          endId,
          isTurnForbidden,
          weight,
          aStarHeuristic(activeGraph, endId, activeMode, profile, traffic),
          traceRequested ? true : undefined,
        );
        result = astarResult;
        trace = astarResult.trace;
        responseNodeIds = result.nodeIds;
        responseEdgeIds = result.edgeIds;
      } else {
        // 端点落在被压缩节点上时透明回退原图,避免吸附到很远的保留节点导致路径失真。
        result =
          isTurnForbidden === undefined
            ? dijkstra(baseGraph, startId, endId, weight)
            : dijkstraWithTurnRestrictions(activeGraph, startId, endId, isTurnForbidden, weight);
        responseNodeIds = result.nodeIds;
        responseEdgeIds = result.edgeIds;
      }

      // 不可达时返回 Infinity + 空序列;REST 层转成 404 而不是下发 Infinity
      if (result.nodeIds.length === 0) {
        return reply.code(404).send({ error: { message: '起点与终点之间不可达' } });
      }

      const coordinates: [number, number][] = [];
      for (const nodeId of responseNodeIds) {
        const c = activeGraph.coordinates(nodeId);
        if (c !== undefined) coordinates.push([c[1], c[0]]);
      }

      const start = activeGraph.coordinates(startId);
      const end = activeGraph.coordinates(endId);
      if (start === undefined || end === undefined) {
        return reply.code(500).send({ error: { message: '节点坐标缺失' } });
      }

      const body: PathResponse = {
        distance: result.distance,
        nodeIds: responseNodeIds,
        edgeIds: responseEdgeIds,
        from: [start[1], start[0]],
        to: [end[1], end[0]],
        coordinates,
      };
      if (compressedRequested) {
        body.compression = { applied: compressionApplied, turnVersion };
      }
      if (traceRequested && trace !== undefined) {
        // graph 模块的类型以 `path` 命名最终路径,shared 契约冻结为 `finalPath`。
        body.trace = {
          steps: trace.steps,
          frontiers: trace.frontiers,
          finalPath: trace.path,
          expandedEdges: trace.expandedEdges,
          poppedEntries: trace.poppedEntries,
          elapsedMs: trace.elapsedMs,
        };
      }
      return body;
    });
  }

  // 作业三(issue #69):压缩图统计。首次请求会触发该模态的压缩构建(约数秒),
  // 之后按 (mode, 禁转表版本号) 命中运行时实例上的缓存。
  app.get('/api/compression', async (request, reply) => {
    if (modal === undefined) {
      return reply.code(501).send({ error: { message: '多模态路网未启用' } });
    }
    const mode = parseMode((request.query as { mode?: unknown }).mode);
    if (mode === null) {
      return reply
        .code(400)
        .send({ error: { message: 'mode 必须是 car / walk / bike / bus 之一' } });
    }
    if (!modal.ready) {
      return reply
        .code(503)
        .send({ error: { message: modal.unavailableReason ?? '派生数据不可用' } });
    }
    const { view, fresh } = await modal
      .runtimeAsync(mode)
      .then((runtime) => runtime.compressedViewAsync());
    if (fresh) logCompressionBuild(request.log, mode, view);
    const body: CompressionReportResponse = {
      mode,
      turnVersion: view.turnVersion,
      protectedNodeCount: view.protectedNodeCount,
      buildMs: view.buildMs,
      cached: !fresh,
      stats: view.stats,
    };
    return body;
  });

  if (modal !== undefined) {
    // 作业二:转换点与转向限制读写(issue #24 冻结的契约)
    await registerModalRoutes(app, modal);
  }

  const wsClients = new Set<WsLike>();
  const broadcastMessage = (message: WSMessage): void => {
    if (wsClients.size === 0) return;
    const data = JSON.stringify(message);
    for (const client of wsClients) {
      try {
        client.send(data);
      } catch {
        wsClients.delete(client);
      }
    }
  };
  const broadcastNetworkUpdate = (info: NetworkGenerationInfo): void => {
    broadcastMessage({ type: 'network-updated', payload: info });
  };
  const broadcastNetworkUpdating = (info: NetworkGenerationInfo): void => {
    broadcastMessage({
      type: 'network-updating',
      payload: { generation: info.generation, stage: 'rebuilding' },
    });
  };
  if (networkRuntime !== undefined) {
    // 作业四(issue #81/#83):导入/导出与在线编辑;变更后推送 WS `network-updated`。
    await registerNetworkRoutes(app, networkRuntime, broadcastNetworkUpdate, broadcastNetworkUpdating);
  }

  app.get('/ws', { websocket: true }, (connection) => {
    // @fastify/websocket v11 直接传入 WebSocket;v10 为 SocketStream 包装,此处兼容两种形态
    const ws: WsLike =
      (connection as unknown as { socket?: WsLike }).socket ?? (connection as unknown as WsLike);
    wsClients.add(ws);
    ws.on('close', () => {
      wsClients.delete(ws);
    });

    const hello: WSMessage = {
      type: 'hello',
      payload: {
        nodeCount: counts.nodeCount,
        edgeCount: counts.edgeCount,
        wayCount: counts.wayCount,
      },
    };
    ws.send(JSON.stringify(hello));

    ws.on('message', (data) => {
      try {
        const msg = JSON.parse(String(data)) as WSMessage;
        if (msg.type === 'ping') {
          const pong: WSMessage = { type: 'pong', payload: { t: msg.payload.t } };
          ws.send(JSON.stringify(pong));
        }
      } catch {
        // 忽略非 JSON 消息
      }
    });
  });
}
