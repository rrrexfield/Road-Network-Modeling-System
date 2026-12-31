import {
  HIGHWAY_COLORS,
  type NetworkExportFormat,
  type NetworkGenerationInfo,
  type NetworkImportDiagnostic,
  type NetworkImportFormat,
  type RoadFeature,
} from '@gisalgo/shared';
import {
  deleteNode,
  deleteWay,
  exportNetwork,
  importNetwork,
  triggerDownload,
  upsertNode,
  upsertWay,
} from './network-edit-api.js';
import {
  formatImportDiagnostic,
  parseNodeForm,
  parseSafeInteger,
  parseWayForm,
} from './network-edit-model.js';
import { confirmDialog, isDialogOpen, toast } from '../../ui-feedback.js';
import './network-editor.css';

export type NetworkPickMode = 'node' | 'way';

export interface NodePickResult {
  nodeId: number;
  position: [number, number];
}

export type NetworkSelection =
  | { kind: 'node'; nodeId: number | null; position: [number, number] }
  | { kind: 'way'; wayId: number; coordinates: [number, number][] };

export interface NetworkEditorHandle {
  element: HTMLElement;
  setNetworkInfo(info: NetworkGenerationInfo): void;
  setExpanded(expanded: boolean): void;
  openImport(): void;
  openExport(): void;
  isModalOpen(): boolean;
  getPickMode(): NetworkPickMode | null;
  captureMapCoordinate(lon: number, lat: number): Promise<void>;
  captureRoad(feature: RoadFeature): Promise<void>;
  dispose(): void;
}

export interface NetworkEditorOptions {
  onNetworkChanged?: (info: NetworkGenerationInfo) => void;
  onPickModeChange?: (mode: NetworkPickMode | null) => void;
  onSelectionChange?: (selection: NetworkSelection | null) => void;
  /** 导入/导出按钮的宿主容器；缺省放在编辑面板内部。 */
  actionsContainer?: HTMLElement;
  /** 地图取点时尝试吸附当前模态的最近路口；返回 null 表示只保留坐标。 */
  resolveNodeAt?: (lon: number, lat: number) => Promise<NodePickResult | null>;
  /** 从当前内存路网读取道路节点序列，供地图点选道路时填充表单。 */
  resolveWayNodes?: (wayId: number) => Promise<number[] | null>;
}

type EditorTab = 'node' | 'way';
type ModalMode = 'import' | 'export';

const IMPORT_LABELS: Readonly<Record<NetworkImportFormat, string>> = {
  osm: 'OSM XML',
  geojson: 'GeoJSON',
  'gisalgo-custom': '自定义 JSON',
};

const EXPORT_LABELS: Readonly<Record<NetworkExportFormat, string>> = {
  geojson: 'GeoJSON',
  'gisalgo-custom': '自定义 JSON',
};

const FILE_ACCEPT: Readonly<Record<NetworkImportFormat, string>> = {
  osm: '.osm,.xml,application/xml,text/xml',
  geojson: '.geojson,.json,application/geo+json,application/json',
  'gisalgo-custom': '.json,application/json',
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

function field(labelText: string, control: HTMLElement): HTMLLabelElement {
  const label = element('label', 'network-editor__field');
  label.append(element('span', 'network-editor__label', labelText), control);
  return label;
}

function input(className: string, placeholder = ''): HTMLInputElement {
  const node = element('input', `network-editor__input ${className}`);
  node.placeholder = placeholder;
  return node;
}

function button(className: string, text: string): HTMLButtonElement {
  const node = element('button', `network-editor__button ${className}`, text);
  node.type = 'button';
  return node;
}

/** 路网编辑与数据面板：浏览态收起，展开即进入编辑态；导入导出使用弹窗。 */
export function createNetworkEditor(options: NetworkEditorOptions = {}): NetworkEditorHandle {
  const root = element('section', 'network-editor is-collapsed');
  const head = element('button', 'network-editor__head');
  head.type = 'button';
  head.setAttribute('aria-expanded', 'false');
  const title = element('span', 'network-editor__title', '按 ID 精确编辑表单');
  const modeBadge = element('span', 'network-editor__mode', '表单收起');
  const chevron = element('span', 'network-editor__chevron', '▸');
  head.append(title, modeBadge, chevron);

  const body = element('div', 'network-editor__body');
  const quickActions = element('div', 'network-editor__quick-actions');
  const openImport = button('is-primary', '导入');
  const openExport = button('', '导出');
  quickActions.append(openImport, openExport);

  const tabs = element('div', 'network-editor__tabs');
  tabs.setAttribute('role', 'tablist');
  const tabButtons = new Map<EditorTab, HTMLButtonElement>();
  for (const [tab, label] of [
    ['node', '节点'],
    ['way', '道路'],
  ] as [EditorTab, string][]) {
    const tabButton = element('button', 'network-editor__tab', label);
    tabButton.type = 'button';
    tabButton.setAttribute('role', 'tab');
    tabButton.addEventListener('click', () => selectTab(tab));
    tabButtons.set(tab, tabButton);
    tabs.append(tabButton);
  }

  // ---------------- 节点 ----------------
  const nodePane = element('div', 'network-editor__pane');
  nodePane.setAttribute('role', 'tabpanel');
  const nodeIdInput = input('network-editor__id', '如 900001');
  const nodeLonInput = input('network-editor__coord', '114.305');
  const nodeLatInput = input('network-editor__coord', '30.593');
  const nodeGrid = element('div', 'network-editor__grid network-editor__grid--node');
  nodeGrid.append(
    field('节点 ID', nodeIdInput),
    field('经度 lon', nodeLonInput),
    field('纬度 lat', nodeLatInput),
  );
  const nodeActions = element('div', 'network-editor__actions');
  const nodePick = button('network-editor__pick', '地图取点');
  const nodeSave = button('is-primary', '保存节点');
  const nodeDelete = button('is-danger', '删除节点');
  nodeActions.append(nodePick, nodeSave, nodeDelete);
  nodePane.append(nodeActions, nodeGrid);

  // ---------------- 道路 ----------------
  const wayPane = element('div', 'network-editor__pane');
  wayPane.hidden = true;
  wayPane.setAttribute('role', 'tabpanel');
  const wayIdInput = input('network-editor__id', '如 900001');
  const wayHighway = element('select', 'network-editor__input network-editor__select');
  for (const highway of Object.keys(HIGHWAY_COLORS)) {
    const option = document.createElement('option');
    option.value = highway;
    option.textContent = highway;
    wayHighway.append(option);
  }
  const wayNameInput = input('network-editor__name', '道路名称（可选）');
  const wayNdsInput = element('textarea', 'network-editor__input network-editor__textarea');
  wayNdsInput.rows = 2;
  wayNdsInput.placeholder = '节点 ID 序列，如 900001, 900002';
  const wayGrid = element('div', 'network-editor__grid network-editor__grid--way');
  wayGrid.append(
    field('道路 ID', wayIdInput),
    field('道路等级', wayHighway),
    field('道路名称', wayNameInput),
    field('途经节点 ID 列表（逗号或空格分隔；也可直接用上方画布画路）', wayNdsInput),
  );
  const wayActions = element('div', 'network-editor__actions');
  const wayPick = button('network-editor__pick', '地图选路');
  const waySave = button('is-primary', '保存道路');
  const wayDelete = button('is-danger', '删除道路');
  wayActions.append(wayPick, waySave, wayDelete);
  wayPane.append(wayActions, wayGrid);

  const status = element('p', 'network-editor__status', '展开后可填写表单保存，或直接使用上方画布工具');
  status.setAttribute('role', 'status');
  body.append(tabs, nodePane, wayPane, status);
  if (options.actionsContainer !== undefined) options.actionsContainer.append(quickActions);
  else body.prepend(quickActions);
  root.append(head, body);

  // ---------------- 导入/导出弹窗 ----------------
  const modal = element('div', 'network-editor-modal');
  modal.hidden = true;
  const backdrop = element('div', 'network-editor-modal__backdrop');
  const dialog = element('div', 'network-editor-modal__dialog');
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  const modalHead = element('div', 'network-editor-modal__head');
  const modalTitle = element('h2', 'network-editor-modal__title', '导入路网');
  const modalClose = element('button', 'network-editor-modal__close', '×');
  modalClose.type = 'button';
  modalClose.title = '关闭';
  modalHead.append(modalTitle, modalClose);
  const modalBody = element('div', 'network-editor-modal__body');
  const modalStatus = element('p', 'network-editor__status network-editor-modal__status');
  modalStatus.setAttribute('role', 'status');
  dialog.append(modalHead, modalBody, modalStatus);
  modal.append(backdrop, dialog);
  document.body.append(modal);

  const importSection = element('div', 'network-editor__io-section');
  importSection.append(element('h3', 'network-editor__section-title', '导入并替换内存路网'));
  const importFormat = element('select', 'network-editor__input network-editor__select');
  for (const [format, label] of Object.entries(IMPORT_LABELS) as [NetworkImportFormat, string][]) {
    const option = document.createElement('option');
    option.value = format;
    option.textContent = label;
    importFormat.append(option);
  }
  const importFile = element('input', 'network-editor__input network-editor__file');
  importFile.type = 'file';
  importFile.accept = FILE_ACCEPT.osm;
  const importButton = button('is-primary', '导入并替换');
  const importGrid = element('div', 'network-editor__grid network-editor__grid--io');
  importGrid.append(field('格式', importFormat), field('文件', importFile));
  const diagnostics = element('div', 'network-editor__diagnostics');
  diagnostics.hidden = true;
  importSection.append(
    element(
      'p',
      'network-editor__modal-note',
      '导入只替换服务端内存并重建拓扑，不会改写 data/derived；原路网建议先导出备份。',
    ),
    importGrid,
    importButton,
    diagnostics,
  );

  const exportSection = element('div', 'network-editor__io-section');
  exportSection.hidden = true;
  exportSection.append(element('h3', 'network-editor__section-title', '导出当前内存路网'));
  const exportFormat = element('select', 'network-editor__input network-editor__select');
  for (const [format, label] of Object.entries(EXPORT_LABELS) as [NetworkExportFormat, string][]) {
    const option = document.createElement('option');
    option.value = format;
    option.textContent = label;
    exportFormat.append(option);
  }
  const includeTopology = document.createElement('input');
  includeTopology.type = 'checkbox';
  includeTopology.checked = true;
  const topologyLabel = element('label', 'network-editor__check-label');
  topologyLabel.append(includeTopology, document.createTextNode(' GeoJSON 携带拓扑扩展'));
  const exportButton = button('is-primary', '导出并下载');
  const exportGrid = element('div', 'network-editor__grid network-editor__grid--io');
  exportGrid.append(field('格式', exportFormat), topologyLabel);
  exportSection.append(
    element(
      'p',
      'network-editor__modal-note',
      '运行期编辑仅写入服务端内存；下载的导出文件才可用于留存或重新导入。',
    ),
    exportGrid,
    exportButton,
  );
  modalBody.append(importSection, exportSection);

  let collapsed = true;
  let activeTab: EditorTab = 'node';
  let pickMode: NetworkPickMode | null = null;
  let selection: NetworkSelection | null = null;
  let pickToken = 0;
  let busy = false;
  let latestInfo: NetworkGenerationInfo | null = null;

  function setPanelStatus(text: string, state?: 'ok' | 'error' | 'pending'): void {
    status.textContent = text;
    if (state === undefined) delete status.dataset.state;
    else status.dataset.state = state;
  }

  function setModalStatus(text: string, state?: 'ok' | 'error' | 'pending'): void {
    modalStatus.textContent = text;
    if (state === undefined) delete modalStatus.dataset.state;
    else modalStatus.dataset.state = state;
  }

  function setBusy(next: boolean): void {
    busy = next;
    root.classList.toggle('is-busy', next);
    for (const control of [
      nodePick,
      nodeSave,
      nodeDelete,
      wayPick,
      waySave,
      wayDelete,
      importButton,
      exportButton,
    ]) {
      control.disabled = next;
    }
  }

  function setPickMode(next: NetworkPickMode | null): void {
    if (pickMode === next) return;
    if (next !== null && selection !== null) setSelection(null);
    pickMode = next;
    nodePick.classList.toggle('is-active', pickMode === 'node');
    nodePick.setAttribute('aria-pressed', String(pickMode === 'node'));
    wayPick.classList.toggle('is-active', pickMode === 'way');
    wayPick.setAttribute('aria-pressed', String(pickMode === 'way'));
    options.onPickModeChange?.(pickMode);
    if (pickMode === 'node') setPanelStatus('请在地图上点击节点位置', 'pending');
    else if (pickMode === 'way') setPanelStatus('请在地图上点击要编辑的道路', 'pending');
  }

  function setSelection(next: NetworkSelection | null): void {
    selection = next;
    options.onSelectionChange?.(next);
  }

  function selectTab(tab: EditorTab): void {
    if (activeTab !== tab) setPickMode(null);
    activeTab = tab;
    for (const [value, tabButton] of tabButtons) {
      const active = value === tab;
      tabButton.classList.toggle('is-active', active);
      tabButton.setAttribute('aria-selected', String(active));
    }
    nodePane.hidden = tab !== 'node';
    wayPane.hidden = tab !== 'way';
  }

  function closeModal(): void {
    modal.hidden = true;
  }

  function openModal(next: ModalMode): void {
    modal.hidden = false;
    modalTitle.textContent = next === 'import' ? '导入路网' : '导出路网';
    importSection.hidden = next !== 'import';
    exportSection.hidden = next !== 'export';
    setModalStatus(next === 'import' ? '选择文件后将替换当前内存路网' : '导出当前内存路网快照');
  }

  function setExpanded(expanded: boolean): void {
    collapsed = !expanded;
    root.classList.toggle('is-collapsed', collapsed);
    root.classList.toggle('is-editing', expanded);
    head.setAttribute('aria-expanded', String(expanded));
    modeBadge.textContent = expanded ? '表单编辑中' : '表单收起';
    chevron.textContent = expanded ? '▾' : '▸';
    if (!expanded) {
      setPickMode(null);
      if (selection !== null) setSelection(null);
      closeModal();
      pickToken += 1;
    }
    if (!busy) {
      setPanelStatus(expanded ? '表单已展开：保存后立即重建并生效' : '表单已收起，可直接使用上方画布工具编辑');
    }
  }

  function applyInfo(info: NetworkGenerationInfo): void {
    if (latestInfo !== null && info.generation < latestInfo.generation) return;
    latestInfo = info;
  }

  function mutationDone(prefix: string, info: NetworkGenerationInfo): void {
    applyInfo(info);
    if (selection !== null) setSelection(null);
    setPanelStatus(`${prefix} · 第 ${info.generation.toLocaleString('zh-CN')} 版`, 'ok');
    options.onNetworkChanged?.(info);
  }

  nodePick.addEventListener('click', () => {
    setPickMode(pickMode === 'node' ? null : 'node');
  });
  wayPick.addEventListener('click', () => {
    setPickMode(pickMode === 'way' ? null : 'way');
  });

  nodeSave.addEventListener('click', async () => {
    const parsed = parseNodeForm({
      id: nodeIdInput.value,
      lon: nodeLonInput.value,
      lat: nodeLatInput.value,
    });
    if (!parsed.ok) {
      setPanelStatus(parsed.message, 'error');
      return;
    }
    const ok = await confirmDialog({
      title: '保存节点',
      body: `确认保存节点 ${parsed.value.nodeId}？已存在的节点会被移动或更新（仅写入内存）。`,
      confirmText: '保存节点',
    });
    if (!ok) return;
    setBusy(true);
    setPanelStatus(`正在保存节点 ${parsed.value.nodeId}…`, 'pending');
    void upsertNode(parsed.value.nodeId, parsed.value.payload).then((result) => {
      setBusy(false);
      if (!result.ok) {
        setPanelStatus(`保存失败：${result.message}`, 'error');
        toast(`保存失败：${result.message}`, 'error');
        return;
      }
      mutationDone(`已保存节点 ${parsed.value.nodeId}`, result.data);
    });
  });

  nodeDelete.addEventListener('click', async () => {
    const nodeId = parseSafeInteger(nodeIdInput.value);
    if (nodeId === null) {
      setPanelStatus('节点 ID 必须是安全整数', 'error');
      return;
    }
    const ok = await confirmDialog({
      title: '删除节点',
      body: `确认删除节点 ${nodeId}？仍被道路引用的节点会被服务端拒绝（409）。`,
      confirmText: '删除节点',
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    setPanelStatus(`正在删除节点 ${nodeId}…`, 'pending');
    void deleteNode(nodeId).then((result) => {
      setBusy(false);
      if (!result.ok) {
        setPanelStatus(`删除失败：${result.message}`, 'error');
        toast(`删除失败：${result.message}`, 'error');
        return;
      }
      mutationDone(`已删除节点 ${nodeId}`, result.data);
    });
  });

  waySave.addEventListener('click', async () => {
    const parsed = parseWayForm({
      id: wayIdInput.value,
      highway: wayHighway.value,
      name: wayNameInput.value,
      nds: wayNdsInput.value,
    });
    if (!parsed.ok) {
      setPanelStatus(parsed.message, 'error');
      return;
    }
    const ok = await confirmDialog({
      title: '保存道路',
      body: `确认保存道路 ${parsed.value.wayId}？已有道路将被整体覆盖（仅写入内存）。`,
      confirmText: '保存道路',
    });
    if (!ok) return;
    setBusy(true);
    setPanelStatus(`正在保存道路 ${parsed.value.wayId}…`, 'pending');
    void upsertWay(parsed.value.wayId, parsed.value.payload).then((result) => {
      setBusy(false);
      if (!result.ok) {
        setPanelStatus(`保存失败：${result.message}`, 'error');
        toast(`保存失败：${result.message}`, 'error');
        return;
      }
      mutationDone(`已保存道路 ${parsed.value.wayId}`, result.data);
    });
  });

  wayDelete.addEventListener('click', async () => {
    const wayId = parseSafeInteger(wayIdInput.value);
    if (wayId === null) {
      setPanelStatus('道路 ID 必须是安全整数', 'error');
      return;
    }
    const ok = await confirmDialog({
      title: '删除道路',
      body: `确认删除道路 ${wayId}？删除后可通过「撤回上次提交」恢复。`,
      confirmText: '删除道路',
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    setPanelStatus(`正在删除道路 ${wayId}…`, 'pending');
    void deleteWay(wayId).then((result) => {
      setBusy(false);
      if (!result.ok) {
        setPanelStatus(`删除失败：${result.message}`, 'error');
        toast(`删除失败：${result.message}`, 'error');
        return;
      }
      mutationDone(`已删除道路 ${wayId}`, result.data);
    });
  });

  function syncImportAccept(): void {
    importFile.accept = FILE_ACCEPT[importFormat.value as NetworkImportFormat];
  }
  importFormat.addEventListener('change', syncImportAccept);
  syncImportAccept();

  function renderDiagnostics(count: number, items: readonly NetworkImportDiagnostic[]): void {
    diagnostics.replaceChildren();
    diagnostics.hidden = count === 0;
    if (count === 0) return;
    diagnostics.append(
      element('strong', 'network-editor__diagnostics-title', `导入诊断 ${count} 条`),
    );
    for (const item of items.slice(0, 5)) {
      diagnostics.append(
        element('div', 'network-editor__diagnostic', formatImportDiagnostic(item)),
      );
    }
    if (count > Math.min(5, items.length)) {
      diagnostics.append(
        element(
          'div',
          'network-editor__diagnostic network-editor__diagnostic--more',
          `另 ${(count - Math.min(5, items.length)).toLocaleString('zh-CN')} 条未展开`,
        ),
      );
    }
  }

  importButton.addEventListener('click', async () => {
    const format = importFormat.value as NetworkImportFormat;
    const file = importFile.files?.[0];
    if (file === undefined) {
      setModalStatus('请先选择要导入的文件', 'error');
      return;
    }
    const ok = await confirmDialog({
      title: '导入并替换当前路网',
      body: `确认用「${file.name}」替换当前内存路网？会在后台重建拓扑；如需备份建议先导出当前路网。`,
      confirmText: '确认导入',
    });
    if (!ok) {
      return;
    }
    setBusy(true);
    setModalStatus(`正在导入 ${IMPORT_LABELS[format]} 并重建拓扑…`, 'pending');
    void importNetwork(format, file).then((result) => {
      setBusy(false);
      if (!result.ok) {
        setModalStatus(`导入失败：${result.message}`, 'error');
        return;
      }
      const info = result.data;
      applyInfo(info);
      renderDiagnostics(info.diagnosticCount, info.diagnostics);
      importFile.value = '';
      const message = `已导入 ${IMPORT_LABELS[format]} · 第 ${info.generation} 版 · ${info.nodeCount.toLocaleString('zh-CN')} 节点 / ${info.edgeCount.toLocaleString('zh-CN')} 边 / ${info.wayCount.toLocaleString('zh-CN')} 道路`;
      setModalStatus(message, 'ok');
      setPanelStatus(message, 'ok');
      options.onNetworkChanged?.(info);
    });
  });

  exportFormat.addEventListener('change', () => {
    includeTopology.disabled = exportFormat.value !== 'geojson';
  });

  exportButton.addEventListener('click', () => {
    const format = exportFormat.value as NetworkExportFormat;
    setBusy(true);
    setModalStatus(`正在导出 ${EXPORT_LABELS[format]}…`, 'pending');
    void exportNetwork(format, includeTopology.checked).then((result) => {
      setBusy(false);
      if (!result.ok) {
        setModalStatus(`导出失败：${result.message}`, 'error');
        return;
      }
      triggerDownload(result.data.blob, result.data.filename);
      const message = `已导出 ${EXPORT_LABELS[format]}${result.data.generation === null ? '' : ` · 第 ${result.data.generation} 版`} · 已开始下载`;
      setModalStatus(message, 'ok');
      setPanelStatus(message, 'ok');
    });
  });

  openImport.addEventListener('click', () => openModal('import'));
  openExport.addEventListener('click', () => openModal('export'));
  modalClose.addEventListener('click', closeModal);
  backdrop.addEventListener('click', closeModal);
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || isDialogOpen()) return;
    if (!modal.hidden) {
      event.stopPropagation();
      closeModal();
    } else if (pickMode !== null) {
      event.stopPropagation();
      setPickMode(null);
    }
  };
  document.addEventListener('keydown', onKeyDown);

  head.addEventListener('click', () => setExpanded(collapsed));
  selectTab(activeTab);
  setExpanded(false);

  return {
    element: root,
    setNetworkInfo: applyInfo,
    setExpanded: (expanded: boolean) => setExpanded(expanded),
    openImport: () => openModal('import'),
    openExport: () => openModal('export'),
    isModalOpen: () => !modal.hidden,
    getPickMode: () => pickMode,
    async captureMapCoordinate(lon, lat): Promise<void> {
      if (pickMode !== 'node' || !Number.isFinite(lon) || !Number.isFinite(lat)) return;
      const token = ++pickToken;
      nodeLonInput.value = lon.toFixed(6);
      nodeLatInput.value = lat.toFixed(6);
      if (options.resolveNodeAt === undefined) {
        setSelection({ kind: 'node', nodeId: null, position: [lon, lat] });
        setPanelStatus('已填入地图坐标，请补充节点 ID 后保存', 'ok');
        setPickMode(null);
        return;
      }
      setPanelStatus('已填入地图坐标，正在查找附近路口…', 'pending');
      try {
        const found = await options.resolveNodeAt(lon, lat);
        if (token !== pickToken) return;
        if (found !== null) {
          nodeIdInput.value = String(found.nodeId);
          nodeLonInput.value = found.position[0].toFixed(6);
          nodeLatInput.value = found.position[1].toFixed(6);
          setSelection({ kind: 'node', nodeId: found.nodeId, position: found.position });
          setPanelStatus(`已选择路口 ${found.nodeId}，可修改后保存`, 'ok');
        } else {
          setSelection({ kind: 'node', nodeId: null, position: [lon, lat] });
          setPanelStatus('已填入地图坐标，未命中路口；请输入节点 ID 后保存', 'ok');
        }
      } catch {
        if (token === pickToken) {
          setPanelStatus('已填入地图坐标，未命中路口；请输入节点 ID 后保存', 'ok');
        }
      } finally {
        if (token === pickToken) setPickMode(null);
      }
    },
    async captureRoad(feature): Promise<void> {
      if (pickMode !== 'way') return;
      const token = ++pickToken;
      const wayId = feature.properties.id;
      wayIdInput.value = String(wayId);
      wayNameInput.value = feature.properties.name ?? '';
      if ([...wayHighway.options].some((option) => option.value === feature.properties.highway)) {
        wayHighway.value = feature.properties.highway;
      }
      setSelection({
        kind: 'way',
        wayId,
        coordinates: feature.geometry.coordinates.map(([lon, lat]) => [lon, lat]),
      });
      setPickMode(null);
      if (options.resolveWayNodes === undefined) {
        setPanelStatus(`已选中道路 ${wayId}，请手动填写节点序列`, 'ok');
        return;
      }
      setPanelStatus(`已选中道路 ${wayId}，正在读取节点序列…`, 'pending');
      try {
        const nds = await options.resolveWayNodes(wayId);
        if (token !== pickToken) return;
        if (nds === null || nds.length < 2) {
          setPanelStatus(`已选中道路 ${wayId}，未取得节点序列，请手动填写`, 'error');
          return;
        }
        wayNdsInput.value = nds.join(', ');
        setPanelStatus(`已选中道路 ${wayId}，已填入 ${nds.length} 个节点`, 'ok');
      } catch {
        if (token === pickToken) {
          setPanelStatus(`已选中道路 ${wayId}，未取得节点序列，请手动填写`, 'error');
        }
      }
    },
    dispose: () => {
      document.removeEventListener('keydown', onKeyDown);
      setPickMode(null);
      if (selection !== null) setSelection(null);
      quickActions.remove();
      modal.remove();
      root.remove();
    },
  };
}
