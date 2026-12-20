/**
 * 性能对比图表的纯函数口径层(作业四 issue #84,D 侧)。
 *
 * 设计原则:**D 不自造性能数字**。本模块只做三件事:
 * 1. 定义 A(`/api/compression`)、B(`astar-bench-results.json`)、E(`PerformanceSnapshot`)三种真实数据源的最小输入类型;
 * 2. 把真实采样归一化为可渲染的对比行(压缩前/后、Dijkstra / A-star / 压缩 A-star、渲染帧时间);
 * 3. 把口径(单位、样本数、数据来源、复现命令)随图表一起输出,避免答辩时把合成数据当实测。
 *
 * 数据源缺失时返回 null,由面板显示占位态——不以 0 或虚构值冒充实测。
 */
import type { CompressionStats } from '@gisalgo/shared';
import type { PerformanceSnapshot } from '../map/index.js';

/** B 的 `astar-bench-results.json` 中一条查询记录(字段与 server/src/graph/astar.bench.test.ts 一致)。 */
export interface BenchmarkQueryRow {
  source: number;
  target: number;
  reachable: boolean;
  dijkstraMs: number;
  astarMs: number;
  astarCompressedMs: number;
}

/** B 的基准结果 JSON 的 D 侧最小视图(只取图表用到的字段)。 */
export interface BenchmarkResultView {
  head: string;
  nodeCount: number;
  edgeCount: number;
  compression: CompressionStats;
  queries: BenchmarkQueryRow[];
  trace?: { elapsedMs: number; expandedEdges: number; poppedEntries: number; steps: number };
}

/** 一行对比数据。 */
export interface ComparisonRow {
  /** 类别名(如"原图节点数"/"压缩后节点数")。 */
  name: string;
  /** 数值(单位见 group.unit)。 */
  value: number;
  /** 该行在分组内的调色板索引。 */
  colorIndex: number;
}

/** 一组对比数据 + 口径标注。 */
export interface ComparisonGroup {
  /** 图组标题。 */
  title: string;
  /** 数值单位(ms / MiB / fps / 个)。 */
  unit: string;
  /** 数据来源标注(答辩时必讲)。 */
  source: string;
  rows: ComparisonRow[];
  /** 口径备注(样本数、运行条件等)。 */
  notes: string[];
}

/** 数值格式化:保留 2 位小数,整数不带小数。 */
export function formatMetricValue(value: number): string {
  if (!Number.isFinite(value)) return '—';
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

/** 有限正数过滤:NaN/Infinity/负数不参与均值(防御性,真实采样不该出现)。 */
function validSamples(values: readonly number[]): number[] {
  return values.filter((v) => Number.isFinite(v) && v >= 0);
}

function mean(values: readonly number[]): number {
  const ok = validSamples(values);
  if (ok.length === 0) return 0;
  return ok.reduce((a, b) => a + b, 0) / ok.length;
}

/**
 * 压缩前后规模对比(数据来自 A 的 `/api/compression` 或 B 的基准 JSON 内 compression 字段)。
 * 单位:个。两组(节点/边)× 两态(原图/压缩)共四行。
 */
export function compressionComparison(
  stats: CompressionStats,
  source = 'GET /api/compression',
): ComparisonGroup | null {
  if (
    !stats ||
    !Number.isFinite(stats.originalNodeCount) ||
    !Number.isFinite(stats.compressedNodeCount) ||
    !Number.isFinite(stats.originalEdgeCount) ||
    !Number.isFinite(stats.compressedEdgeCount) ||
    stats.originalNodeCount <= 0 ||
    stats.originalEdgeCount <= 0
  ) {
    return null;
  }
  return {
    title: '压缩前后规模',
    unit: '条/个',
    source,
    rows: [
      { name: '原图节点', value: stats.originalNodeCount, colorIndex: 0 },
      { name: '压缩后节点', value: stats.compressedNodeCount, colorIndex: 1 },
      { name: '原有向边', value: stats.originalEdgeCount, colorIndex: 2 },
      { name: '压缩后有向边', value: stats.compressedEdgeCount, colorIndex: 3 },
    ],
    notes: [
      `节点压缩比 ${(stats.nodeReduction * 100).toFixed(1)}% / 边压缩比 ${(stats.edgeReduction * 100).toFixed(1)}%`,
      '规模统计来自冻结契约 CompressionStats;压缩比由服务端计算,D 不重算',
    ],
  };
}

/**
 * Dijkstra / A* / 压缩图 A* 查询耗时对比(数据来自 B 的 `astar-bench-results.json`)。
 * 单位:ms。三组均值(压缩耗时样本全部缺失时省略该行),样本为固定起终点集合。
 */
export function queryComparison(result: BenchmarkResultView | null): ComparisonGroup | null {
  if (!result || !Array.isArray(result.queries) || result.queries.length === 0) return null;
  const rows = result.queries.filter(
    (q) => Number.isFinite(q.dijkstraMs) && Number.isFinite(q.astarMs),
  );
  if (rows.length === 0) return null;
  const dijkstra = mean(rows.map((q) => q.dijkstraMs));
  const astar = mean(rows.map((q) => q.astarMs));
  const compressedSamples = validSamples(rows.map((q) => q.astarCompressedMs));
  const chartRows: ComparisonRow[] = [
    { name: 'Dijkstra(原图)', value: dijkstra, colorIndex: 0 },
    { name: 'A*(原图)', value: astar, colorIndex: 1 },
  ];
  if (compressedSamples.length > 0) {
    chartRows.push({ name: 'A*(压缩图)', value: mean(compressedSamples), colorIndex: 2 });
  }
  const group: ComparisonGroup = {
    title: '路径查询耗时',
    unit: 'ms',
    source: 'B: server/src/graph/astar.bench.test.ts (RUN_BENCH=1)',
    rows: chartRows,
    notes: [
      `${rows.length} 对固定起终点均值;结果文件 ${result.head || '(未标注 GIT_HEAD)'}`,
      `图规模 ${result.nodeCount} 节点 / ${result.edgeCount} 有向边;压缩图仅测性能(空保护集)`,
      '耗时受机器与数据版本影响,不作为可移植的 <100ms 硬结论',
    ],
  };
  return group;
}

/**
 * 渲染帧时间对比(数据来自 E 的 `PerformanceSnapshot`,经 `gisalgo:performance` 事件上报)。
 * 单位:ms。均值 / p95 / 最大值三行。
 */
export function renderComparison(snapshot: PerformanceSnapshot | null): ComparisonGroup | null {
  const frame = snapshot?.frame;
  if (!frame || !Number.isFinite(frame.averageFrameMs) || frame.sampleCount <= 0) return null;
  return {
    title: '渲染帧时间',
    unit: 'ms',
    source: 'E: web/src/map/performance-monitor.ts (gisalgo:performance)',
    rows: [
      { name: '平均帧', value: frame.averageFrameMs, colorIndex: 0 },
      { name: 'p95 帧', value: frame.p95FrameMs, colorIndex: 1 },
      { name: '最大帧', value: frame.maxFrameMs, colorIndex: 2 },
    ],
    notes: [
      `${frame.sampleCount} 帧采样 · 平均 ${frame.averageFps.toFixed(1)} fps`,
      snapshot.road !== null
        ? `视口裁剪:可见 ${snapshot.road.visibleWayCount}/${snapshot.road.sourceWayCount} 条道路 · LOD=${snapshot.road.lod}`
        : '道路渲染统计未采集',
      snapshot.networkLoadMs !== null
        ? `路网加载 ${snapshot.networkLoadMs.toFixed(1)} ms`
        : '路网加载耗时未采集',
    ],
  };
}

/**
 * 编辑前后对比(数据来自同一端点在两次 generation 下的响应,差值为 D 计算)。
 * 单位:个/条。用差值说明"编辑生效",不虚构性能数字。
 */
export function editComparison(
  before: { edgeCount: number; wayCount: number; generation: number } | null,
  after: { edgeCount: number; wayCount: number; generation: number } | null,
): ComparisonGroup | null {
  if (!before || !after || after.generation <= before.generation) return null;
  return {
    title: '编辑前后规模',
    unit: '条/个',
    source: 'GET /api/stats (generation 前/后各一次)',
    rows: [
      { name: '编辑前边数', value: before.edgeCount, colorIndex: 0 },
      { name: '编辑后边数', value: after.edgeCount, colorIndex: 1 },
      { name: '编辑前 way 数', value: before.wayCount, colorIndex: 2 },
      { name: '编辑后 way 数', value: after.wayCount, colorIndex: 3 },
    ],
    notes: [
      `generation ${before.generation} → ${after.generation};缓存随版本失效(issue #84)`,
      '规模变化取自服务端统计响应,D 只做展示,不推测编辑内容',
    ],
  };
}

/** 把所有可用图组转为 ECharts horizontalBarOption 的输入;无数据的组返回 null。 */
export function toBarInputs(groups: readonly (ComparisonGroup | null)[]): {
  title: string;
  unit: string;
  source: string;
  notes: string[];
  categories: string[];
  values: number[];
  colors: string[];
}[] {
  return groups
    .filter((g): g is ComparisonGroup => g !== null && g.rows.length > 0)
    .map((g) => ({
      title: g.title,
      unit: g.unit,
      source: g.source,
      notes: g.notes,
      categories: g.rows.map((r) => r.name),
      values: g.rows.map((r) => r.value),
      colors: g.rows.map((r) => ['#f2c66d', '#7fd6a0', '#8fb6ff', '#e8c477'][r.colorIndex % 4]!),
    }));
}
