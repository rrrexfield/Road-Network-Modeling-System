import { describe, expect, it } from 'vitest';
import type { RoadEdge } from '@gisalgo/shared';
import { Graph } from '../graph/index.js';
import { haversineMeters } from '../weights/index.js';
import { snapToNode } from './multimodal-path.js';
import { NodeSnapIndex, findNearestNodeIndexed, snapToNodeIndexed } from './node-snap-index.js';

/** 确定性伪随机数（LCG），保证测试可复现。 */
function createRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** 与原实现一致的暴力最近节点基准。 */
function bruteSnap(graph: Graph, lon: number, lat: number): number | null {
  let best: number | null = null;
  let bestDist = Number.POSITIVE_INFINITY;
  const cosLat = Math.cos((lat * Math.PI) / 180);
  for (const id of graph.nodes()) {
    const c = graph.coordinates(id);
    if (c === undefined) continue;
    const dy = c[0] - lat;
    const dx = (c[1] - lon) * cosLat;
    const d = dx * dx + dy * dy;
    if (d < bestDist) {
      bestDist = d;
      best = id;
    }
  }
  return best;
}

function buildIrregularGraph(): { graph: Graph; coords: Map<number, [number, number]> } {
  const rng = createRng(20261230);
  const nodes = new Map<number, [number, number]>();
  const coords = new Map<number, [number, number]>();
  const baseId = 13610599227;
  const pushNode = (i: number, lat: number, lon: number): void => {
    const id = baseId + i;
    nodes.set(id, [lat, lon]);
    coords.set(id, [lat, lon]);
  };
  for (let i = 0; i < 300; i++) {
    pushNode(i, 30.5 + (rng() - 0.5) * 0.08, 114.3 + (rng() - 0.5) * 0.11);
  }
  for (let i = 300; i < 450; i++) {
    pushNode(i, 31.2 + (rng() - 0.5) * 0.05, 115.8 + (rng() - 0.5) * 0.06);
  }
  for (let i = 450; i < 499; i++) {
    pushNode(i, 29.0 + rng() * 4, 112.0 + rng() * 6);
  }
  // 孤立远点（距离其他点几十公里以上）
  pushNode(499, 25.1234567, 118.7654321);

  const list = [...nodes.entries()];
  const edges: RoadEdge[] = list.slice(1, 50).map(([to], idx) => ({
    id: 500000 + idx,
    from: list[idx]![0],
    to,
    wayId: 1,
  }));
  return { graph: new Graph(nodes, edges), coords };
}

const CELL_FOR_TEST = 0.001;

function bruteForceNearestMeters(graph: Graph, lon: number, lat: number): number {
  let best = Infinity;
  for (const id of graph.nodes()) {
    const d = haversineMeters(graph.coordinates(id)!, [lat, lon]);
    if (d < best) best = d;
  }
  return best;
}

describe('NodeSnapIndex', () => {
  it('500 节点不规则分布 + 200 随机查询与暴力扫描结果一致（含超远点、边界、精确命中）', () => {
    const { graph, coords } = buildIrregularGraph();
    const index = new NodeSnapIndex(graph);
    const rng = createRng(998877);

    const queries: Array<[number, number]> = [];
    for (let i = 0; i < 200; i++) {
      const mode = i % 4;
      if (mode === 0) {
        // 远离所有簇的查询点（含触发全量回退的距离）
        queries.push([100 + rng() * 40, 15 + rng() * 35]);
      } else if (mode === 1) {
        // 网格边界附近（含恰好在边界上及紧邻两侧）
        const eps = (i % 3 === 0 ? 0 : i % 3 === 1 ? 1e-7 : -1e-7) + 1.2345e-5;
        queries.push([
          114.3 + (i % 10) * CELL_FOR_TEST + eps,
          30.5 + (i % 7) * CELL_FOR_TEST - eps,
        ]);
      } else if (mode === 2) {
        // 精确命中某个已存储节点坐标
        const id = 13610599227 + (i % 500);
        const c = coords.get(id)!;
        queries.push([c[1], c[0]]);
      } else {
        queries.push([112 + rng() * 7, 28 + rng() * 5]);
      }
    }

    for (let i = 0; i < queries.length; i++) {
      const [lon, lat] = queries[i]!;
      const expected = bruteSnap(graph, lon, lat);
      expect(index.nearest(lon, lat)).toBe(expected);
      if (i % 5 === 0) {
        expect(snapToNode(graph, lon, lat)).toBe(expected);
        expect(snapToNodeIndexed(graph, lon, lat)).toBe(expected);
      }
    }
  });

  it('支持超过 2^31 的大节点 id 且空图返回 null', () => {
    const bigId = 13610599227;
    const g = new Graph(new Map([[bigId, [30.5, 114.3]]]), []);
    expect(snapToNodeIndexed(g, 114.30001, 30.50001)).toBe(bigId);
    const empty = new Graph(new Map(), []);
    expect(snapToNodeIndexed(empty, 114.3, 30.5)).toBeNull();
    expect(findNearestNodeIndexed(empty, 114.3, 30.5, 100)).toBeNull();
  });

  it('findNearestNodeIndexed 返回距离并按 maxDistanceM 过滤', () => {
    const { graph } = buildIrregularGraph();
    const targetId = 13610599227;
    const c = graph.coordinates(targetId)!;
    // 在目标点正北约 100 m 处查询
    const queryLat = c[0] + 100 / 111194.92664455873;
    const hitWide = findNearestNodeIndexed(graph, c[1], queryLat, 1000);
    expect(hitWide).not.toBeNull();
    expect(hitWide!.distanceMeters).toBeLessThanOrEqual(1000);
    expect(hitWide!.distanceMeters).toBeCloseTo(
      haversineMeters(graph.coordinates(hitWide!.nodeId)!, [queryLat, c[1]]),
      6,
    );

    const nearestMeters = bruteForceNearestMeters(graph, c[1], queryLat);
    expect(hitWide!.distanceMeters).toBeCloseTo(nearestMeters, 6);

    const tight = findNearestNodeIndexed(graph, c[1], queryLat, 10);
    if (nearestMeters > 10) expect(tight).toBeNull();
    const exact = findNearestNodeIndexed(graph, c[1], c[0], 50);
    expect(exact?.nodeId).toBe(targetId);
    expect(exact?.distanceMeters ?? 1).toBeLessThan(0.001);

    const noLimit = findNearestNodeIndexed(graph, c[1], queryLat);
    expect(noLimit?.nodeId).toBe(hitWide?.nodeId);
    expect(noLimit?.distanceMeters).toBeCloseTo(nearestMeters, 6);
  });

  it('maxDistanceM 大阈值（需跨多环或超 200 环回退）仍精确', () => {
    const { graph } = buildIrregularGraph();
    const queryLat = 40.0;
    const queryLon = 100.0;
    const hit = findNearestNodeIndexed(graph, queryLon, queryLat, 5_000_000);
    expect(hit?.nodeId).not.toBeUndefined();
    expect(hit?.distanceMeters).toBeCloseTo(bruteForceNearestMeters(graph, queryLon, queryLat), 6);
    const tightMiss = findNearestNodeIndexed(graph, queryLon, queryLat, 10_000);
    expect(tightMiss).toBeNull();
  });

  it('WeakMap 按图实例隔离缓存，不串用不同图索引', () => {
    const gA = new Graph(new Map([[11, [30.5, 114.3]]]), []);
    const gB = new Graph(new Map([[22, [30.5, 114.3005]]]), []);
    expect(snapToNodeIndexed(gA, 114.3001, 30.5)).toBe(11);
    expect(snapToNodeIndexed(gB, 114.3001, 30.5)).toBe(22);
    expect(findNearestNodeIndexed(gB, 114.3001, 30.5)?.nodeId).toBe(22);
  });
});
