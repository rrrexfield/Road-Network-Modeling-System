import type { PerformanceSnapshot, RoadRenderStats } from './performance-monitor.js';

export interface PerformanceStatusHandle {
  element: HTMLElement;
  update(snapshot: PerformanceSnapshot): void;
}

const LOD_LABELS: Readonly<Record<RoadRenderStats['lod'], string>> = {
  full: '全量',
  medium: '中',
  coarse: '粗',
};

function compactCount(value: number): string {
  if (value >= 10_000) return `${(value / 10_000).toFixed(1)}万`;
  return value.toLocaleString('zh-CN');
}

function compactLoad(milliseconds: number): string {
  return milliseconds >= 1000
    ? `${(milliseconds / 1000).toFixed(2)} s`
    : `${Math.round(milliseconds)} ms`;
}

function frameState(fps: number, sampleCount: number): 'chip-ok' | 'chip-wait' | 'chip-bad' | null {
  if (sampleCount === 0) return 'chip-wait';
  if (fps >= 50) return 'chip-ok';
  if (fps >= 30) return 'chip-wait';
  return 'chip-bad';
}

/** 底部状态条的性能徽标：与 API/WS/底图徽标同款，只占最下方一行。 */
export function createPerformanceStatus(): PerformanceStatusHandle {
  const element = document.createElement('span');
  element.id = 'chip-performance';
  element.className = 'chip performance-chip chip-wait';
  const text = document.createElement('span');
  text.className = 'performance-chip__text';
  text.textContent = '性能 · 采样中…';
  element.append(text);

  return {
    element,
    update(snapshot): void {
      const { frame, road, networkLoadMs } = snapshot;
      const segments: string[] = ['性能'];
      if (frame.sampleCount === 0) segments.push('采样中…');
      else
        segments.push(
          `${Math.round(frame.averageFps)} FPS`,
          `${frame.averageFrameMs.toFixed(1)} ms`,
        );

      if (road !== null) {
        segments.push(
          `${LOD_LABELS[road.lod]} LOD`,
          `路 ${compactCount(road.visibleWayCount)}/${compactCount(road.sourceWayCount)}`,
          `点 ${compactCount(road.renderedVertexCount)}/${compactCount(road.totalVertexCount)}`,
        );
      }
      if (networkLoadMs !== null) segments.push(`载入 ${compactLoad(networkLoadMs)}`);

      text.textContent = segments.join(' · ');
      const state = frameState(frame.averageFps, frame.sampleCount);
      element.classList.remove('chip-ok', 'chip-wait', 'chip-bad');
      if (state !== null) element.classList.add(state);

      const details: string[] = [];
      if (frame.sampleCount > 0) {
        details.push(
          `平均 ${frame.averageFps.toFixed(1)} FPS / ${frame.averageFrameMs.toFixed(1)} ms`,
          `p95 ${frame.p95FrameMs.toFixed(1)} ms`,
          `最大 ${frame.maxFrameMs.toFixed(1)} ms`,
        );
      }
      if (road !== null) {
        details.push(
          `LOD ${LOD_LABELS[road.lod]}（zoom ${road.zoom.toFixed(2)}）`,
          `可见 ${road.visibleWayCount.toLocaleString('zh-CN')} / ${road.sourceWayCount.toLocaleString('zh-CN')} 条 Way`,
          `渲染 ${road.renderedVertexCount.toLocaleString('zh-CN')} / ${road.totalVertexCount.toLocaleString('zh-CN')} 个顶点`,
          `模型构建 ${road.indexBuildMs.toFixed(1)} ms`,
          `视口查询 ${road.viewportQueryMs.toFixed(1)} ms`,
        );
      }
      if (networkLoadMs !== null) details.push(`路网加载 ${compactLoad(networkLoadMs)}`);
      element.title = details.join(' · ');
    },
  };
}
