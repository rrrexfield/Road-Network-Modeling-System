// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SearchTrace } from '@gisalgo/shared';
import { createSearchReplayPanel } from './search-replay-panel.js';
import type { SearchTraceGeometry } from './search-trace-geometry.js';

const trace: SearchTrace = {
  steps: [
    { step: 1, edgeId: 0, nodeId: 1, g: 1, h: 3, f: 4 },
    { step: 2, edgeId: 1, nodeId: 2, g: 2, h: 0, f: 2 },
  ],
  frontiers: [{ step: 1, queueSize: 1, top: [{ edgeId: 1, f: 2 }] }],
  finalPath: { distance: 2, nodeIds: [0, 1, 2], edgeIds: [0, 1] },
  expandedEdges: 2,
  poppedEntries: 2,
  elapsedMs: 1.5,
};

const geometry: SearchTraceGeometry = {
  edges: new Map([
    [0, { id: 0, wayId: 10, from: [0, 0], to: [1, 0] }],
    [1, { id: 1, wayId: 11, from: [1, 0], to: [2, 0] }],
  ]),
};

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

describe('A* 回放面板', () => {
  it('显示三态图层并支持拖动到最终路径', () => {
    vi.stubGlobal(
      'requestAnimationFrame',
      vi.fn(() => 1),
    );
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    const onChange = vi.fn();
    const panel = createSearchReplayPanel({ onLayersChange: onChange });
    document.body.append(panel.element);
    panel.setTrace({
      trace,
      finalCoordinates: [
        [0, 0],
        [1, 0],
        [2, 0],
      ],
      geometry,
    });
    expect(panel.element.hidden).toBe(false);
    let ids = panel.getLayers().map((layer) => layer.id);
    expect(ids).toContain('search-replay-visited-edges');
    expect(ids).toContain('search-replay-frontier');
    expect(ids).not.toContain('search-replay-final-path');

    const slider = panel.element.querySelector<HTMLInputElement>('.search-replay__timeline')!;
    slider.value = '1000';
    slider.dispatchEvent(new window.Event('input', { bubbles: true }));
    ids = panel.getLayers().map((layer) => layer.id);
    expect(ids).toContain('search-replay-final-path');
    expect(panel.element.querySelector('.search-replay__progress')?.textContent).toContain(
      '最终路径',
    );
  });

  it('播放/暂停按钮更新状态，关闭会清空图层', () => {
    vi.stubGlobal(
      'requestAnimationFrame',
      vi.fn(() => 7),
    );
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    const panel = createSearchReplayPanel({ onLayersChange: vi.fn() });
    document.body.append(panel.element);
    panel.setTrace({
      trace,
      finalCoordinates: [
        [0, 0],
        [1, 0],
        [2, 0],
      ],
      geometry,
    });
    const play = panel.element.querySelector<HTMLButtonElement>('.search-replay__play')!;
    play.click();
    expect(play.textContent).toBe('暂停');
    play.click();
    expect(play.textContent).toBe('播放');
    panel.element.querySelector<HTMLButtonElement>('.search-replay__close')!.click();
    expect(panel.element.hidden).toBe(true);
    expect(panel.getLayers()).toEqual([]);
  });

  it('用户点关闭会通知宿主恢复静态路径，程序性 clear 不通知', () => {
    const onDismiss = vi.fn();
    const panel = createSearchReplayPanel({ onLayersChange: vi.fn(), onDismiss });
    document.body.append(panel.element);
    panel.setTrace({
      trace,
      finalCoordinates: [
        [0, 0],
        [1, 0],
        [2, 0],
      ],
      geometry,
    });

    panel.element.querySelector<HTMLButtonElement>('.search-replay__close')!.click();
    expect(onDismiss).toHaveBeenCalledTimes(1);

    panel.setTrace({
      trace,
      finalCoordinates: [
        [0, 0],
        [1, 0],
        [2, 0],
      ],
      geometry,
    });
    panel.clear();
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});
