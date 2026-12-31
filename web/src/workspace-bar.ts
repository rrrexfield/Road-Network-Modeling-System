import type { WorkspaceMode, WorkspaceStore } from './workspace-state.js';
import './workspace.css';

export interface WorkspaceBarOptions {
  store: WorkspaceStore;
  onModeRequest: (mode: WorkspaceMode) => void;
  onOpenImport: () => void;
  onOpenExport: () => void;
  onOpenHelp: () => void;
}

export interface WorkspaceBarHandle {
  element: HTMLElement;
  dispose: () => void;
}

const MODES: ReadonlyArray<{ mode: WorkspaceMode; label: string; title: string }> = [
  {
    mode: 'browse',
    label: '浏览',
    title: '浏览路网与道路属性（快捷键 1）',
  },
  {
    mode: 'path',
    label: '选路',
    title: '起终点选路与路径规划（快捷键 2）',
  },
  {
    mode: 'edit',
    label: '编辑',
    title: '在地图上直接编辑节点、道路与转向（快捷键 3）',
  },
  {
    mode: 'replay',
    label: '回放',
    title: 'A* 搜索过程回放（快捷键 4）',
  },
];

/** 顶部居中工作台切换栏 + 任务进度横幅。 */
export function createWorkspaceBar(options: WorkspaceBarOptions): WorkspaceBarHandle {
  const wrap = document.createElement('div');
  wrap.className = 'workspace-bar-wrap';

  const bar = document.createElement('div');
  bar.className = 'workspace-bar';

  const tabs = document.createElement('div');
  tabs.className = 'workspace-bar__modes';
  tabs.setAttribute('role', 'tablist');
  tabs.setAttribute('aria-label', '工作模式');

  const modeButtons = new Map<WorkspaceMode, HTMLButtonElement>();
  for (const item of MODES) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'workspace-bar__mode';
    btn.dataset.mode = item.mode;
    btn.setAttribute('role', 'tab');
    btn.title = item.title;
    btn.textContent = item.label;
    btn.addEventListener('click', () => options.onModeRequest(item.mode));
    tabs.appendChild(btn);
    modeButtons.set(item.mode, btn);
  }

  const sep = document.createElement('span');
  sep.className = 'workspace-bar__sep';
  sep.setAttribute('aria-hidden', 'true');

  const actions = document.createElement('div');
  actions.className = 'workspace-bar__actions';

  const makeAction = (
    label: string,
    action: string,
    onClick: () => void,
    ariaLabel?: string,
    title?: string,
  ): HTMLButtonElement => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'workspace-bar__action ui-btn';
    btn.dataset.action = action;
    btn.textContent = label;
    if (ariaLabel) btn.setAttribute('aria-label', ariaLabel);
    if (title) btn.title = title;
    btn.addEventListener('click', onClick);
    actions.appendChild(btn);
    return btn;
  };

  makeAction('导入', 'import', options.onOpenImport, undefined, '从文件导入路网');
  makeAction('导出', 'export', options.onOpenExport, undefined, '导出当前路网');
  const helpBtn = makeAction('?', 'help', options.onOpenHelp, '打开操作帮助', '操作帮助与快捷键');
  helpBtn.classList.add('workspace-bar__help');

  bar.append(tabs, sep, actions);

  const taskBanner = document.createElement('div');
  taskBanner.className = 'workspace-task';
  taskBanner.setAttribute('aria-live', 'polite');
  const taskText = document.createElement('span');
  taskText.className = 'workspace-task__label';
  const taskTrack = document.createElement('div');
  taskTrack.className = 'workspace-task__track';
  const taskBar = document.createElement('div');
  taskBar.className = 'workspace-task__bar';
  taskTrack.appendChild(taskBar);
  taskBanner.append(taskText, taskTrack);
  taskBanner.hidden = true;

  wrap.append(bar, taskBanner);

  const renderTask = (): void => {
    const task = options.store.getState().task;
    if (!task) {
      taskBanner.hidden = true;
      return;
    }
    const now = task.startedAt > 1e11 ? Date.now() : performance.now();
    const elapsed = Math.max(0, (now - task.startedAt) / 1000);
    taskText.textContent = `${task.label} ${elapsed.toFixed(1)} s`;
    taskBanner.hidden = false;
  };

  const render = (): void => {
    const state = options.store.getState();
    for (const [mode, btn] of modeButtons) {
      const active = state.mode === mode;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
      btn.tabIndex = active ? 0 : -1;
      if (mode === 'replay') {
        btn.disabled = !state.replayAvailable;
        btn.classList.toggle('disabled', !state.replayAvailable);
      }
    }
    renderTask();
  };

  render();
  const unsubscribe = options.store.subscribe(render);
  const timer = setInterval(renderTask, 200);

  return {
    element: wrap,
    dispose() {
      unsubscribe();
      clearInterval(timer);
      wrap.remove();
    },
  };
}
