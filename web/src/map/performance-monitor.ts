import type { RoadLodLevel } from './road-lod.js';

export const PERFORMANCE_EVENT_NAME = 'gisalgo:performance';

export interface FramePerformance {
  averageFps: number;
  averageFrameMs: number;
  p95FrameMs: number;
  maxFrameMs: number;
  sampleCount: number;
}

export interface RoadRenderStats {
  lod: RoadLodLevel;
  zoom: number;
  sourceWayCount: number;
  visibleWayCount: number;
  totalVertexCount: number;
  renderedVertexCount: number;
  indexBuildMs: number;
  viewportQueryMs: number;
}

export interface PerformanceSnapshot {
  timestamp: number;
  frame: FramePerformance;
  road: RoadRenderStats | null;
  networkLoadMs: number | null;
}

export interface PerformanceMonitorOptions {
  publishIntervalMs?: number;
  publish?: (snapshot: PerformanceSnapshot) => void;
  requestAnimationFrame?: (callback: FrameRequestCallback) => number;
  cancelAnimationFrame?: (id: number) => void;
}

export interface PerformanceMonitorHandle {
  start(): void;
  stop(): void;
  setRoadRender(stats: RoadRenderStats | null): void;
  setNetworkLoadMs(milliseconds: number): void;
  getSnapshot(): PerformanceSnapshot;
  dispose(): void;
}

const EMPTY_FRAME: FramePerformance = {
  averageFps: 0,
  averageFrameMs: 0,
  p95FrameMs: 0,
  maxFrameMs: 0,
  sampleCount: 0,
};

let latestSnapshot: PerformanceSnapshot | null = null;
const listeners = new Set<(snapshot: PerformanceSnapshot) => void>();

export function summarizeFrameDurations(durations: readonly number[]): FramePerformance {
  const valid = durations.filter((duration) => Number.isFinite(duration) && duration > 0);
  if (valid.length === 0) return { ...EMPTY_FRAME };
  const sorted = [...valid].sort((a, b) => a - b);
  let total = 0;
  for (const duration of sorted) total += duration;
  const averageFrameMs = total / sorted.length;
  const p95Index = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1);
  return {
    averageFps: averageFrameMs > 0 ? 1000 / averageFrameMs : 0,
    averageFrameMs,
    p95FrameMs: sorted[p95Index]!,
    maxFrameMs: sorted[sorted.length - 1]!,
    sampleCount: sorted.length,
  };
}

/** 读取最新性能快照；D 的图表模块可直接消费，无需改 shared 契约。 */
export function getLatestPerformanceSnapshot(): PerformanceSnapshot | null {
  return latestSnapshot;
}

/** 订阅主界面发布的帧率/路网渲染快照，返回取消订阅函数。 */
export function subscribePerformanceSnapshots(
  listener: (snapshot: PerformanceSnapshot) => void,
): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** 发布快照：模块级订阅与 window 自定义事件两条通道，供 D 的图表自由接入。 */
export function publishPerformanceSnapshot(snapshot: PerformanceSnapshot): void {
  latestSnapshot = snapshot;
  for (const listener of [...listeners]) listener(snapshot);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent<PerformanceSnapshot>(PERFORMANCE_EVENT_NAME, { detail: snapshot }),
    );
  }
}

/**
 * 创建 rAF 帧率采样器。每个发布周期汇总平均帧时间、FPS 与 p95，
 * 并附带最近一次路网加载与视口裁剪/LOD 统计。
 */
export function createPerformanceMonitor(
  options: PerformanceMonitorOptions = {},
): PerformanceMonitorHandle {
  const publishIntervalMs = Math.max(100, options.publishIntervalMs ?? 1000);
  const publish = options.publish ?? publishPerformanceSnapshot;
  const raf =
    options.requestAnimationFrame ??
    ((callback: FrameRequestCallback) => requestAnimationFrame(callback));
  const caf = options.cancelAnimationFrame ?? ((id: number) => cancelAnimationFrame(id));

  let running = false;
  let rafId = 0;
  let lastFrameAt: number | null = null;
  let windowStartedAt: number | null = null;
  let durations: number[] = [];
  let roadStats: RoadRenderStats | null = null;
  let networkLoadMs: number | null = null;
  let frameStats: FramePerformance = { ...EMPTY_FRAME };
  let snapshot: PerformanceSnapshot = {
    timestamp: Date.now(),
    frame: frameStats,
    road: null,
    networkLoadMs: null,
  };

  function emit(): void {
    snapshot = {
      timestamp: Date.now(),
      frame: { ...frameStats },
      road: roadStats,
      networkLoadMs,
    };
    publish(snapshot);
  }

  function tick(timestamp: number): void {
    if (!running) return;
    if (lastFrameAt !== null) {
      const delta = timestamp - lastFrameAt;
      // 切后台会暂停 rAF，恢复时的大间隔不是掉帧，丢弃该样本。
      if (delta > 0 && delta <= 250) durations.push(delta);
    }
    lastFrameAt = timestamp;
    if (windowStartedAt === null) windowStartedAt = timestamp;

    if (timestamp - windowStartedAt >= publishIntervalMs) {
      if (durations.length > 0) {
        frameStats = summarizeFrameDurations(durations);
        emit();
      }
      durations = [];
      windowStartedAt = timestamp;
    }
    rafId = raf(tick);
  }

  function stop(): void {
    running = false;
    if (rafId !== 0) {
      caf(rafId);
      rafId = 0;
    }
    lastFrameAt = null;
    windowStartedAt = null;
    durations = [];
  }

  return {
    start(): void {
      if (running) return;
      running = true;
      rafId = raf(tick);
    },
    stop,
    setRoadRender(stats): void {
      roadStats = stats;
      emit();
    },
    setNetworkLoadMs(milliseconds): void {
      networkLoadMs = Number.isFinite(milliseconds) && milliseconds >= 0 ? milliseconds : null;
      emit();
    },
    getSnapshot: () => snapshot,
    dispose: stop,
  };
}
