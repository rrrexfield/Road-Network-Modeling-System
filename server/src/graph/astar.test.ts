import { describe, expect, it } from 'vitest';
import type { RoadEdge, WayProperties } from '@gisalgo/shared';
import { CompressionWayIndex } from '../topology/index.js';
import { haversine } from './graph.js';
import {
  Graph,
  astar,
  compressTopology,
  createHaversineHeuristic,
  dijkstra,
  dijkstraWithTurnRestrictions,
  type CompressedEdge,
} from './index.js';

/** 构造测试边；wayId 恒为 1，本测试只关心拓扑与边 id。 */
function roadEdge(id: number, from: number, to: number): RoadEdge {
  return { id, from, to, wayId: 1 };
}

/** 单位边权：每条边代价 1，便于断言精确的跳数与路径。 */
const unitWeight = (): number => 1;

/** 十字路口（中心 0，北 1 / 南 2 / 东 3 / 西 4），双向边。 */
function crossNodes(): Map<number, [number, number]> {
  return new Map<number, [number, number]>([
    [0, [0, 0]], // C 中心
    [1, [1, 0]], // N 北
    [2, [-1, 0]], // S 南
    [3, [0, 1]], // E 东
    [4, [0, -1]], // W 西
  ]);
}

/** 十字路口的 8 条有向边：0/1=N↔C，2/3=S↔C，4/5=E↔C，6/7=W↔C。 */
function crossEdges(): RoadEdge[] {
  return [
    roadEdge(0, 1, 0),
    roadEdge(1, 0, 1),
    roadEdge(2, 2, 0),
    roadEdge(3, 0, 2),
    roadEdge(4, 3, 0),
    roadEdge(5, 0, 3),
    roadEdge(6, 4, 0),
    roadEdge(7, 0, 4),
  ];
}

/** 禁“从 N 驶入中心后左转去 E”：via=0，from=0（N→C），to=5（C→E）。 */
const forbidLeftFromNorth = (via: number, from: number, to: number): boolean =>
  via === 0 && from === 0 && to === 5;

/** 判断边序列中是否存在 a 紧邻 b 的相邻对（用于断言被禁转向未被使用）。 */
function hasAdjacentPair(edges: number[], a: number, b: number): boolean {
  for (let i = 0; i + 1 < edges.length; i++) {
    if (edges[i] === a && edges[i + 1] === b) return true;
  }
  return false;
}

describe('astar：最优性与禁转', () => {
  it('不提供禁转时与 dijkstraWithTurnRestrictions 最优代价一致', () => {
    const g = new Graph(crossNodes(), crossEdges());

    expect(astar(g, 1, 2, undefined, unitWeight)).toEqual({
      distance: 2,
      nodeIds: [1, 0, 2],
      edgeIds: [0, 3],
    });
    expect(astar(g, 1, 4, undefined, unitWeight)).toEqual(
      dijkstraWithTurnRestrictions(g, 1, 4, undefined, unitWeight),
    );
  });

  it('禁左转后与 Dijkstra 绕行一致', () => {
    const g = new Graph(crossNodes(), crossEdges());

    const restricted = astar(g, 1, 3, forbidLeftFromNorth, unitWeight);
    const expected = dijkstraWithTurnRestrictions(g, 1, 3, forbidLeftFromNorth, unitWeight);
    // 最优代价逐位一致（平局绕行路线的具体走向与 Dijkstra 可能不同，不属契约）。
    expect(restricted.distance).toBe(expected.distance);
    expect(restricted.distance).toBe(4);
    expect(restricted.nodeIds[0]).toBe(1);
    expect(restricted.nodeIds[restricted.nodeIds.length - 1]).toBe(3);
    expect(hasAdjacentPair(restricted.edgeIds, 0, 5)).toBe(false);
    expect(restricted.distance).toBeGreaterThan(astar(g, 1, 3, undefined, unitWeight).distance);
  });

  it('同一路口、不同入边的禁转互不影响（带入边状态）', () => {
    const nodes = new Map<number, [number, number]>([
      [0, [0, 0]],
      [1, [1, 0]],
      [2, [0, 1]],
      [3, [-1, 0]],
    ]);
    const g = new Graph(nodes, [roadEdge(0, 1, 0), roadEdge(1, 2, 0), roadEdge(2, 0, 3)]);
    const forbidFromA = (via: number, from: number, to: number): boolean =>
      via === 0 && from === 0 && to === 2;

    expect(astar(g, 1, 3, forbidFromA, unitWeight)).toEqual({
      distance: Infinity,
      nodeIds: [],
      edgeIds: [],
    });
    expect(astar(g, 2, 3, forbidFromA, unitWeight)).toEqual({
      distance: 2,
      nodeIds: [2, 0, 3],
      edgeIds: [1, 2],
    });
  });

  it('缺起点/终点或同点按 PathResult 约定返回', () => {
    const g = new Graph(crossNodes(), crossEdges());
    expect(astar(g, 1, 999, forbidLeftFromNorth, unitWeight)).toEqual({
      distance: Infinity,
      nodeIds: [],
      edgeIds: [],
    });
    expect(astar(g, 1, 1, forbidLeftFromNorth, unitWeight)).toEqual({
      distance: 0,
      nodeIds: [1],
      edgeIds: [],
    });
  });

  it('默认 haversine 边权与启发式下，代价与 Dijkstra 一致', () => {
    const nodes = new Map<number, [number, number]>([
      [1, [30.0, 114.0]],
      [2, [30.0, 114.1]],
      [3, [30.0, 114.2]],
      [4, [30.0, 114.3]],
    ]);
    const g = new Graph(nodes, [roadEdge(0, 1, 2), roadEdge(1, 2, 3), roadEdge(2, 3, 4)]);

    const a = astar(g, 1, 4);
    const d = dijkstraWithTurnRestrictions(g, 1, 4);
    expect(a.distance).toBeCloseTo(d.distance, 9);
    expect(a.nodeIds).toEqual(d.nodeIds);
  });

  it('时间域启发式（haversine/maxSpeed）不破坏最优性', () => {
    // 矩形 0-(北慢 5m/s)-(东快 30m/s)，时间最优点在东侧，距离与北侧相同。
    const nodes = new Map<number, [number, number]>([
      [0, [0, 0]],
      [1, [0, 0.001]],
      [2, [0.002, 0]],
      [3, [0.002, 0.001]],
    ]);
    const speed: Record<number, number> = { 0: 5, 1: 5, 2: 30, 3: 30 };
    const weight = (e: RoadEdge): number => {
      const a = nodes.get(e.from)!;
      const b = nodes.get(e.to)!;
      return haversine(a, b) / speed[e.id]!;
    };
    const g = new Graph(nodes, [
      roadEdge(0, 0, 1),
      roadEdge(1, 1, 3),
      roadEdge(2, 0, 2),
      roadEdge(3, 2, 3),
    ]);

    const maxSpeed = 30; // 全网边速度上界
    const a = astar(g, 0, 3, undefined, weight, createHaversineHeuristic(g, 3, maxSpeed));
    const d = dijkstraWithTurnRestrictions(g, 0, 3, undefined, weight);

    // 时间最优点走东侧：0→2→3。
    expect(a.nodeIds).toEqual([0, 2, 3]);
    expect(a.distance).toBeCloseTo(d.distance, 6);
    expect(a.nodeIds).toEqual(d.nodeIds);
  });
});

describe('astar：压缩图一致', () => {
  it('链 + 路口分叉：A* 代价与展开路径与原图 Dijkstra 一致', () => {
    const nodeSpec: [id: number, lat: number, lon: number][] = [
      [0, 0, 0],
      [1, 0, 0.001],
      [2, 0, 0.002],
      [3, 0, 0.003],
      [4, 0, 0.004],
      [5, 0, 0.004],
    ];
    const nodes = new Map<number, [number, number]>(
      nodeSpec.map(([id, lat, lon]) => [id, [lat, lon]]),
    );
    const edges: RoadEdge[] = [
      roadEdge(0, 0, 1),
      roadEdge(1, 1, 2),
      roadEdge(2, 2, 3),
      roadEdge(3, 3, 4),
      roadEdge(4, 3, 5),
    ];
    const ways = new Map<number, WayProperties>([[1, { id: 1, highway: 'residential', tags: {} }]]);
    const cg = compressTopology({
      nodes,
      edges,
      protectedNodes: new Set(),
      wayBoundary: new CompressionWayIndex(ways),
    });
    const graph = new Graph(nodes, edges);

    const orig = dijkstra(graph, 0, 4);
    const comp = astar(cg, 0, 4, undefined, (e) => (e as CompressedEdge).distance);
    const expanded = cg.expandPath(comp.nodeIds, comp.edgeIds);

    expect(comp.distance).toBeCloseTo(orig.distance, 3);
    expect(expanded.nodeIds).toEqual(orig.nodeIds);
    expect(expanded.edgeIds).toEqual(orig.edgeIds);
  });
});

describe('astar：搜索轨迹', () => {
  it('开启 trace 返回完整轨迹，与最终路径一致且确定可复现', () => {
    const g = new Graph(crossNodes(), crossEdges());

    const a1 = astar(g, 1, 3, forbidLeftFromNorth, unitWeight, undefined, true);
    const a2 = astar(g, 1, 3, forbidLeftFromNorth, unitWeight, undefined, true);
    const t = a1.trace!;
    expect(t).toBeDefined();

    // trace.path 与返回结果一致
    expect(t.path).toEqual({ distance: a1.distance, nodeIds: a1.nodeIds, edgeIds: a1.edgeIds });
    // 记录到每一步（小图未触及 maxSteps）
    expect(t.steps.length).toBeGreaterThan(0);
    expect(t.expandedEdges).toBe(t.steps.length);
    // 最后一步 g 即总代价，且每步 f = g + h
    expect(t.steps[t.steps.length - 1]!.g).toBe(a1.distance);
    for (const s of t.steps) expect(s.f).toBeCloseTo(s.g + s.h, 6);

    // 确定性：忽略 elapsedMs，两次运行 steps/frontiers 逐位一致
    expect(a2.trace!.steps).toEqual(t.steps);
    expect(a2.trace!.frontiers).toEqual(t.frontiers);
  });

  it('采样口径（maxSteps/frontierEvery/frontierSize）生效', () => {
    const g = new Graph(crossNodes(), crossEdges());
    const a = astar(g, 1, 3, forbidLeftFromNorth, unitWeight, undefined, {
      maxSteps: 2,
      frontierEvery: 2,
      frontierSize: 3,
    });
    const t = a.trace!;

    expect(t.steps.length).toBeLessThanOrEqual(2);
    expect(t.frontiers.length).toBeGreaterThan(0);
    for (const f of t.frontiers) expect(f.top.length).toBeLessThanOrEqual(3);
  });

  it('关闭 trace 时结果不含 trace 字段', () => {
    const g = new Graph(crossNodes(), crossEdges());
    const a = astar(g, 1, 2, undefined, unitWeight);
    expect(a.trace).toBeUndefined();
    expect(Object.keys(a)).toEqual(['distance', 'nodeIds', 'edgeIds']);
  });
});

describe('astar：性能烟测（合成 ~10 万边，防回归，非任务书预算）', () => {
  it('无 trace 单次查询有宽松上限', () => {
    const N = 224; // 节点 50176，有向边 ~2N(N-1) ≈ 99904
    const nodes = new Map<number, [number, number]>();
    const edges: RoadEdge[] = [];
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) nodes.set(y * N + x, [y * 0.001, x * 0.001]);
    }
    let id = 0;
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        const cur = y * N + x;
        if (x + 1 < N) edges.push(roadEdge(id++, cur, cur + 1));
        if (y + 1 < N) edges.push(roadEdge(id++, cur, cur + N));
      }
    }
    expect(edges.length).toBeGreaterThanOrEqual(90000);

    const g = new Graph(nodes, edges);
    const t0 = performance.now();
    const r = astar(g, 0, N * N - 1);
    const ms = performance.now() - t0;

    expect(r.nodeIds.length).toBeGreaterThan(0);
    expect(ms).toBeLessThan(1000);
  });
});
