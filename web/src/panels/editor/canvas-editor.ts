import type { Layer } from '@deck.gl/core';
import { PathLayer, ScatterplotLayer } from '@deck.gl/layers';
import type { Map as MaplibreMap, MapMouseEvent } from 'maplibre-gl';
import { HIGHWAY_COLORS, type NetworkBatchOperation, type RoadFeature } from '@gisalgo/shared';
import {
  ApiHttpError,
  fetchNearestNode,
  fetchNodeDetail,
  fetchWayDetail,
  postNetworkBatch,
} from '../../api-client.js';
import { choiceDialog, toast } from '../../ui-feedback.js';
import type { EditorTool } from '../../workspace-state.js';
import { invertBatchOperations, DraftSession, type Position, type WayDraftValue } from './canvas-draft-model.js';
import type { NetworkEditResponse } from '@gisalgo/shared';
import './canvas-editor.css';

const HALO: [number, number, number, number] = [255, 255, 255, 230];
const GOLD: [number, number, number, number] = [242, 198, 109, 255];
const GOLD_SOFT: [number, number, number, number] = [242, 198, 109, 145];
const DARK: [number, number, number, number] = [12, 16, 20, 235];
const RED: [number, number, number, number] = [232, 136, 136, 220];
const GREEN: [number, number, number, number] = [127, 214, 160, 255];

const HIGHWAY_LABELS: Record<string, string> = {
  motorway: '高速公路',
  motorway_link: '高速匝道',
  trunk: '干线公路',
  trunk_link: '干线匝道',
  primary: '主要道路',
  primary_link: '主要道路连接',
  secondary: '次要道路',
  secondary_link: '次要道路连接',
  tertiary: '三级道路',
  residential: '居住区道路',
  unclassified: '普通道路',
  service: '服务道路',
  living_street: '生活街道',
  pedestrian: '步行街',
  footway: '步行道',
  cycleway: '自行车道',
  path: '小径',
};

interface DrawingPoint {
  nodeId: number;
  position: Position;
  isNew: boolean;
}

interface HandlePoint {
  nodeId: number;
  position: Position;
}

interface CommittedHistoryEntry {
  forward: NetworkBatchOperation[];
  inverse: NetworkBatchOperation[];
}

export interface CanvasEditorOptions {
  map: MaplibreMap;
  getTool: () => EditorTool;
  isActive: () => boolean;
  onToolChange: (tool: EditorTool) => void;
  onLayersChange: () => void;
  getRoadFeatures: () => RoadFeature[];
  /** 提交成功后的回调（携带服务端返回的 generation 与规模）。 */
  onApplied: (info: NetworkEditResponse) => void;
}

export interface CanvasEditorHandle {
  element: HTMLElement;
  setTool: (tool: EditorTool) => void;
  getLayers: () => Layer[];
  /** 由统一地图点击分发调用（编辑模式非禁转工具时）。 */
  handleMapClick: (lon: number, lat: number, road: RoadFeature | null) => void;
  undo: () => Promise<void>;
  redo: () => Promise<void>;
  applyDraft: () => Promise<void>;
  discardDraft: () => void;
  /** 供 Enter / Esc 调用：完成当前画线或取消进行中操作；返回是否已消费该动作。 */
  finishDrawing: () => boolean;
  cancelInProgress: () => boolean;
  /** 快捷键 Delete：删除当前选中的节点/道路到草稿。 */
  deleteSelected: () => void;
  hasDraft: () => boolean;
  dispose: () => void;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className !== undefined) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(className: string, text: string, onClick: () => void): HTMLButtonElement {
  const node = el('button', className, text);
  node.type = 'button';
  node.addEventListener('click', onClick);
  return node;
}

function wayValueFromDetail(d: { highway: string; name?: string; tags: Record<string, string>; nds: number[] }): WayDraftValue {
  return {
    highway: d.highway,
    ...(d.name !== undefined ? { name: d.name } : {}),
    tags: { ...d.tags },
    nds: [...d.nds],
  };
}

function highwaySelect(selected: string): HTMLSelectElement {
  const select = el('select', 'canvas-editor__input');
  const keys = new Set([...Object.keys(HIGHWAY_LABELS), ...Object.keys(HIGHWAY_COLORS)]);
  if (!keys.has(selected)) keys.add(selected);
  for (const key of keys) {
    const option = el('option', undefined, HIGHWAY_LABELS[key] ?? key);
    option.value = key;
    if (key === selected) option.selected = true;
    select.append(option);
  }
  return select;
}

/**
 * 画布直编控制器：在地图上直接加点、连点画路、拖拽移动节点、标记删除，
 * 所有操作先进入本地草稿（即时撤销/重做），「应用更改」时合并为一次批量请求提交。
 */
export function createCanvasEditor(options: CanvasEditorOptions): CanvasEditorHandle {
  const session = new DraftSession();
  const knownPositions = new Map<number, Position>();
  const wayDetailCache = new Map<number, WayDraftValue>();
  const nodePositionCache = new Map<number, Position>();

  let drawingPoints: DrawingPoint[] = [];
  let hoverPoint: Position | null = null;
  let finishFormVisible = false;
  let selectedNodeId: number | null = null;
  let selectedWayId: number | null = null;
  let lastTool: EditorTool = options.getTool();
  let dragging: { nodeId: number; from: Position; current: Position; moved: boolean } | null = null;
  let suppressClick = false;
  let busy = false;
  let pickChain: Promise<void> = Promise.resolve();
  let provisionalSeq = 1;
  const historyStack: CommittedHistoryEntry[] = [];
  const committedRedoStack: CommittedHistoryEntry[] = [];

  let featureCacheSource: readonly RoadFeature[] | null = null;
  let featureById = new Map<number, RoadFeature>();

  // ---- DOM 骨架 ----
  const root = el('div', 'canvas-editor');
  const toolsBar = el('div', 'canvas-editor__tools');
  toolsBar.setAttribute('role', 'toolbar');
  toolsBar.setAttribute('aria-label', '画布编辑工具');
  const toolDefs: { tool: EditorTool; label: string; hint: string }[] = [
    { tool: 'select', label: '选择', hint: '选择' },
    { tool: 'add-node', label: '加点', hint: '加点' },
    { tool: 'draw-way', label: '画路', hint: '画路' },
    { tool: 'delete', label: '删除', hint: '删除' },
    { tool: 'turn', label: '禁转', hint: '禁转' },
  ];
  const toolButtons = new Map<EditorTool, HTMLButtonElement>();
  for (const def of toolDefs) {
    const btn = button('canvas-editor__tool', def.label, () => options.onToolChange(def.tool));
    btn.dataset.tool = def.tool;
    btn.title = `${def.hint}（快捷键 ${def.tool[0]?.toUpperCase()}）`;
    toolButtons.set(def.tool, btn);
    toolsBar.append(btn);
  }

  const hint = el('div', 'canvas-editor__hint');
  const selectedCard = el('div', 'canvas-editor__selected');
  selectedCard.hidden = true;

  const finishCard = el('div', 'canvas-editor__finish');
  finishCard.hidden = true;
  finishCard.append(el('div', 'canvas-editor__card-title', '完成这条道路'));
  const finishName = el('input', 'canvas-editor__input');
  finishName.setAttribute('aria-label', '道路名称（可选）');
  finishName.placeholder = '道路名称（可选）';
  finishName.setAttribute('aria-label', '道路名称');
  const finishHighway = highwaySelect('residential');
  finishHighway.setAttribute('aria-label', '道路等级');
  const finishActions = el('div', 'canvas-editor__row');
  const finishConfirm = button('canvas-editor__btn is-primary', '加入草稿', () => commitDrawing());
  const finishContinue = button('canvas-editor__btn', '继续加点', () => {
    finishFormVisible = false;
    renderChrome();
  });
  const finishCancel = button('canvas-editor__btn', '取消画线', () => resetDrawing());
  finishActions.append(finishConfirm, finishContinue, finishCancel);
  finishCard.append(finishName, finishHighway, finishActions);

  const draftBox = el('div', 'canvas-editor__draft');
  const summaryText = el('div', 'canvas-editor__summary');
  const draftRow1 = el('div', 'canvas-editor__row');
  const applyBtn = button('canvas-editor__btn is-primary', '应用更改', () => void applyDraft());
  applyBtn.dataset.action = 'apply-draft';
  const discardBtn = button('canvas-editor__btn', '放弃草稿', () => discardDraft());
  draftRow1.append(applyBtn, discardBtn);
  const draftRow2 = el('div', 'canvas-editor__row');
  const undoBtn = button('canvas-editor__btn', '撤销', () => void undo());
  undoBtn.dataset.action = 'undo-draft';
  const redoBtn = button('canvas-editor__btn', '重做', () => void redo());
  redoBtn.dataset.action = 'redo-draft';
  const undoCommitBtn = button('canvas-editor__btn', '撤回上次提交', () => void undoCommittedBatch());
  undoCommitBtn.dataset.action = 'undo-committed';
  draftRow2.append(undoBtn, redoBtn, undoCommitBtn);
  draftBox.append(summaryText, draftRow1, draftRow2);

  const ioNote = el(
    'div',
    'canvas-editor__note',
    '更改先存为草稿；点「应用更改」一次写入内存。需要永久保留请导出文件。',
  );
  root.append(toolsBar, hint, selectedCard, finishCard, draftBox, ioNote);

  function getFeatureById(wayId: number): RoadFeature | undefined {
    const features = options.getRoadFeatures();
    if (features !== featureCacheSource) {
      featureCacheSource = features;
      featureById = new Map(features.map((f) => [f.properties.id, f]));
    }
    return featureById.get(wayId);
  }

  function snapRadiusMeters(pixelRadius: number): number {
    const lat = options.map.getCenter().lat;
    const metersPerPixel = (156543.03392 * Math.cos((lat * Math.PI) / 180)) / Math.pow(2, options.map.getZoom());
    return Math.max(5, Math.min(80, metersPerPixel * pixelRadius));
  }

  function positionOf(nodeId: number): Position | null {
    if (dragging !== null && dragging.nodeId === nodeId) {
      return [dragging.current[0], dragging.current[1]];
    }
    const draft = session.getState();
    const added = draft.addedNodes.get(nodeId);
    if (added !== undefined) return [added.lon, added.lat];
    const moved = draft.movedNodes.get(nodeId);
    if (moved !== undefined) return [...moved.to];
    const known = knownPositions.get(nodeId);
    if (known !== undefined) return [known[0], known[1]];
    const cachedNode = nodePositionCache.get(nodeId);
    return cachedNode !== undefined ? [cachedNode[0], cachedNode[1]] : null;
  }

  function handlePoints(): HandlePoint[] {
    const points: HandlePoint[] = [];
    const draft = session.getState();
    if (selectedWayId !== null && !draft.deletedWays.has(selectedWayId)) {
      const wayVal = draft.addedWays.get(selectedWayId) ?? draft.modifiedWays.get(selectedWayId)?.after;
      const baseNds = wayVal?.nds ?? [...draftNdsForSelectedWay()];
      for (const id of baseNds) {
        const pos = positionOf(id);
        if (pos !== null) points.push({ nodeId: id, position: pos });
      }
    }
    if (selectedNodeId !== null && !draft.deletedNodes.has(selectedNodeId)) {
      const pos = positionOf(selectedNodeId);
      if (pos !== null && !points.some((p) => p.nodeId === selectedNodeId)) {
        points.push({ nodeId: selectedNodeId, position: pos });
      }
    }
    for (const [id, rec] of draft.addedNodes) {
      if (!points.some((p) => p.nodeId === id)) points.push({ nodeId: id, position: [rec.lon, rec.lat] });
    }
    for (const [id, rec] of draft.movedNodes) {
      if (!points.some((p) => p.nodeId === id)) points.push({ nodeId: id, position: [...rec.to] });
    }
    return points;
  }

  let selectedWayBaseNds: number[] = [];
  function draftNdsForSelectedWay(): number[] {
    return selectedWayBaseNds;
  }

  function renderChrome(): void {
    const tool = options.getTool();
    for (const [key, btn] of toolButtons) {
      btn.classList.toggle('is-active', key === tool);
      btn.setAttribute('aria-pressed', String(key === tool));
    }

    if (tool === 'turn') hint.textContent = '在地图上点击一个交叉路口以设置禁转（建议放大到路口级）。';
    else if (drawingPoints.length > 0 && finishFormVisible) {
      hint.textContent = `已采集 ${drawingPoints.length} 个折点：填写道路信息加入草稿，或点「继续加点」。`;
    } else if (tool === 'draw-way') {
      hint.textContent =
        drawingPoints.length === 0
          ? '画路：单击放置折点（靠近已有节点会自动吸附），双击、右键或 Enter 结束一条道路。'
          : `已放 ${drawingPoints.length} 个折点：继续单击加点，或点「完成画线」（Enter / 右键）。`;
    } else if (tool === 'add-node') hint.textContent = '加点：在地图上连续单击即可放置新节点（Esc 退出工具）。';
    else if (tool === 'delete') hint.textContent = '删除：点击道路或节点标记为删除（加入草稿后仍可撤销）。';
    else hint.textContent = '选择：点击道路改名称/等级，或点击节点后用鼠标拖动手柄移动位置。';

    // 进行中的画线快捷完成按钮
    const existingFinishBtn = root.querySelector('[data-action="finish-way"]');
    if (tool === 'draw-way' && drawingPoints.length >= 2 && !finishFormVisible) {
      if (existingFinishBtn === null) {
        const btn = button('canvas-editor__btn is-primary canvas-editor__quick-finish', `完成画线（${drawingPoints.length} 点）`, () => openFinishForm());
        btn.dataset.action = 'finish-way';
        root.insertBefore(btn, selectedCard);
      } else {
        existingFinishBtn.textContent = `完成画线（${drawingPoints.length} 点）`;
      }
    } else if (existingFinishBtn !== null) {
      existingFinishBtn.remove();
    }

    finishCard.hidden = !(tool === 'draw-way' && finishFormVisible);

    renderSelectedCard();
    const s = session.summary();
    const parts: string[] = [];
    if (s.addedNodes > 0) parts.push(`新建节点 ${s.addedNodes}`);
    if (s.movedNodes > 0) parts.push(`移动节点 ${s.movedNodes}`);
    if (s.deletedNodes > 0) parts.push(`删节点 ${s.deletedNodes}`);
    if (s.addedWays > 0) parts.push(`新建道路 ${s.addedWays}`);
    if (s.modifiedWays > 0) parts.push(`改道路 ${s.modifiedWays}`);
    if (s.deletedWays > 0) parts.push(`删道路 ${s.deletedWays}`);
    summaryText.textContent = parts.length === 0 ? '暂无未应用的草稿' : `未应用草稿：${parts.join('、')}`;
    applyBtn.disabled = busy || parts.length === 0;
    discardBtn.disabled = busy || (parts.length === 0 && drawingPoints.length === 0);
    undoBtn.disabled = busy || (!session.canUndo() && drawingPoints.length === 0);
    redoBtn.disabled = busy || (!session.canRedo() && committedRedoStack.length === 0);
    undoCommitBtn.hidden = session.canUndo() || parts.length > 0;
    undoCommitBtn.disabled = busy || historyStack.length === 0;
    undoCommitBtn.textContent = `撤回上次提交（共 ${historyStack.length} 步可撤）`;
  }

  function renderSelectedCard(): void {
    selectedCard.replaceChildren();
    const draft = session.getState();
    if (selectedWayId !== null) {
      const wayId = selectedWayId;
      const baseVal: WayDraftValue | undefined =
        draft.addedWays.get(wayId) ??
        draft.modifiedWays.get(wayId)?.after ??
        wayDetailCache.get(wayId) ??
        (() => {
          const f = getFeatureById(wayId);
          if (f === undefined) return undefined;
          return { highway: f.properties.highway, ...(f.properties.name !== undefined ? { name: f.properties.name } : {}), tags: f.properties.tags, nds: selectedWayBaseNds };
        })();
      if (baseVal === undefined) {
        selectedCard.hidden = true;
        return;
      }
      selectedCard.hidden = false;
      selectedCard.append(
        el('div', 'canvas-editor__card-title', baseVal.name ? `道路：${baseVal.name}` : `已选中一条道路`),
      );
      const high = highwaySelect(baseVal.highway);
      high.setAttribute('aria-label', '修改道路等级');
      high.addEventListener('change', () => {
        session.updateDraftWay(wayId, { highway: high.value }, baseVal);
        renderChrome();
        options.onLayersChange();
      });
      const nameInput = el('input', 'canvas-editor__input');
      nameInput.value = baseVal.name ?? '';
      nameInput.placeholder = '道路名称';
      nameInput.setAttribute('aria-label', '修改道路名称');
      const saveNameBtn = button('canvas-editor__btn', '改名称', () => {
        const trimmed = nameInput.value.trim();
        session.updateDraftWay(
          wayId,
          { name: trimmed === '' ? undefined : trimmed },
          baseVal,
        );
        toast('道路名称已更新到草稿', 'ok');
        renderChrome();
        options.onLayersChange();
      });
      const nameRow = el('div', 'canvas-editor__row');
      nameRow.append(nameInput, saveNameBtn);
      const actionRow = el('div', 'canvas-editor__row');
      actionRow.append(
        button('canvas-editor__btn is-danger', '删除道路', () => void markDeleteWay(wayId)),
        button('canvas-editor__btn', '取消选择', () => clearSelection()),
      );
      selectedCard.append(el('div', 'canvas-editor__field-label', '道路等级'), high, nameRow, actionRow);
      selectedCard.append(el('div', 'canvas-editor__field-label', '拖动金色手柄可移动该道路的节点'));
      return;
    }

    if (selectedNodeId !== null) {
      const id = selectedNodeId;
      const pos = positionOf(id);
      selectedCard.hidden = false;
      const isDraftNew = draft.addedNodes.has(id);
      const title = isDraftNew ? '新建的草稿节点' : draft.movedNodes.has(id) ? '已移动节点（未提交）' : '选中的节点';
      selectedCard.append(el('div', 'canvas-editor__card-title', title));
      if (pos !== null) {
        selectedCard.append(
          el('div', 'canvas-editor__coord', `经度 ${pos[0].toFixed(6)} · 纬度 ${pos[1].toFixed(6)}`),
        );
      }
      const row = el('div', 'canvas-editor__row');
      row.append(
        button('canvas-editor__btn is-danger', isDraftNew ? '移除草稿节点' : '删除节点', () => void markDeleteNode(id)),
        button('canvas-editor__btn', '取消选择', () => clearSelection()),
      );
      selectedCard.append(row, el('div', 'canvas-editor__field-label', '按住金色手柄拖动即可移动该节点'));
      return;
    }
    selectedCard.hidden = true;
  }

  function clearSelection(): void {
    selectedNodeId = null;
    selectedWayId = null;
    selectedWayBaseNds = [];
    renderChrome();
    options.onLayersChange();
  }

  function resetDrawing(): void {
    for (const p of drawingPoints) {
      if (p.isNew) knownPositions.delete(p.nodeId);
    }
    drawingPoints = [];
    hoverPoint = null;
    finishFormVisible = false;
    renderChrome();
    options.onLayersChange();
  }

  function uniqueDrawingPoints(): DrawingPoint[] {
    const out: DrawingPoint[] = [];
    for (const p of drawingPoints) {
      const last = out[out.length - 1];
      if (last !== undefined && Math.hypot(last.position[0] - p.position[0], last.position[1] - p.position[1]) < 1e-7) {
        continue;
      }
      out.push(p);
    }
    if (out.length >= 2) {
      const first = out[0]!;
      const last = out[out.length - 1]!;
      if (Math.hypot(first.position[0] - last.position[0], first.position[1] - last.position[1]) < 1e-7) {
        out.pop();
      }
    }
    return out;
  }

  function openFinishForm(): void {
    const unique = uniqueDrawingPoints();
    if (unique.length < 2) {
      toast('一条路至少需要 2 个不同的折点，请继续点击加点', 'error');
      return;
    }
    hoverPoint = null;
    finishFormVisible = true;
    renderChrome();
    options.onLayersChange();
  }

  function finishDrawing(): boolean {
    if (!options.isActive() || options.getTool() !== 'draw-way') return false;
    if (finishFormVisible) {
      commitDrawing();
      return true;
    }
    if (drawingPoints.length > 0) {
      openFinishForm();
      return true;
    }
    return false;
  }

  function commitDrawing(): void {
    const unique = uniqueDrawingPoints();
    if (unique.length < 2) {
      toast('一条路至少需要 2 个不同的折点', 'error');
      return;
    }
    const highway = finishHighway.value || 'residential';
    const name = finishName.value.trim();
    session.transact(() => {
      const remap = new Map<number, number>();
      for (const p of unique) {
        if (p.isNew) {
          const realId = session.addDraftNode(p.position);
          remap.set(p.nodeId, realId);
        }
      }
      const nds = unique.map((p) => remap.get(p.nodeId) ?? p.nodeId);
      session.addDraftWay({ highway, ...(name === '' ? {} : { name }), tags: {}, nds });
    });
    finishName.value = '';
    resetDrawing();
    toast('道路已加入草稿，点「应用更改」后生效', 'info');
  }

  async function markDeleteWay(wayId: number): Promise<void> {
    const draft = session.getState();
    if (draft.deletedWays.has(wayId)) return;
    let serverVal: WayDraftValue | undefined =
      draft.addedWays.get(wayId) ??
      draft.modifiedWays.get(wayId)?.before ??
      wayDetailCache.get(wayId);
    if (serverVal === undefined) {
      try {
        serverVal = wayValueFromDetail(await fetchWayDetail(wayId));
      } catch {
        toast(`读取道路信息失败，无法删除`, 'error');
        return;
      }
    }
    session.deleteWay(wayId, serverVal);
    if (selectedWayId === wayId) clearSelection();
    renderChrome();
    options.onLayersChange();
  }

  async function markDeleteNode(nodeId: number): Promise<void> {
    const draft = session.getState();
    if (draft.deletedNodes.has(nodeId)) return;
    if (draft.addedNodes.has(nodeId)) {
      session.deleteNode(nodeId);
      if (selectedNodeId === nodeId) clearSelection();
      renderChrome();
      options.onLayersChange();
      return;
    }
    let referencing: { wayId: number; name?: string; highway: string }[] = [];
    try {
      const detail = await fetchNodeDetail(nodeId);
      referencing = detail.referencingWays;
    } catch (error) {
      toast(error instanceof Error ? error.message : '读取节点信息失败', 'error');
      return;
    }
    if (referencing.length === 0) {
      session.deleteNode(nodeId);
      if (selectedNodeId === nodeId) clearSelection();
      renderChrome();
      options.onLayersChange();
      return;
    }
    const names = referencing
      .slice(0, 5)
      .map((w) => w.name ?? `道路 ${w.wayId}`)
      .join('、');
    const choice = await choiceDialog({
      title: '节点仍被道路引用',
      body: `该节点被 ${referencing.length} 条道路引用（${names}${referencing.length > 5 ? ' 等' : ''}）。系统不会留下悬空路段。`,
      choices: [
        {
          label: `连同这 ${referencing.length} 条道路一起删除`,
          value: 'with-ways',
          style: 'danger',
        },
      ],
      cancelText: '保留节点（取消）',
    });
    if (choice !== 'with-ways') return;
    const details = await Promise.all(
      referencing.map(async (w) => {
        try {
          return { wayId: w.wayId, value: wayValueFromDetail(await fetchWayDetail(w.wayId)) };
        } catch {
          return { wayId: w.wayId, value: { highway: w.highway, tags: {}, nds: [nodeId] } };
        }
      }),
    );
    session.transact(() => {
      for (const d of details) session.deleteWay(d.wayId, d.value);
      session.deleteNode(nodeId);
    });
    clearSelection();
    renderChrome();
    options.onLayersChange();
  }

  function handleMapClick(lon: number, lat: number, road: RoadFeature | null): void {
    if (!options.isActive() || busy) return;
    if (suppressClick) {
      suppressClick = false;
      return;
    }
    const tool = options.getTool();
    if (tool === 'turn') return;

    if (tool === 'add-node') {
      const id = session.addDraftNode([lon, lat]);
      knownPositions.set(id, [lon, lat]);
      selectedNodeId = id;
      selectedWayId = null;
      renderChrome();
      options.onLayersChange();
      return;
    }

    if (tool === 'draw-way') {
      if (finishFormVisible) return;
      const last = drawingPoints[drawingPoints.length - 1];
      if (last !== undefined && Math.hypot(last.position[0] - lon, last.position[1] - lat) < 1e-7) return;
      // 串行处理连点，保证快速点击的顺序与结果一致。
      pickChain = pickChain.then(async () => {
        if (!options.isActive() || options.getTool() !== 'draw-way' || finishFormVisible) return;
        const near = await fetchNearestNode(lon, lat, snapRadiusMeters(11)).catch(() => null);
        if (near !== null) {
          const pos: Position = [near.position[0], near.position[1]];
          knownPositions.set(near.nodeId, pos);
          drawingPoints.push({ nodeId: near.nodeId, position: pos, isNew: false });
        } else {
          const id = -(500000 + provisionalSeq++);
          knownPositions.set(id, [lon, lat]);
          drawingPoints.push({ nodeId: id, position: [lon, lat], isNew: true });
        }
        renderChrome();
        options.onLayersChange();
      });
      return;
    }

    if (tool === 'delete') {
      pickChain = pickChain.then(async () => {
        if (!options.isActive() || options.getTool() !== 'delete') return;
        const near = await fetchNearestNode(lon, lat, snapRadiusMeters(9)).catch(() => null);
        if (near !== null) await markDeleteNode(near.nodeId);
        else if (road !== null) await markDeleteWay(road.properties.id);
      });
      return;
    }

    // select 工具：优先点附近节点手柄，其次点道路
    pickChain = pickChain.then(async () => {
      if (!options.isActive() || options.getTool() !== 'select') return;
      const near = await fetchNearestNode(lon, lat, snapRadiusMeters(10)).catch(() => null);
      if (near !== null) {
        const pos: Position = [near.position[0], near.position[1]];
        knownPositions.set(near.nodeId, pos);
        selectedNodeId = near.nodeId;
        selectedWayId = null;
        selectedWayBaseNds = [];
        renderChrome();
        options.onLayersChange();
        return;
      }
      if (road === null) {
        clearSelection();
        return;
      }
      const wayId = road.properties.id;
      selectedNodeId = null;
      selectedWayId = wayId;
      try {
        const detail = await fetchWayDetail(wayId);
        wayDetailCache.set(wayId, wayValueFromDetail(detail));
        selectedWayBaseNds = [...detail.nds];
        detail.nds.forEach((id, i) => {
          const p = detail.positions[i];
          if (p != null) knownPositions.set(id, [p[0], p[1]]);
        });
      } catch {
        selectedWayBaseNds = [];
      }
      renderChrome();
      options.onLayersChange();
    });
  }

  // ---- 拖拽移动手柄 ----
  function handleMouseDown(event: MapMouseEvent): void {
    if (!options.isActive() || busy || options.getTool() !== 'select' || dragging !== null) return;
    const point = event.point;
    const handle = handlePoints().find((h) => {
      const projected = options.map.project([h.position[0], h.position[1]]);
      return Math.hypot(projected.x - point.x, projected.y - point.y) <= 14;
    });
    if (handle === undefined) return;
    event.preventDefault();
    dragging = {
      nodeId: handle.nodeId,
      from: [...handle.position],
      current: [...handle.position],
      moved: false,
    };
    options.map.dragPan.disable();
    options.map.getCanvas().style.cursor = 'grabbing';
    window.addEventListener('mouseup', handleWindowMouseUp);
  }

  function handleWindowMouseUp(): void {
    if (dragging === null) return;
    const currentDrag = dragging;
    dragging = null;
    options.map.dragPan.enable();
    options.map.getCanvas().style.cursor = '';
    window.removeEventListener('mouseup', handleWindowMouseUp);
    if (currentDrag.moved) {
      suppressClick = true;
      window.setTimeout(() => {
        suppressClick = false;
      }, 120);
      session.moveNode(currentDrag.nodeId, currentDrag.current, currentDrag.from);
      if (selectedNodeId === currentDrag.nodeId) selectedNodeId = currentDrag.nodeId;
      renderChrome();
    }
    options.onLayersChange();
  }

  function handleMouseMove(event: MapMouseEvent): void {
    if (dragging !== null) {
      dragging.current = [event.lngLat.lng, event.lngLat.lat];
      if (Math.hypot(dragging.current[0] - dragging.from[0], dragging.current[1] - dragging.from[1]) > 1e-6) {
        dragging.moved = true;
      }
      options.onLayersChange();
      return;
    }
    if (
      options.isActive() &&
      options.getTool() === 'draw-way' &&
      !finishFormVisible &&
      drawingPoints.length > 0
    ) {
      hoverPoint = [event.lngLat.lng, event.lngLat.lat];
      options.onLayersChange();
    }
  }

  function handleDoubleClick(event: MapMouseEvent): void {
    if (!options.isActive() || options.getTool() !== 'draw-way' || finishFormVisible) return;
    event.preventDefault();
    openFinishForm();
  }

  /** 右键结束画路：保留折点并打开完成表单，同时断开鼠标跟随预览。 */
  function handleContextMenu(event: MapMouseEvent): void {
    if (!options.isActive() || options.getTool() !== 'draw-way') return;
    if (drawingPoints.length === 0 && !finishFormVisible) return;
    event.preventDefault();
    hoverPoint = null;
    if (drawingPoints.length >= 2) {
      openFinishForm();
      return;
    }
    resetDrawing();
    options.onToolChange('select');
    toast('已退出画路：不足 2 个不同折点，未生成道路', 'info');
  }

  options.map.on('mousedown', handleMouseDown);
  options.map.on('mousemove', handleMouseMove);
  options.map.on('dblclick', handleDoubleClick);
  options.map.on('contextmenu', handleContextMenu);

  async function captureInverse(ops: NetworkBatchOperation[]): Promise<NetworkBatchOperation[]> {
    const draft = session.getState();
    const nodeIds = new Set<number>();
    const wayIds = new Set<number>();
    for (const op of ops) {
      if ('nodeId' in op) nodeIds.add(op.nodeId);
      if ('wayId' in op) wayIds.add(op.wayId);
    }
    const beforeNodes = new Map<number, { lon: number; lat: number; tags?: { k: string; v: string }[] } | undefined>();
    const beforeWays = new Map<number, WayDraftValue | undefined>();

    await Promise.all(
      [...nodeIds].map(async (id) => {
        if (draft.addedNodes.has(id)) {
          beforeNodes.set(id, undefined);
          return;
        }
        const moved = draft.movedNodes.get(id);
        if (moved !== undefined) {
          beforeNodes.set(id, { lon: moved.from[0], lat: moved.from[1] });
          return;
        }
        try {
          const d = await fetchNodeDetail(id);
          beforeNodes.set(id, { lon: d.lon, lat: d.lat, ...(d.tags.length > 0 ? { tags: d.tags } : {}) });
        } catch {
          beforeNodes.set(id, undefined);
        }
      }),
    );
    await Promise.all(
      [...wayIds].map(async (id) => {
        if (draft.addedWays.has(id)) {
          beforeWays.set(id, undefined);
          return;
        }
        const mod = draft.modifiedWays.get(id);
        if (mod !== undefined) {
          beforeWays.set(id, mod.before);
          return;
        }
        const del = draft.deletedWays.get(id);
        if (del !== undefined) {
          beforeWays.set(id, del);
          return;
        }
        try {
          beforeWays.set(id, wayValueFromDetail(await fetchWayDetail(id)));
        } catch {
          beforeWays.set(id, undefined);
        }
      }),
    );
    return invertBatchOperations(ops, beforeNodes, beforeWays);
  }

  async function postBatchWithGuard(ops: NetworkBatchOperation[]): Promise<boolean> {
    if (ops.length === 0) {
      toast('没有可应用的更改', 'info');
      return false;
    }
    busy = true;
    renderChrome();
    try {
      const info = await postNetworkBatch(ops);
      toast(`已提交到内存路网（当前规模 ${info.nodeCount.toLocaleString()} 节点）`, 'ok');
      options.onApplied(info);
      return true;
    } catch (error) {
      const message = error instanceof ApiHttpError || error instanceof Error ? error.message : '提交失败';
      toast(message, 'error', 8000);
      return false;
    } finally {
      busy = false;
      renderChrome();
    }
  }

  async function applyDraft(): Promise<void> {
    if (busy) return;
    if (drawingPoints.length > 0) commitDrawing();
    const ops = session.toBatchOperations();
    if (ops.length === 0) {
      toast('没有待应用的更改', 'info');
      return;
    }
    const inverse = await captureInverse(ops);
    const ok = await postBatchWithGuard(ops);
    if (ok) {
      session.clear();
      historyStack.push({ forward: ops, inverse });
      if (historyStack.length > 20) historyStack.shift();
      committedRedoStack.length = 0;
      clearSelection();
    }
    busy = false;
    renderChrome();
  }

  async function undoCommittedBatch(): Promise<void> {
    if (busy || historyStack.length === 0) return;
    const entry = historyStack.pop()!;
    const ok = await postBatchWithGuard(entry.inverse);
    if (ok) {
      committedRedoStack.push(entry);
      clearSelection();
    } else {
      historyStack.push(entry);
    }
  }

  async function redoCommittedBatch(): Promise<void> {
    if (busy || committedRedoStack.length === 0) return;
    const entry = committedRedoStack.pop()!;
    const ok = await postBatchWithGuard(entry.forward);
    if (ok) {
      historyStack.push(entry);
      clearSelection();
    } else {
      committedRedoStack.push(entry);
    }
  }

  async function undo(): Promise<void> {
    if (busy) return;
    if (drawingPoints.length > 0 && !finishFormVisible) {
      const removed = drawingPoints.pop()!;
      if (removed.isNew) knownPositions.delete(removed.nodeId);
      renderChrome();
      options.onLayersChange();
      return;
    }
    if (session.canUndo()) {
      session.undo();
      renderChrome();
      options.onLayersChange();
      return;
    }
    await undoCommittedBatch();
  }

  async function redo(): Promise<void> {
    if (busy) return;
    if (session.canRedo()) {
      session.redo();
      renderChrome();
      options.onLayersChange();
      return;
    }
    await redoCommittedBatch();
  }

  function discardDraft(): void {
    session.clear();
    resetDrawing();
    clearSelection();
    renderChrome();
    options.onLayersChange();
  }

  function cancelInProgress(): boolean {
    if (finishFormVisible || drawingPoints.length > 0) {
      resetDrawing();
      return true;
    }
    if (dragging !== null) {
      handleWindowMouseUp();
      return true;
    }
    if (selectedNodeId !== null || selectedWayId !== null) {
      clearSelection();
      return true;
    }
    return false;
  }

  function deleteSelected(): void {
    if (!options.isActive()) return;
    if (selectedWayId !== null) void markDeleteWay(selectedWayId);
    else if (selectedNodeId !== null) void markDeleteNode(selectedNodeId);
  }

  function getLayers(): Layer[] {
    const layers: Layer[] = [];
    const draft = session.getState();

    // 已删除道路的红色预览线
    const deletedPaths: [number, number][][] = [];
    for (const wayId of draft.deletedWays.keys()) {
      const f = getFeatureById(wayId);
      if (f !== undefined) deletedPaths.push(f.geometry.coordinates);
      else {
        const val = wayDetailCache.get(wayId);
        const coords = (val?.nds ?? [])
          .map((id) => positionOf(id))
          .filter((p): p is Position => p !== null);
        if (coords.length >= 2) deletedPaths.push(coords);
      }
    }
    if (deletedPaths.length > 0) {
      layers.push(
        new PathLayer<[number, number][]>({
          id: 'canvas-draft-deleted-ways',
          data: deletedPaths,
          getPath: (p) => p,
          getColor: RED,
          getWidth: 6,
          widthUnits: 'pixels',
          capRounded: true,
          jointRounded: true,
          pickable: false,
        }),
      );
    }

    // 选中道路的整条高亮（未修改的原道路也可见；拖拽折点或改草稿时随 positionOf 实时弯曲）
    if (selectedWayId !== null && !draft.deletedWays.has(selectedWayId)) {
      const wayVal = draft.addedWays.get(selectedWayId) ?? draft.modifiedWays.get(selectedWayId)?.after;
      const nds = wayVal?.nds ?? selectedWayBaseNds;
      const coords = nds.map((id) => positionOf(id)).filter((p): p is Position => p !== null);
      if (coords.length >= 2) {
        layers.push(
          new PathLayer<[number, number][]>({
            id: 'canvas-selected-way',
            data: [coords],
            getPath: (p) => p,
            getColor: [242, 198, 109, 210],
            getWidth: 7,
            widthUnits: 'pixels',
            capRounded: true,
            jointRounded: true,
            pickable: false,
          }),
        );
      }
    }

    // 新建/修改道路的预览线
    const draftPaths: [number, number][][] = [];
    const allDraftWays: WayDraftValue[] = [
      ...draft.addedWays.values(),
      ...[...draft.modifiedWays.values()].map((m) => m.after),
    ];
    for (const way of allDraftWays) {
      const coords = way.nds.map((id) => positionOf(id)).filter((p): p is Position => p !== null);
      if (coords.length >= 2) draftPaths.push(coords);
    }
    if (draftPaths.length > 0) {
      layers.push(
        new PathLayer<[number, number][]>({
          id: 'canvas-draft-ways',
          data: draftPaths,
          getPath: (p) => p,
          getColor: GOLD,
          getWidth: 5,
          widthUnits: 'pixels',
          capRounded: true,
          jointRounded: true,
          pickable: false,
        }),
      );
    }

    // 正在画的道路橡皮筋折线
    const drawingPath = drawingPoints.map((p) => positionOf(p.nodeId) ?? p.position);
    if (
      hoverPoint !== null &&
      drawingPath.length > 0 &&
      options.getTool() === 'draw-way' &&
      !finishFormVisible
    ) {
      drawingPath.push(hoverPoint);
    }
    if (drawingPath.length >= 2) {
      layers.push(
        new PathLayer<[number, number][]>({
          id: 'canvas-drawing-line',
          data: [drawingPath],
          getPath: (p) => p,
          getColor: drawingPath.length > drawingPoints.length ? GOLD_SOFT : GOLD,
          getWidth: 4,
          widthUnits: 'pixels',
          capRounded: true,
          jointRounded: true,
          pickable: false,
        }),
      );
    }

    // 被删节点标记
    const deletedNodePoints: Position[] = [];
    for (const id of draft.deletedNodes) {
      const pos = positionOf(id);
      if (pos !== null) deletedNodePoints.push(pos);
    }
    if (deletedNodePoints.length > 0) {
      layers.push(
        new ScatterplotLayer<Position>({
          id: 'canvas-draft-deleted-nodes',
          data: deletedNodePoints,
          getPosition: (p) => p,
          getFillColor: RED,
          getLineColor: DARK,
          getRadius: 6,
          radiusUnits: 'pixels',
          lineWidthMinPixels: 2,
          stroked: true,
          pickable: false,
        }),
      );
    }

    // 手柄（可拖拽点）
    const handles = handlePoints();
    if (handles.length > 0 && options.getTool() !== 'turn') {
      layers.push(
        new ScatterplotLayer<HandlePoint>({
          id: 'canvas-node-handles-halo',
          data: handles,
          getPosition: (h) => h.position,
          getFillColor: HALO,
          getRadius: 9,
          radiusUnits: 'pixels',
          pickable: false,
        }),
        new ScatterplotLayer<HandlePoint>({
          id: 'canvas-node-handles',
          data: handles,
          getPosition: (h) => h.position,
          getFillColor: GOLD,
          getLineColor: DARK,
          getRadius: 6,
          radiusUnits: 'pixels',
          lineWidthMinPixels: 2,
          stroked: true,
          pickable: false,
        }),
      );
    }

    // 新建节点
    const addedPoints: Position[] = [...draft.addedNodes.values()].map((r) => [r.lon, r.lat]);
    if (addedPoints.length > 0) {
      layers.push(
        new ScatterplotLayer<Position>({
          id: 'canvas-added-nodes',
          data: addedPoints,
          getPosition: (p) => p,
          getFillColor: GREEN,
          getLineColor: DARK,
          getRadius: 5.5,
          radiusUnits: 'pixels',
          lineWidthMinPixels: 2,
          stroked: true,
          pickable: false,
        }),
      );
    }

    // 拖拽中的实时预览点
    if (dragging !== null) {
      layers.push(
        new ScatterplotLayer<Position>({
          id: 'canvas-dragging-node',
          data: [dragging.current],
          getPosition: (p) => p,
          getFillColor: GOLD,
          getLineColor: HALO,
          getRadius: 8,
          radiusUnits: 'pixels',
          lineWidthMinPixels: 2,
          stroked: true,
          pickable: false,
        }),
      );
    }

    return layers;
  }

  renderChrome();

  return {
    element: root,
    setTool: (tool) => {
      if (tool !== lastTool) {
        lastTool = tool;
        selectedNodeId = null;
        selectedWayId = null;
        selectedWayBaseNds = [];
      }
      if (tool !== 'draw-way' && drawingPoints.length > 0) resetDrawing();
      if (options.map.doubleClickZoom) {
        if (tool === 'draw-way' && options.isActive()) options.map.doubleClickZoom.disable();
        else options.map.doubleClickZoom.enable();
      }
      renderChrome();
      options.onLayersChange();
    },
    getLayers,
    handleMapClick,
    undo,
    redo,
    applyDraft,
    discardDraft,
    finishDrawing,
    cancelInProgress,
    deleteSelected,
    hasDraft: () => !session.isEmpty() || drawingPoints.length > 0,
    dispose: () => {
      options.map.off('mousedown', handleMouseDown);
      options.map.off('mousemove', handleMouseMove);
      options.map.off('dblclick', handleDoubleClick);
      options.map.off('contextmenu', handleContextMenu);
      window.removeEventListener('mouseup', handleWindowMouseUp);
      options.map.dragPan.enable();
      if (options.map.doubleClickZoom) options.map.doubleClickZoom.enable();
      root.remove();
    },
  };
}
