import { describe, expect, it } from 'vitest';
import type { CompressionStats } from '@gisalgo/shared';
import type { PerformanceSnapshot } from '../map/index.js';
import {
  compressionComparison,
  editComparison,
  formatMetricValue,
  queryComparison,
  renderComparison,
  toBarInputs,
  type BenchmarkResultView,
} from './performance-compare.js';

const stats: CompressionStats = {
  originalNodeCount: 1000,
  originalEdgeCount: 2000,
  compressedNodeCount: 400,
  compressedEdgeCount: 1200,
  contractedNodeCount: 600,
  nodeReduction: 0.6,
  edgeReduction: 0.4,
};

const bench: BenchmarkResultView = {
  head: 'test-head',
  nodeCount: 1000,
  edgeCount: 2000,
  compression: stats,
  queries: [
    { source: 1, target: 2, reachable: true, dijkstraMs: 10, astarMs: 4, astarCompressedMs: 2 },
    { source: 3, target: 4, reachable: true, dijkstraMs: 20, astarMs: 8, astarCompressedMs: 4 },
  ],
};

const snapshot: PerformanceSnapshot = {
  timestamp: 1,
  frame: {
    averageFps: 60,
    averageFrameMs: 16.67,
    p95FrameMs: 20,
    maxFrameMs: 33,
    sampleCount: 120,
  },
  road: null,
  networkLoadMs: 1200,
};

describe('性能对比图口径(issue #84:不自造数字)', () => {
  it('压缩规模对比:四行 + 来源标注 + 压缩比备注', () => {
    const g = compressionComparison(stats)!;
    expect(g.rows).toHaveLength(4);
    expect(g.rows[0]).toEqual({ name: '原图节点', value: 1000, colorIndex: 0 });
    expect(g.rows[2]!.value).toBe(2000);
    expect(g.source).toContain('/api/compression');
    expect(g.notes.join(' ')).toContain('60.0%');
  });

  it('非法/缺失压缩数据返回 null(占位而非 0)', () => {
    expect(compressionComparison({ ...stats, originalNodeCount: 0 })).toBeNull();
    expect(compressionComparison({ ...stats, compressedEdgeCount: Number.NaN })).toBeNull();
    expect(compressionComparison(null as unknown as CompressionStats)).toBeNull();
  });

  it('查询耗时对比:取固定起终点均值,三组', () => {
    const g = queryComparison(bench)!;
    expect(g.rows.map((r) => r.value)).toEqual([15, 6, 3]);
    expect(g.source).toContain('astar.bench');
    expect(g.notes.join(' ')).toContain('test-head');
  });

  it('无查询样本或非法耗时返回 null', () => {
    expect(queryComparison({ ...bench, queries: [] })).toBeNull();
    expect(
      queryComparison({
        ...bench,
        queries: [
          {
            source: 1,
            target: 2,
            reachable: true,
            dijkstraMs: NaN,
            astarMs: NaN,
            astarCompressedMs: NaN,
          },
        ],
      }),
    ).toBeNull();
  });

  it('压缩耗时全部缺失时省略压缩图行,不以 0 冒充实测', () => {
    const g = queryComparison({
      ...bench,
      queries: bench.queries.map((q) => ({ ...q, astarCompressedMs: Number.NaN })),
    })!;
    expect(g.rows.map((r) => r.name)).toEqual(['Dijkstra(原图)', 'A*(原图)']);
    expect(g.rows.map((r) => r.value)).toEqual([15, 6]);
  });

  it('渲染帧时间对比:均值/p95/最大三行,含采样数与加载耗时', () => {
    const g = renderComparison(snapshot)!;
    expect(g.rows.map((r) => r.value)).toEqual([16.67, 20, 33]);
    expect(g.unit).toBe('ms');
    expect(g.notes.join(' ')).toContain('120 帧');
    expect(g.notes.join(' ')).toContain('1200.0 ms');
  });

  it('空采样返回 null', () => {
    expect(
      renderComparison({ ...snapshot, frame: { ...snapshot.frame, sampleCount: 0 } }),
    ).toBeNull();
  });

  it('编辑前后对比:generation 未推进则不显示', () => {
    expect(
      editComparison(
        { edgeCount: 10, wayCount: 5, generation: 1 },
        { edgeCount: 12, wayCount: 5, generation: 1 },
      ),
    ).toBeNull();
    const g = editComparison(
      { edgeCount: 10, wayCount: 5, generation: 1 },
      { edgeCount: 12, wayCount: 6, generation: 2 },
    )!;
    expect(g.rows.map((r) => r.value)).toEqual([10, 12, 5, 6]);
    expect(g.notes.join(' ')).toContain('1 → 2');
  });

  it('toBarInputs:跳过空组,颜色与类别对齐', () => {
    const inputs = toBarInputs([
      compressionComparison(stats),
      null,
      queryComparison(bench),
      renderComparison(snapshot),
    ]);
    expect(inputs).toHaveLength(3);
    expect(inputs[0]!.categories).toHaveLength(4);
    expect(inputs[0]!.colors).toHaveLength(4);
    expect(inputs[0]!.colors[0]).toMatch(/^#[0-9a-f]{6}$/i);
  });

  it('数值格式化:整数不带小数,非有限值显示破折号', () => {
    expect(formatMetricValue(1000)).toBe('1000');
    expect(formatMetricValue(16.666)).toBe('16.67');
    expect(formatMetricValue(Number.NaN)).toBe('—');
  });
});
