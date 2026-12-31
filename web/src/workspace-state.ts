export type WorkspaceMode = 'browse' | 'path' | 'edit' | 'replay';
export type EditorTool = 'select' | 'add-node' | 'draw-way' | 'delete' | 'turn';

export interface ActiveTask {
  id: string;
  label: string;
  startedAt: number;
}

export interface WorkspaceState {
  mode: WorkspaceMode;
  editorTool: EditorTool;
  replayAvailable: boolean;
  task: ActiveTask | null;
}

export type WorkspaceListener = (
  state: Readonly<WorkspaceState>,
  prev: Readonly<WorkspaceState>,
) => void;

export interface WorkspaceStore {
  getState(): Readonly<WorkspaceState>;
  subscribe(listener: WorkspaceListener): () => void;
  setMode(mode: WorkspaceMode): boolean;
  setEditorTool(tool: EditorTool): void;
  setReplayAvailable(available: boolean): void;
  startTask(task: ActiveTask): void;
  endTask(id?: string): void;
}

/**
 * 创建工作台状态存储（纯 TS，无 DOM）。
 * 模式切换规则：回放模式受 replayAvailable 门控；进出 edit 均重置工具为 select。
 */
export function createWorkspaceStore(initialMode: WorkspaceMode = 'browse'): WorkspaceStore {
  let state: WorkspaceState = {
    mode: initialMode === 'replay' ? 'browse' : initialMode,
    editorTool: 'select',
    replayAvailable: false,
    task: null,
  };
  const listeners = new Set<WorkspaceListener>();

  const snapshot = (s: WorkspaceState): Readonly<WorkspaceState> =>
    Object.freeze({ ...s, task: s.task ? { ...s.task } : null });

  const emit = (prev: WorkspaceState): void => {
    if (
      prev.mode === state.mode &&
      prev.editorTool === state.editorTool &&
      prev.replayAvailable === state.replayAvailable &&
      prev.task === state.task
    ) {
      return;
    }
    const prevSnap = snapshot(prev);
    const nextSnap = snapshot(state);
    for (const listener of [...listeners]) {
      listener(nextSnap, prevSnap);
    }
  };

  const setMode = (mode: WorkspaceMode): boolean => {
    if (mode === 'replay' && !state.replayAvailable) return false;
    const nextTool: EditorTool =
      mode === state.mode
        ? state.editorTool
        : mode === 'edit' || state.mode === 'edit'
          ? 'select'
          : state.editorTool;
    if (state.mode === mode && state.editorTool === nextTool) return false;
    const prev = state;
    state = { ...state, mode, editorTool: nextTool };
    emit(prev);
    return true;
  };

  return {
    getState: () => snapshot(state),
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setMode,
    setEditorTool(tool) {
      if (state.mode !== 'edit' || state.editorTool === tool) return;
      const prev = state;
      state = { ...state, editorTool: tool };
      emit(prev);
    },
    setReplayAvailable(available) {
      if (state.replayAvailable === available && !(!available && state.mode === 'replay')) return;
      const prev = state;
      const nextMode: WorkspaceMode = !available && state.mode === 'replay' ? 'path' : state.mode;
      state = { ...state, replayAvailable: available, mode: nextMode };
      emit(prev);
    },
    startTask(task) {
      if (state.task && state.task.id === task.id && state.task.label === task.label) return;
      const prev = state;
      state = { ...state, task: { ...task } };
      emit(prev);
    },
    endTask(id) {
      if (!state.task) return;
      if (id !== undefined && state.task.id !== id) return;
      const prev = state;
      state = { ...state, task: null };
      emit(prev);
    },
  };
}

/** 依据当前模式与编辑工具解析地图点击意图。 */
export function resolveMapClickIntent(
  state: Readonly<WorkspaceState>,
): 'path-pick' | 'turn-pick' | 'editor-tool' | 'property' | 'none' {
  switch (state.mode) {
    case 'browse':
      return 'property';
    case 'path':
      return 'path-pick';
    case 'replay':
      return 'none';
    case 'edit':
      return state.editorTool === 'turn' ? 'turn-pick' : 'editor-tool';
  }
}
