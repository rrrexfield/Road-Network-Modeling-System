import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createPerformanceMonitor,
  getLatestPerformanceSnapshot,
  publishPerformanceSnapshot,
  subscribePerformanceSnapshots,
  summarizeFrameDurations,
  type PerformanceSnapshot,
  type RoadRenderStats,
} from './performance-monitor.js';

const roadStats: RoadRenderStats = {
  lod: 'coarse',
  zoom: 11,
  sourceWayCount: 1000,
  visibleWayCount: 300,
  totalVertexCount: 10000,
  renderedVertexCount: 2400,
  indexBuildMs: 20,
  viewportQueryMs: 1.5,
};

const originalSnapshot = getLatestPerformanceSnapshot();

afterEach(() => {
  vi.restoreAllMocks();
  if (originalSnapshot !== null) publishPerformanceSnapshot(originalSnapshot);
});

describe('前端性能采样器', () => {
  it('汇总平均 FPS、平均帧时间、p95 与最大帧时间', () => {
    const stats = summarizeFrameDurations([16, 16, 100, 16, 16]);
    expect(stats.sampleCount).toBe(5);
    expect(stats.averageFrameMs).toBeCloseTo(32.8, 5);
    expect(stats.averageFps).toBeCloseTo(1000 / 32.8, 5);
    expect(stats.p95FrameMs).toBe(100);
    expect(stats.maxFrameMs).toBe(100);
    expect(summarizeFrameDurations([])).toEqual({
      averageFps: 0,
      averageFrameMs: 0,
      p95FrameMs: 0,
      maxFrameMs: 0,
      sampleCount: 0,
    });
  });

  it('按周期发布帧率，并立即合并路网渲染与加载耗时', () => {
    const queue: FrameRequestCallback[] = [];
    let nextId = 1;
    const requestAnimationFrame = vi.fn((callback: FrameRequestCallback) => {
      queue.push(callback);
      return nextId++;
    });
    const cancelAnimationFrame = vi.fn();
    const published: PerformanceSnapshot[] = [];
    const monitor = createPerformanceMonitor({
      publishIntervalMs: 1000,
      publish: (snapshot) => published.push(snapshot),
      requestAnimationFrame,
      cancelAnimationFrame,
    });

    monitor.start();
    for (let timestamp = 0; timestamp <= 1056; timestamp += 16) {
      const callback = queue.shift();
      expect(callback).toBeDefined();
      callback!(timestamp);
    }

    const frameSnapshot = published.find((snapshot) => snapshot.frame.sampleCount > 0);
    expect(frameSnapshot).toBeDefined();
    expect(frameSnapshot!.frame.averageFps).toBeCloseTo(62.5, 5);
    expect(frameSnapshot!.frame.averageFrameMs).toBe(16);

    monitor.setRoadRender(roadStats);
    expect(published.at(-1)?.road).toEqual(roadStats);
    monitor.setNetworkLoadMs(1234.5);
    expect(published.at(-1)?.networkLoadMs).toBe(1234.5);

    monitor.dispose();
    expect(cancelAnimationFrame).toHaveBeenCalled();
  });

  it('支持模块化订阅及最新快照读取', () => {
    const listener = vi.fn();
    const unsubscribe = subscribePerformanceSnapshots(listener);
    const snapshot: PerformanceSnapshot = {
      timestamp: 1,
      frame: {
        averageFps: 60,
        averageFrameMs: 16.667,
        p95FrameMs: 18,
        maxFrameMs: 20,
        sampleCount: 60,
      },
      road: roadStats,
      networkLoadMs: 800,
    };
    publishPerformanceSnapshot(snapshot);
    expect(listener).toHaveBeenCalledWith(snapshot);
    expect(getLatestPerformanceSnapshot()).toEqual(snapshot);
    unsubscribe();
    publishPerformanceSnapshot({ ...snapshot, timestamp: 2 });
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
