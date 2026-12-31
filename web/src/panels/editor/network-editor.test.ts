// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NetworkEditResponse, NetworkImportResponse, RoadFeature } from '@gisalgo/shared';

const apiMocks = vi.hoisted(() => ({
  upsertNode: vi.fn(),
  deleteNode: vi.fn(),
  upsertWay: vi.fn(),
  deleteWay: vi.fn(),
  importNetwork: vi.fn(),
  exportNetwork: vi.fn(),
}));

vi.mock('./network-edit-api.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./network-edit-api.js')>();
  return { ...actual, ...apiMocks };
});

import { createNetworkEditor } from './network-editor.js';

const info: NetworkEditResponse = {
  generation: 4,
  nodeCount: 12,
  edgeCount: 30,
  wayCount: 6,
};

function buttonByText(root: HTMLElement, text: string): HTMLButtonElement {
  const button = [...root.querySelectorAll<HTMLButtonElement>('button')].find(
    (item) => item.textContent === text,
  );
  if (button === undefined) throw new Error(`找不到按钮: ${text}`);
  return button;
}

let autoConfirmAccept = true;
const confirmObserver = new MutationObserver(() => {
  const dialogs = document.querySelectorAll('body .ui-modal');
  for (const dialog of Array.from(dialogs)) {
    if (dialog.hasAttribute('data-auto-confirmed')) continue;
    dialog.setAttribute('data-auto-confirmed', '1');
    const selector = autoConfirmAccept ? '.ui-modal__confirm' : '.ui-modal__cancel';
    dialog.querySelector<HTMLButtonElement>(selector)?.click();
  }
});

beforeEach(() => {
  autoConfirmAccept = true;
  confirmObserver.observe(document.body, { childList: true, subtree: true });
  apiMocks.upsertNode.mockResolvedValue({ ok: true, data: info });
  apiMocks.deleteNode.mockResolvedValue({ ok: true, data: info });
  apiMocks.upsertWay.mockResolvedValue({ ok: true, data: info });
  apiMocks.deleteWay.mockResolvedValue({ ok: true, data: info });
});

afterEach(() => {
  confirmObserver.disconnect();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
  for (const mock of Object.values(apiMocks)) mock.mockReset();
});

describe('路网编辑与数据面板', () => {
  it('可把导入/导出按钮挂到外部标题框并打开对应弹窗', () => {
    const host = document.createElement('div');
    document.body.append(host);
    const editor = createNetworkEditor({ actionsContainer: host });
    document.body.append(editor.element);
    expect(host.querySelectorAll('button')).toHaveLength(2);
    expect(editor.element.querySelector('.network-editor__quick-actions')).toBeNull();
    buttonByText(host, '导入').click();
    expect(document.querySelector<HTMLElement>('.network-editor-modal')?.hidden).toBe(false);
    expect(document.querySelector('.network-editor-modal__title')?.textContent).toBe('导入路网');
  });

  it('默认收起表单，展开进入表单编辑并切换节点/道路页签，顶部有导入导出按钮', () => {
    const editor = createNetworkEditor();
    document.body.append(editor.element);
    const head = editor.element.querySelector<HTMLButtonElement>('.network-editor__head')!;
    expect(editor.element.classList.contains('is-collapsed')).toBe(true);
    expect(head.textContent).toContain('表单收起');

    head.click();
    expect(editor.element.classList.contains('is-editing')).toBe(true);
    expect(editor.element.querySelector('.network-editor__mode')?.textContent).toBe('表单编辑中');

    buttonByText(editor.element, '道路').click();
    const nodesPane = editor.element.querySelectorAll<HTMLElement>('.network-editor__pane')[0]!;
    const waysPane = editor.element.querySelectorAll<HTMLElement>('.network-editor__pane')[1]!;
    expect(nodesPane.hidden).toBe(true);
    expect(waysPane.hidden).toBe(false);
    expect(buttonByText(editor.element, '导入')).toBeDefined();
    expect(buttonByText(editor.element, '导出')).toBeDefined();
  });

  it('节点表单校验后确认保存，并回填展示版本状态', async () => {
    const onNetworkChanged = vi.fn();
    const editor = createNetworkEditor({ onNetworkChanged });
    document.body.append(editor.element);
    editor.element.querySelector<HTMLButtonElement>('.network-editor__head')!.click();
    const id = editor.element.querySelector<HTMLInputElement>('.network-editor__id')!;
    const coords = editor.element.querySelectorAll<HTMLInputElement>('.network-editor__coord');
    const lon = coords[0]!;
    const lat = coords[1]!;
    id.value = '900001';
    lon.value = '181';
    lat.value = '30.5';
    buttonByText(editor.element, '保存节点').click();
    expect(editor.element.querySelector('.network-editor__status')?.textContent).toContain(
      '经度需在',
    );
    expect(apiMocks.upsertNode).not.toHaveBeenCalled();

    lon.value = '114.305';
    buttonByText(editor.element, '保存节点').click();
    await vi.waitFor(() => expect(apiMocks.upsertNode).toHaveBeenCalled());
    expect(apiMocks.upsertNode).toHaveBeenCalledWith(900001, { lon: 114.305, lat: 30.5 });
    expect(editor.element.querySelector('.network-editor__status')?.textContent).toContain(
      '已保存节点 900001',
    );
    expect(onNetworkChanged).toHaveBeenCalledWith(info);
  });

  it('删除节点前确认，409 引用错误原样展示', async () => {
    apiMocks.deleteNode.mockResolvedValueOnce({
      ok: false,
      status: 409,
      message: '节点 900001 仍被道路引用: 900002；请先修改或删除这些道路',
    });
    const onNetworkChanged = vi.fn();
    const editor = createNetworkEditor({ onNetworkChanged });
    document.body.append(editor.element);
    editor.element.querySelector<HTMLButtonElement>('.network-editor__head')!.click();
    editor.element.querySelector<HTMLInputElement>('.network-editor__id')!.value = '900001';
    buttonByText(editor.element, '删除节点').click();
    await vi.waitFor(() => expect(apiMocks.deleteNode).toHaveBeenCalledWith(900001));
    expect(editor.element.querySelector('.network-editor__status')?.textContent).toContain(
      '仍被道路引用',
    );
    expect(onNetworkChanged).not.toHaveBeenCalled();

    autoConfirmAccept = false;
    buttonByText(editor.element, '删除节点').click();
    await new Promise((r) => setTimeout(r, 20));
    expect(apiMocks.deleteNode).toHaveBeenCalledTimes(1);
  });

  it('道路表单构造 nds 请求并显示保存结果', async () => {
    const editor = createNetworkEditor();
    document.body.append(editor.element);
    editor.element.querySelector<HTMLButtonElement>('.network-editor__head')!.click();
    buttonByText(editor.element, '道路').click();
    const pane = editor.element.querySelectorAll<HTMLElement>('.network-editor__pane')[1]!;
    const wayId = pane.querySelector<HTMLInputElement>('.network-editor__id')!;
    const name = pane.querySelector<HTMLInputElement>('.network-editor__name')!;
    const nds = pane.querySelector<HTMLTextAreaElement>('.network-editor__textarea')!;
    const highway = pane.querySelector<HTMLSelectElement>('select')!;
    wayId.value = '900002';
    highway.value = 'primary';
    name.value = '演示道路';
    nds.value = '900001, 900002';
    buttonByText(pane as HTMLElement, '保存道路').click();
    await vi.waitFor(() => expect(apiMocks.upsertWay).toHaveBeenCalled());
    expect(apiMocks.upsertWay).toHaveBeenCalledWith(900002, {
      highway: 'primary',
      name: '演示道路',
      nds: [900001, 900002],
    });
  });

  it('节点可地图取点并吸附最近路口，道路可地图选路并自动填入 nds', async () => {
    const onPickModeChange = vi.fn();
    const onSelectionChange = vi.fn();
    const resolveNodeAt = vi.fn().mockResolvedValue({
      nodeId: 1881981626,
      position: [114.302, 30.594] as [number, number],
    });
    const resolveWayNodes = vi.fn().mockResolvedValue([1001, 1002, 1003]);
    const editor = createNetworkEditor({
      onPickModeChange,
      onSelectionChange,
      resolveNodeAt,
      resolveWayNodes,
    });
    document.body.append(editor.element);
    editor.element.querySelector<HTMLButtonElement>('.network-editor__head')!.click();

    buttonByText(editor.element, '地图取点').click();
    expect(editor.getPickMode()).toBe('node');
    expect(onPickModeChange).toHaveBeenLastCalledWith('node');
    await editor.captureMapCoordinate(114.301, 30.593);
    expect(resolveNodeAt).toHaveBeenCalledWith(114.301, 30.593);
    expect(editor.element.querySelector<HTMLInputElement>('.network-editor__id')?.value).toBe(
      '1881981626',
    );
    expect(editor.element.querySelector('.network-editor__status')?.textContent).toContain(
      '已选择路口 1881981626',
    );
    expect(onSelectionChange).toHaveBeenLastCalledWith({
      kind: 'node',
      nodeId: 1881981626,
      position: [114.302, 30.594],
    });
    expect(editor.getPickMode()).toBeNull();

    buttonByText(editor.element, '道路').click();
    buttonByText(editor.element, '地图选路').click();
    expect(editor.getPickMode()).toBe('way');
    const feature: RoadFeature = {
      type: 'Feature',
      geometry: {
        type: 'LineString',
        coordinates: [
          [114.3, 30.5],
          [114.31, 30.51],
        ],
      },
      properties: { id: 7001, highway: 'primary', name: '测试道路', tags: {} },
    };
    await editor.captureRoad(feature);
    const wayPane = editor.element.querySelectorAll<HTMLElement>('.network-editor__pane')[1]!;
    expect(resolveWayNodes).toHaveBeenCalledWith(7001);
    expect(wayPane.querySelector<HTMLInputElement>('.network-editor__id')?.value).toBe('7001');
    expect(wayPane.querySelector<HTMLInputElement>('.network-editor__name')?.value).toBe(
      '测试道路',
    );
    expect(wayPane.querySelector<HTMLSelectElement>('select')?.value).toBe('primary');
    expect(wayPane.querySelector<HTMLTextAreaElement>('.network-editor__textarea')?.value).toBe(
      '1001, 1002, 1003',
    );
    expect(onSelectionChange).toHaveBeenLastCalledWith({
      kind: 'way',
      wayId: 7001,
      coordinates: [
        [114.3, 30.5],
        [114.31, 30.51],
      ],
    });
  });

  it('导入显示诊断/新版本，导出调用下载并展示 generation', async () => {
    const importResult: NetworkImportResponse = {
      ...info,
      format: 'geojson',
      diagnosticCount: 2,
      diagnostics: [
        { code: 'missing-node', featureIndex: 0 },
        { code: 'unsupported-geometry', featureIndex: 1 },
      ],
    };
    apiMocks.importNetwork.mockResolvedValue({ ok: true, data: importResult });
    const blob = new Blob(['{}']);
    apiMocks.exportNetwork.mockResolvedValue({
      ok: true,
      data: { blob, filename: 'gisalgo-network.geojson', generation: '4' },
    });
    Object.defineProperty(URL, 'createObjectURL', { value: vi.fn(() => 'blob:test') });
    Object.defineProperty(URL, 'revokeObjectURL', { value: vi.fn() });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);

    const onNetworkChanged = vi.fn();
    const editor = createNetworkEditor({ onNetworkChanged });
    document.body.append(editor.element);
    editor.element.querySelector<HTMLButtonElement>('.network-editor__head')!.click();
    buttonByText(editor.element, '导入').click();
    const modal = document.querySelector<HTMLElement>('.network-editor-modal')!;
    expect(modal.hidden).toBe(false);
    expect(modal.querySelector('.network-editor-modal__title')?.textContent).toBe('导入路网');
    const format = modal.querySelector<HTMLSelectElement>('.network-editor__grid--io select')!;
    const fileInput = modal.querySelector<HTMLInputElement>('.network-editor__file')!;
    const file = new File(['{}'], 'map.geojson', { type: 'application/json' });
    Object.defineProperty(fileInput, 'files', { value: [file], configurable: true });
    format.value = 'geojson';
    format.dispatchEvent(new Event('change', { bubbles: true }));
    buttonByText(modal, '导入并替换').click();
    await vi.waitFor(() => expect(apiMocks.importNetwork).toHaveBeenCalledWith('geojson', file));
    expect(modal.querySelector('.network-editor__diagnostics')?.textContent).toContain(
      '导入诊断 2 条',
    );
    expect(modal.querySelector('.network-editor-modal__status')?.textContent).toContain('第 4 版');
    expect(onNetworkChanged).toHaveBeenCalledWith(importResult);

    modal.querySelector<HTMLButtonElement>('.network-editor-modal__close')!.click();
    expect(modal.hidden).toBe(true);
    buttonByText(editor.element, '导出').click();
    expect(modal.hidden).toBe(false);
    expect(modal.querySelector('.network-editor-modal__title')?.textContent).toBe('导出路网');
    buttonByText(modal, '导出并下载').click();
    await vi.waitFor(() => expect(apiMocks.exportNetwork).toHaveBeenCalledWith('geojson', true));
    expect(modal.querySelector('.network-editor-modal__status')?.textContent).toContain('第 4 版');
  });
});
