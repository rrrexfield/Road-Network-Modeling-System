// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Map as MaplibreMap } from 'maplibre-gl';

vi.mock('../../api-client.js', () => ({
  ApiHttpError: class ApiHttpError extends Error {},
  fetchNearestNode: vi.fn().mockResolvedValue(null),
  fetchNodeDetail: vi.fn(),
  fetchWayDetail: vi.fn(),
  postNetworkBatch: vi.fn(),
}));

import type { EditorTool } from '../../workspace-state.js';
import { createCanvasEditor } from './canvas-editor.js';

function fakeMap(): { map: MaplibreMap; handlers: Map<string, (event: unknown) => void> } {
  const handlers = new Map<string, (event: unknown) => void>();
  const map = {
    on: vi.fn((event: string, handler: (payload: unknown) => void) => {
      handlers.set(event, handler);
    }),
    off: vi.fn((event: string) => handlers.delete(event)),
    getCenter: () => ({ lat: 30.59, lng: 114.3 }),
    getZoom: () => 16,
    project: ([lon, lat]: [number, number]) => ({ x: lon, y: lat }),
    getCanvas: () => ({ style: { cursor: '' } }),
    dragPan: { enable: vi.fn(), disable: vi.fn() },
    doubleClickZoom: { enable: vi.fn(), disable: vi.fn() },
  } as unknown as MaplibreMap;
  return { map, handlers };
}

afterEach(() => {
  document.body.replaceChildren();
});

describe('画布编辑器 · 右键结束画路', () => {
  it('右键结束后打开完成表单，并停止折线跟随鼠标', async () => {
    const { map, handlers } = fakeMap();
    let tool: EditorTool = 'draw-way';
    const onToolChange = vi.fn((next: EditorTool) => {
      tool = next;
    });
    const editor = createCanvasEditor({
      map,
      getTool: () => tool,
      isActive: () => true,
      onToolChange,
      onLayersChange: vi.fn(),
      getRoadFeatures: () => [],
      onApplied: vi.fn(),
    });
    document.body.append(editor.element);

    editor.handleMapClick(114.3, 30.5, null);
    editor.handleMapClick(114.31, 30.51, null);
    await vi.waitFor(() =>
      expect(editor.element.querySelector('.canvas-editor__hint')?.textContent).toContain(
        '已放 2 个折点',
      ),
    );

    const preventDefault = vi.fn();
    handlers.get('contextmenu')?.({ preventDefault });
    expect(preventDefault).toHaveBeenCalled();
    expect(editor.element.querySelector<HTMLElement>('.canvas-editor__finish')?.hidden).toBe(false);
    expect(onToolChange).not.toHaveBeenCalled();

    handlers.get('mousemove')?.({ lngLat: { lng: 114.4, lat: 30.6 } });
    const lineLayer = editor.getLayers().find((layer) => layer.id === 'canvas-drawing-line') as
      { props: { data: [number, number][][] } } | undefined;
    expect(lineLayer?.props.data[0]).toHaveLength(2);
  });

  it('只有一个折点时右键会退出画路并切回选择工具', async () => {
    const { map, handlers } = fakeMap();
    let tool: EditorTool = 'draw-way';
    const onToolChange = vi.fn((next: EditorTool) => {
      tool = next;
    });
    const editor = createCanvasEditor({
      map,
      getTool: () => tool,
      isActive: () => true,
      onToolChange,
      onLayersChange: vi.fn(),
      getRoadFeatures: () => [],
      onApplied: vi.fn(),
    });
    document.body.append(editor.element);
    editor.handleMapClick(114.3, 30.5, null);
    await vi.waitFor(() =>
      expect(editor.element.querySelector('.canvas-editor__hint')?.textContent).toContain(
        '已放 1 个折点',
      ),
    );

    const preventDefault = vi.fn();
    handlers.get('contextmenu')?.({ preventDefault });
    expect(preventDefault).toHaveBeenCalled();
    expect(onToolChange).toHaveBeenCalledWith('select');
    expect(editor.element.querySelector<HTMLElement>('.canvas-editor__finish')?.hidden).toBe(true);
    expect(editor.getLayers().some((layer) => layer.id === 'canvas-drawing-line')).toBe(false);
  });
});
