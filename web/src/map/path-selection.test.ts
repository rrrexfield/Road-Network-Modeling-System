// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Map as MaplibreMap } from 'maplibre-gl';
import type { SearchTrace } from '@gisalgo/shared';

const fetchPathMock = vi.fn();
vi.mock('../api-client.js', () => ({ fetchPath: (...args: unknown[]) => fetchPathMock(...args) }));

import { createPathSelection } from './path-selection.js';

const trace: SearchTrace = {
  steps: [{ step: 1, edgeId: 0, nodeId: 1, g: 1, h: 1, f: 2 }],
  frontiers: [{ step: 1, queueSize: 0, top: [] }],
  finalPath: { distance: 1, nodeIds: [0, 1], edgeIds: [0] },
  expandedEdges: 1,
  poppedEntries: 1,
  elapsedMs: 1,
};

afterEach(() => {
  document.body.replaceChildren();
  fetchPathMock.mockReset();
});

describe('选路卡 A* 回放开关', () => {
  it('A* 模式强制基础原图请求 trace，并把轨迹交给回放面板', async () => {
    let clickHandler: ((event: { lngLat: { lng: number; lat: number } }) => void) | undefined;
    const map = {
      on: vi.fn((event: string, handler: typeof clickHandler) => {
        if (event === 'click') clickHandler = handler;
      }),
      off: vi.fn(),
      getCanvas: () => ({ style: { cursor: '' } }),
      getZoom: () => 12,
    } as unknown as MaplibreMap;
    fetchPathMock.mockResolvedValue({
      ok: true,
      path: {
        distance: 1,
        nodeIds: [0, 1],
        edgeIds: [0],
        coordinates: [
          [114, 30],
          [114.001, 30],
        ],
        from: [114, 30],
        to: [114.001, 30],
        trace,
      },
    });
    const onTrace = vi.fn();
    const handle = createPathSelection({
      map,
      container: document.body,
      onLayersChange: vi.fn(),
      getMode: () => 'car',
      getWeightParams: () => ({ speedFactor: 1, speedOverridesKmh: {} }),
      onSearchTraceChange: onTrace,
    });
    expect(handle.element.querySelector<HTMLElement>('.path-select__metric')!.hidden).toBe(true);
    expect(handle.element.querySelector<HTMLElement>('.path-select__algorithm')!.hidden).toBe(true);
    expect(handle.element.querySelector<HTMLElement>('.path-select__cross')!.hidden).toBe(true);
    handle.element.querySelector<HTMLButtonElement>('.path-select__toggle')!.click();
    expect(handle.element.querySelector<HTMLElement>('.path-select__metric')!.hidden).toBe(false);
    expect(handle.element.querySelector<HTMLElement>('.path-select__algorithm')!.hidden).toBe(
      false,
    );
    expect(handle.element.querySelector<HTMLElement>('.path-select__cross')!.hidden).toBe(false);
    const astar = [...handle.element.querySelectorAll<HTMLButtonElement>('button')].find(
      (button) => button.textContent === 'A* 回放',
    )!;
    astar.click();
    clickHandler?.({ lngLat: { lng: 114, lat: 30 } });
    clickHandler?.({ lngLat: { lng: 114.001, lat: 30 } });
    await vi.waitFor(() => expect(onTrace).toHaveBeenCalled());
    expect(fetchPathMock).toHaveBeenCalledWith(
      [114, 30],
      [114.001, 30],
      'time',
      undefined,
      undefined,
      { speedFactor: 1, speedOverridesKmh: {} },
      { algorithm: 'astar', trace: true },
    );
    expect(onTrace).toHaveBeenCalledWith({
      trace,
      coordinates: [
        [114, 30],
        [114.001, 30],
      ],
    });

    expect(handle.getLayers().map((layer) => layer.id)).toContain('path-line');
    handle.setReplayDisplayed(true);
    expect(handle.getLayers().map((layer) => layer.id)).not.toContain('path-line');
    handle.setReplayDisplayed(false);
    expect(handle.getLayers().map((layer) => layer.id)).toContain('path-line');

    // 已有完整起终点时再次点击地图是重新选起点，旧回放应立刻消失。
    clickHandler?.({ lngLat: { lng: 114.2, lat: 30.2 } });
    expect(onTrace).toHaveBeenLastCalledWith(null);
    expect(handle.getLayers().map((layer) => layer.id)).not.toContain('path-line');
  });
});
