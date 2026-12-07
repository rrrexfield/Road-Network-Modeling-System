import type { PathResult } from '@gisalgo/shared';
import { PriorityQueue } from './priority-queue.js';
import type { EdgeWeightFn } from './dijkstra.js';
import { haversine } from './graph.js';
import type { ReadonlyAdjacency } from './adjacency-view.js';
import type { TurnRestrictionPredicate } from './turn-restricted-dijkstra.js';

/** 起点无入边的哨兵：起点的出边不受任何转向限制，故以 -1 表示“无入边”。 */
const NO_INCOMING_EDGE = -1;

/**
 * 启发式函数：节点 id → 到终点的代价下界，量纲与边权一致。
 * 必须可采纳（admissible）且建议一致（consistent），否则 A* 可能返回次优解。
 */
export type HeuristicFn = (nodeId: number) => number;

/** 单步轨迹：一个被结算的状态（入边）。 */
export interface AStarTraceStep {
  /** 结算序号（第几个被结算的入边，从 1 起）。 */
  step: number;
  /** 本步结算的入边 id；当前节点 = 该入边的 to。 */
  edgeId: number;
  /** 当前节点 id。 */
  nodeId: number;
  /** g：起点到当前节点的已走代价。 */
  g: number;
  /** h：当前节点到终点的启发式下界。 */
  h: number;
  /** f = g + h。 */
  f: number;
}

/** frontier 快照：按 `frontierEvery` 采样的优先队列状态。 */
export interface AStarFrontierSnapshot {
  /** 对应的结算序号。 */
  step: number;
  /** 采样时优先队列元素数（含惰性删除的过期条目）。 */
  queueSize: number;
  /** f 最小的前 `frontierSize` 个元素，按 f 升序。 */
  top: { edgeId: number; f: number }[];
}

/** 搜索轨迹。开启 `trace` 后返回；所有字段对相同输入完全确定（仅 `elapsedMs` 非确定性）。 */
export interface AStarTrace {
  /** 结算顺序（访问顺序）：每一步的 g/h/f。 */
  steps: AStarTraceStep[];
  /** frontier 快照（按 `frontierEvery` 采样，数量 ≤ `maxFrontierSnapshots`）。 */
  frontiers: AStarFrontierSnapshot[];
  /** 最终路径（与 `PathResult` 同口径）。 */
  path: PathResult;
  /** 被结算（弹出且未过期）的有向边数。 */
  expandedEdges: number;
  /** 优先队列累计弹出条目数（含惰性删除的过期条目）。 */
  poppedEntries: number;
  /** 墙钟耗时（毫秒），唯一非确定性字段。 */
  elapsedMs: number;
}

/** 轨迹采样选项；所有字段可选，缺省走默认口径。 */
export interface AStarTraceOptions {
  /** steps 记录上限；超过后停止记录 steps（仍累计 expandedEdges、记录 frontiers）。默认 10000，0 表示不记录 steps。 */
  maxSteps?: number;
  /** 每 N 步采样一次 frontier；默认 1。 */
  frontierEvery?: number;
  /** frontier 快照数量上限；默认 1000。 */
  maxFrontierSnapshots?: number;
  /** 每个 frontier 快照记录 f 最小的元素数；默认 16。 */
  frontierSize?: number;
}

/** A* 结果：在 `PathResult` 上追加可选轨迹。 */
export interface AStarResult extends PathResult {
  /** 搜索轨迹；未开启 trace 时缺省。 */
  trace?: AStarTrace;
}

/** 默认边权：端点 Haversine 球面长度（米），按坐标现算，与 `dijkstraWithTurnRestrictions` 一致。 */
function defaultEdgeWeight(graph: ReadonlyAdjacency): EdgeWeightFn {
  return (e) => {
    const a = graph.coordinates(e.from);
    const b = graph.coordinates(e.to);
    if (a === undefined || b === undefined) return Infinity;
    return haversine(a, b);
  };
}

/**
 * 构造球面距离启发式：`h(node) = haversine(node, target) / maxSpeedMetersPerSecond`。
 *
 * 是“球面距离 / 最大速度”的可采纳下界：
 * - 距离域（`maxSpeedMetersPerSecond = 1`，缺省）：`h = haversine`，与默认边权（米）同域；
 * - 时间域（边权为通行时间，`maxSpeedMetersPerSecond` 取全网边速度上界）：任意边的通行时间
 *   `≥ haversine(边) / maxSpeed`，故 `h` 是剩余代价的下界。
 *
 * ## 一致性与可采纳性
 *
 * haversine 是球面度量，满足三角不等式：`haversine(u,t) ≤ haversine(u,v) + haversine(v,t)`。
 * 对常数 `vmax > 0`，`h(u) = haversine(u,t)/vmax ≤ haversine(u,v)/vmax + haversine(v,t)/vmax ≤ w(u,v) + h(v)`
 * （其中 `w(u,v) ≥ haversine(u,v)/vmax`），故 `h` 一致（consistent）⇒ 可采纳（admissible）。
 * 一致启发式下 A* 无需 reopen，首次结算目标状态即得最优解，且结算数不多于 Dijkstra。
 *
 * @param graph 只读邻接视图（坐标来源）。
 * @param target 终点节点 id（`h(target) = 0`）。
 * @param maxSpeedMetersPerSecond 全网边速度上界（米/秒）。**必须是上界**，否则 h 高估、破坏最优性；
 *   缺省 1 表示距离域。非正数时回退为 0（0 恒为合法下界）。
 * @remarks 坐标缺失的节点保守返回 0（0 恒为可采纳下界），不破坏最优性。
 */
export function createHaversineHeuristic(
  graph: ReadonlyAdjacency,
  target: number,
  maxSpeedMetersPerSecond = 1,
): HeuristicFn {
  return (nodeId) => {
    const c = graph.coordinates(nodeId);
    const t = graph.coordinates(target);
    if (c === undefined || t === undefined) return 0;
    if (!(maxSpeedMetersPerSecond > 0)) return 0;
    return haversine(c, t) / maxSpeedMetersPerSecond;
  };
}

/**
 * A* 最短路径（边扩展状态空间 + 转向限制），支持可解释搜索轨迹。
 *
 * ## 与 `dijkstraWithTurnRestrictions` 的关系
 *
 * 状态空间、禁转判定、路径重建与 `dijkstraWithTurnRestrictions` 逐行同构，唯一差异是
 * 优先队列 key 由 `g` 换成 `f = g + h(node)`（`node` 为入边的末端节点）。起点出边直接入队
 * （key = weight(e) + h(e.to)），松弛出边 `out` 时 key = `du + weight(out) + h(out.to)`；
 * 终止条件不变：首次结算到末端为目标节点的入边即止。
 *
 * 缺省启发式为 `createHaversineHeuristic(graph, target)`（距离域，与缺省边权同域），
 * 结果与 `dijkstraWithTurnRestrictions` 的最优代价一致（平局解的具体边序列可能不同）。
 * `CompressedGraph` 实现 `ReadonlyAdjacency`，本函数可直接在其上运行；压缩图边权用
 * `compressEdgeWeight` 或 `(e) => e.distance`，启发式在压缩图保留节点上算 haversine 仍一致。
 *
 * @param graph 只读邻接视图（`Graph`、`createAdjacencyView` 或 `CompressedGraph`）。
 * @param source 起点节点 id。
 * @param target 终点节点 id。
 * @param isTurnForbidden 禁转判定；缺省全部允许。
 * @param weight 边权函数；默认端点 Haversine 距离（米）。
 * @param heuristic 启发式下界；默认 `createHaversineHeuristic(graph, target)`。
 * @param trace 是否记录轨迹；`true` 用默认采样口径，传 `AStarTraceOptions` 覆盖；缺省关闭（零额外开销）。
 * @returns 路径与总代价（与 `PathResult` 同口径），开启 trace 时附 `trace`。
 * @remarks 复杂度 O((V+E) log E)（同 Dijkstra）；一致启发式下结算数不增。轨迹字段
 *   确定性可复现（无随机性），仅 `elapsedMs` 非确定性；内存上限
 *   O(maxSteps + maxFrontierSnapshots · frontierSize)。
 */
export function astar(
  graph: ReadonlyAdjacency,
  source: number,
  target: number,
  isTurnForbidden?: TurnRestrictionPredicate,
  weight?: EdgeWeightFn,
  heuristic?: HeuristicFn,
  trace?: AStarTraceOptions | boolean,
): AStarResult {
  const edgeWeight = weight ?? defaultEdgeWeight(graph);
  const forbidden = isTurnForbidden ?? (() => false);
  const h = heuristic ?? createHaversineHeuristic(graph, target);

  const doTrace = trace !== undefined && trace !== false;
  const opts: AStarTraceOptions = typeof trace === 'object' && trace !== null ? trace : {};
  const maxSteps = opts.maxSteps ?? 10000;
  const frontierEvery = Math.max(1, opts.frontierEvery ?? 1);
  const maxFrontierSnapshots = opts.maxFrontierSnapshots ?? 1000;
  const frontierSize = Math.max(1, opts.frontierSize ?? 16);

  const startedAt = doTrace ? performance.now() : 0;

  const finish = (
    path: PathResult,
    steps: AStarTraceStep[],
    frontiers: AStarFrontierSnapshot[],
    expandedEdges: number,
    poppedEntries: number,
  ): AStarResult => {
    if (!doTrace) return path;
    return {
      ...path,
      trace: {
        steps,
        frontiers,
        path,
        expandedEdges,
        poppedEntries,
        elapsedMs: performance.now() - startedAt,
      },
    };
  };

  if (!graph.hasNode(source) || !graph.hasNode(target)) {
    return finish({ distance: Infinity, nodeIds: [], edgeIds: [] }, [], [], 0, 0);
  }
  if (source === target) {
    return finish({ distance: 0, nodeIds: [source], edgeIds: [] }, [], [], 0, 0);
  }

  /** 入边 id → 到达该入边末端节点的最短代价 */
  const dist = new Map<number, number>();
  /** 入边 id → 前一条入边 id（起点出边为 NO_INCOMING_EDGE） */
  const parentEdge = new Map<number, number>();
  const settled = new Set<number>();
  const pq = new PriorityQueue<number>();

  const steps: AStarTraceStep[] = [];
  const frontiers: AStarFrontierSnapshot[] = [];
  let expandedEdges = 0;
  let poppedEntries = 0;
  let stepCount = 0;

  // 起点：所有出边都可直接驶入，不受转向限制（尚无入边）。
  for (const e of graph.outEdges(source)) {
    const d = edgeWeight(e);
    if (!Number.isFinite(d)) continue;
    dist.set(e.id, d);
    parentEdge.set(e.id, NO_INCOMING_EDGE);
    pq.push(d + h(e.to), e.id);
  }

  let arrivedEdge: number | undefined;
  while (pq.size > 0) {
    const inEdge = pq.pop()!.value;
    poppedEntries += 1;
    if (settled.has(inEdge)) continue;
    settled.add(inEdge);
    expandedEdges += 1;
    stepCount += 1;

    const viaNode = graph.edge(inEdge)!.to; // 入边末端即当前所在节点
    const du = dist.get(inEdge)!;

    if (doTrace) {
      if (steps.length < maxSteps) {
        const hValue = h(viaNode);
        steps.push({
          step: stepCount,
          edgeId: inEdge,
          nodeId: viaNode,
          g: du,
          h: hValue,
          f: du + hValue,
        });
      }
      if (frontiers.length < maxFrontierSnapshots && stepCount % frontierEvery === 0) {
        frontiers.push({
          step: stepCount,
          queueSize: pq.size,
          top: pq.peekTop(frontierSize).map((x) => ({ edgeId: x.value, f: x.key })),
        });
      }
    }

    if (viaNode === target) {
      arrivedEdge = inEdge;
      break;
    }

    for (const out of graph.outEdges(viaNode)) {
      if (forbidden(viaNode, inEdge, out.id)) continue;
      const nd = du + edgeWeight(out);
      if (!Number.isFinite(nd)) continue;
      if (nd >= (dist.get(out.id) ?? Infinity)) continue;
      dist.set(out.id, nd);
      parentEdge.set(out.id, inEdge);
      pq.push(nd + h(out.to), out.id);
    }
  }

  if (arrivedEdge === undefined) {
    return finish(
      { distance: Infinity, nodeIds: [], edgeIds: [] },
      steps,
      frontiers,
      expandedEdges,
      poppedEntries,
    );
  }

  // 边序列自带节点顺序：起点 → 每条入边的末端节点。
  const edgeIds: number[] = [];
  let cur = arrivedEdge;
  while (cur !== NO_INCOMING_EDGE) {
    edgeIds.push(cur);
    cur = parentEdge.get(cur)!;
  }
  edgeIds.reverse();

  const nodeIds: number[] = [source];
  for (const eid of edgeIds) nodeIds.push(graph.edge(eid)!.to);

  const path: PathResult = { distance: dist.get(arrivedEdge)!, nodeIds, edgeIds };
  return finish(path, steps, frontiers, expandedEdges, poppedEntries);
}
