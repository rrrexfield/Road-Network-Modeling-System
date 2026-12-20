/**
 * 性能对比卡片(作业四 issue #84,D 侧):压缩前后规模 / 路径查询耗时 / 渲染帧时间。
 *
 * 数据来源(均为真实采样,D 不自造数字):
 * - 压缩规模:GET /api/compression(A),冻结契约 CompressionStats;
 * - 查询耗时:B 的 astar-bench-results.json(由 B 的 RUN_BENCH 生成,报告路径见 b-sprint4-astar.md);
 * - 渲染帧时间:E 通过 `gisalgo:performance` 事件上报的 PerformanceSnapshot。
 *
 * 通过 setBenchmark(result) 注入 B 的基准结果;未注入时不显示该图(占位),
 * 因为浏览器无法凭空读取 B 的临时基准文件——这是刻意的设计,避免把示例数字当实测。
 */
import {
  autoResize,
  createChart,
  horizontalBarOption,
  type BenchmarkResultView,
} from '../../charts/index.js';
import {
  compressionComparison,
  editComparison,
  formatMetricValue,
  queryComparison,
  renderComparison,
  toBarInputs,
  type ComparisonGroup,
} from '../../charts/index.js';
import { PERFORMANCE_EVENT_NAME, type PerformanceSnapshot } from '../../map/performance-monitor.js';
import { fetchCompression } from './api.js';
import type { NetworkStats } from '../../charts/index.js';
import './performance-card.css';

/** 卡片句柄。 */
export interface PerformanceCardHandle {
  element: HTMLElement;
  /** 注入 B 的基准结果(astar-bench-results.json 解析后对象)。 */
  setBenchmark(result: BenchmarkResultView | null): void;
  /** 注入 E 的性能快照(一般由 gisalgo:performance 事件自动捕获,也可手动)。 */
  setPerformanceSnapshot(snapshot: PerformanceSnapshot | null): void;
  /** 记录一次编辑前的统计快照(用于编辑前后对比)。 */
  markBeforeEdit(stats: NetworkStats, generation: number): void;
  /** 编辑完成后调用,记录编辑后统计并刷新。 */
  markAfterEdit(stats: NetworkStats, generation: number): void;
  /** 主动刷新压缩数据。 */
  refresh(): void;
  dispose(): void;
}

type ChartSlot = {
  card: HTMLElement;
  body: HTMLElement;
  note: HTMLElement;
  chart: ReturnType<typeof createChart>;
};

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function createSlot(title: string, placeholder: string): ChartSlot {
  const card = element('section', 'gis-card gis-perf__card');
  card.append(element('h3', 'gis-card__title', title));
  const body = element('div', 'gis-card__body gis-perf__chart');
  const note = element('p', 'gis-note', placeholder);
  card.append(body, note);
  return { card, body, note, chart: createChart(body) };
}

/**
 * 创建性能对比卡片。
 * @param options.mode 压缩图模态,默认 car(与 /api/compression 默认一致)。
 */
export function createPerformanceCard(options?: { mode?: string }): PerformanceCardHandle {
  const mode = options?.mode ?? 'car';
  const root = element('section', 'gis-panel gis-perf');
  const head = element('header', 'gis-panel__head');
  head.append(element('h2', 'gis-panel__title', '性能对比(作业四)'));
  const sourceBadge = element('span', 'gis-badge gis-badge--wait', '等待采样');
  head.append(sourceBadge);
  root.append(head);

  const compression = createSlot('压缩前后规模', '等待 GET /api/compression…');
  const query = createSlot('路径查询耗时', '未注入 B 的基准结果;运行 RUN_BENCH=1 后注入。');
  const render = createSlot('渲染帧时间', '等待 E 的 gisalgo:performance 采样…');
  const edit = createSlot('编辑前后规模', '等待编辑前后两次 /api/stats 快照。');
  root.append(compression.card, query.card, render.card, edit.card);

  let benchmark: BenchmarkResultView | null = null;
  let snapshot: PerformanceSnapshot | null = null;
  let before: { edgeCount: number; wayCount: number; generation: number } | null = null;
  let after: { edgeCount: number; wayCount: number; generation: number } | null = null;
  let disposed = false;

  const paint = (slot: ChartSlot, group: ComparisonGroup | null, placeholder?: string): void => {
    if (group === null) {
      slot.chart.clear();
      slot.note.textContent = placeholder ?? '暂无真实采样数据。';
      return;
    }
    const [input] = toBarInputs([group]);
    slot.chart.setOption(
      horizontalBarOption({
        categories: input!.categories,
        values: input!.values,
        colors: input!.colors,
        axisName: group.unit,
      }),
      true,
    );
    slot.note.textContent = `${group.source} · ${group.notes.join(' · ')}`;
  };

  const refresh = (): void => {
    if (disposed) return;
    paint(compression, null, '正在读取 GET /api/compression…');
    void fetchCompression(mode).then((report) => {
      if (disposed) return;
      if (report === null) {
        paint(compression, null, '接口不可用;压缩规模待接入。');
        sourceBadge.textContent = '部分接口未就绪';
        return;
      }
      paint(compression, compressionComparison(report.stats));
      sourceBadge.textContent = '真实数据';
      sourceBadge.className = 'gis-badge gis-badge--ok';
    });
    paint(query, queryComparison(benchmark), '未注入 B 的基准结果;运行 RUN_BENCH=1 后注入。');
    paint(render, renderComparison(snapshot), '等待 E 的 gisalgo:performance 采样…');
    paint(edit, editComparison(before, after), '等待编辑前后两次 /api/stats 快照。');
  };

  const onPerformance = (event: Event): void => {
    const detail = (event as CustomEvent<PerformanceSnapshot>).detail;
    if (detail === undefined || detail === null) return;
    snapshot = detail;
    paint(render, renderComparison(snapshot));
  };
  window.addEventListener(PERFORMANCE_EVENT_NAME, onPerformance);

  const stops = [
    autoResize(compression.chart, compression.body),
    autoResize(query.chart, query.body),
    autoResize(render.chart, render.body),
    autoResize(edit.chart, edit.body),
  ];
  refresh();

  return {
    element: root,
    setBenchmark(result) {
      benchmark = result;
      paint(query, queryComparison(benchmark));
    },
    setPerformanceSnapshot(snap) {
      snapshot = snap;
      paint(render, renderComparison(snapshot));
    },
    markBeforeEdit(stats, generation) {
      before = { edgeCount: stats.edgeCount, wayCount: stats.wayCount, generation };
      after = null;
      paint(edit, null, '已记录编辑前快照;等待编辑后刷新。');
    },
    markAfterEdit(stats, generation) {
      after = { edgeCount: stats.edgeCount, wayCount: stats.wayCount, generation };
      paint(edit, editComparison(before, after));
    },
    refresh,
    dispose() {
      disposed = true;
      window.removeEventListener(PERFORMANCE_EVENT_NAME, onPerformance);
      for (const stop of stops) stop();
      for (const slot of [compression, query, render, edit]) slot.chart.dispose();
    },
  };
}

/** 保留 formatMetricValue 的导出,供外部面板复用同一数值口径。 */
export { formatMetricValue };
