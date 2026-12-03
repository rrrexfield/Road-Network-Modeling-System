import { existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { loadNetwork } from '../io/index.js';
import { buildTopology, CompressionWayIndex } from '../topology/index.js';
import {
  astar,
  compressTopology,
  createAdjacencyView,
  dijkstraWithTurnRestrictions,
  type CompressedEdge,
} from './index.js';

/**
 * 武汉真实数据基准（默认 skip，`RUN_BENCH=1` 时运行）。
 *
 * 口径：loadNetwork 读派生文件 → buildTopology 构图 → createAdjacencyView（原图 A*）
 * 与 compressTopology（压缩图 A*，空保护集，仅测性能）→ 固定起终点集合分别计时。
 * 结果写 `%TEMP%/astar-bench-results.json` 并 console.log 打印，供 b-sprint4-astar.md 如实记录；
 * 本文件不做 <100ms 的硬断言（避免把机器/数据版本的差异伪装成可移植结论），只做“能出路径”的宽松 sanity。
 */
const DATA_PATH = resolve(process.cwd(), 'data/derived/wuhan-roads.json');
const DATA_URL = pathToFileURL(DATA_PATH);
const HAS_DATA = existsSync(DATA_PATH);
const RESULTS_PATH = join(tmpdir(), 'astar-bench-results.json');

const runBench = process.env.RUN_BENCH === '1' && HAS_DATA;

/** 固定起终点集合：按边数组等间隔取端点，覆盖图的不同区域（确定性可复现）。 */
function samplePairs(edgeCount: number, count: number): [number, number][] {
  const pairs: [number, number][] = [];
  for (let k = 0; k < count; k++) {
    const s = Math.floor((k * edgeCount) / count);
    const t = Math.floor(((k * edgeCount) / count + edgeCount / 2) % edgeCount);
    pairs.push([s, t]);
  }
  return pairs;
}

describe.skipIf(!runBench)('武汉真实数据基准（RUN_BENCH=1）', () => {
  it('Dijkstra / A*（原图 / 压缩图）/ A*+trace 计时', () => {
    const network = loadNetwork(DATA_URL);
    const topology = buildTopology(network.nodes, network.ways);
    const view = createAdjacencyView(topology.nodes, topology.edges);

    const compressed = compressTopology({
      nodes: topology.nodes,
      edges: topology.edges,
      protectedNodes: new Set(),
      wayBoundary: new CompressionWayIndex(topology.ways),
    });

    const pairs = samplePairs(topology.edges.length, 5).map(
      ([s, t]) => [topology.edges[s]!.from, topology.edges[t]!.to] as const,
    );

    const time = (fn: () => void): number => {
      const t0 = performance.now();
      fn();
      return performance.now() - t0;
    };

    // 预热一次（惰性 JIT / 缓存热身后再计时）。
    astar(view, pairs[0]![0], pairs[0]![1]);

    const rows: Record<string, unknown>[] = [];
    for (const [s, t] of pairs) {
      const dijkstraMs = time(() => dijkstraWithTurnRestrictions(view, s, t));
      const astarMs = time(() => astar(view, s, t));
      const astarCompMs = time(() =>
        astar(compressed, s, t, undefined, (e) => (e as CompressedEdge).distance),
      );
      const a = astar(view, s, t);
      rows.push({
        source: s,
        target: t,
        reachable: a.nodeIds.length > 0,
        dijkstraMs: Number(dijkstraMs.toFixed(2)),
        astarMs: Number(astarMs.toFixed(2)),
        astarCompressedMs: Number(astarCompMs.toFixed(2)),
      });
    }

    // 轨迹开销量化（原图，一次查询）。
    const traceMs = time(() =>
      astar(view, pairs[0]![0], pairs[0]![1], undefined, undefined, undefined, true),
    );
    const traced = astar(view, pairs[0]![0], pairs[0]![1], undefined, undefined, undefined, true);

    const results = {
      head: process.env.GIT_HEAD ?? '(未设置 GIT_HEAD)',
      nodeCount: topology.nodes.size,
      edgeCount: topology.edges.length,
      compression: compressed.stats,
      queries: rows,
      trace: {
        elapsedMs: Number(traced.trace!.elapsedMs.toFixed(2)),
        wrapElapsedMs: Number(traceMs.toFixed(2)),
        expandedEdges: traced.trace!.expandedEdges,
        poppedEntries: traced.trace!.poppedEntries,
        steps: traced.trace!.steps.length,
        frontiers: traced.trace!.frontiers.length,
      },
    };
    writeFileSync(RESULTS_PATH, JSON.stringify(results, null, 2), 'utf8');
    console.log('BENCH_RESULTS_PATH=' + RESULTS_PATH);
    console.log(JSON.stringify(results, null, 2));

    // 宽松 sanity：至少有一对可达。
    expect(rows.some((r) => r.reachable === true)).toBe(true);
  }, 600000);
});
