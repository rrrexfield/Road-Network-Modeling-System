// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { createPerformanceStatus } from './performance-status.js';
import type { PerformanceSnapshot } from './performance-monitor.js';

function snapshot(overrides: Partial<PerformanceSnapshot> = {}): PerformanceSnapshot {
  return {
    timestamp: 1,
    frame: {
      averageFps: 60,
      averageFrameMs: 16.7,
      p95FrameMs: 18.1,
      maxFrameMs: 20.4,
      sampleCount: 60,
    },
    road: {
      lod: 'coarse',
      zoom: 11,
      sourceWayCount: 54_864,
      visibleWayCount: 52_025,
      totalVertexCount: 622_012,
      renderedVertexCount: 183_178,
      indexBuildMs: 250.4,
      viewportQueryMs: 2.9,
    },
    networkLoadMs: 730,
    ...overrides,
  };
}

afterEach(() => {
  document.body.replaceChildren();
});

describe('底部性能徽标', () => {
  it('以紧凑单行显示 FPS、LOD、Way/顶点与加载耗时', () => {
    const status = createPerformanceStatus();
    document.body.append(status.element);
    status.update(snapshot());

    const text = status.element.textContent ?? '';
    expect(text).toContain('60 FPS');
    expect(text).toContain('16.7 ms');
    expect(text).toContain('粗 LOD');
    expect(text).toContain('路 5.2万/5.5万');
    expect(text).toContain('点 18.3万/62.2万');
    expect(text).toContain('载入 730 ms');
    expect(status.element.classList.contains('chip-ok')).toBe(true);
    expect(status.element.title).toContain('p95 18.1 ms');
    expect(status.element.title).toContain('模型构建 250.4 ms');
  });

  it('按帧率切换正常/告警/异常状态，采样前显示占位文案', () => {
    const status = createPerformanceStatus();
    document.body.append(status.element);
    expect(status.element.textContent).toContain('采样中');
    expect(status.element.classList.contains('chip-wait')).toBe(true);

    status.update(
      snapshot({
        frame: {
          averageFps: 40,
          averageFrameMs: 25,
          p95FrameMs: 28,
          maxFrameMs: 30,
          sampleCount: 60,
        },
      }),
    );
    expect(status.element.classList.contains('chip-wait')).toBe(true);

    status.update(
      snapshot({
        frame: {
          averageFps: 25,
          averageFrameMs: 40,
          p95FrameMs: 45,
          maxFrameMs: 50,
          sampleCount: 60,
        },
      }),
    );
    expect(status.element.classList.contains('chip-bad')).toBe(true);
  });
});
