import { describe, expect, it, vi } from 'vitest';
import {
  createWorkspaceStore,
  resolveMapClickIntent,
  type WorkspaceMode,
  type WorkspaceState,
} from './workspace-state';

function makeState(overrides: Partial<WorkspaceState> = {}): WorkspaceState {
  return {
    mode: 'browse',
    editorTool: 'select',
    replayAvailable: false,
    task: null,
    ...overrides,
  };
}

describe('createWorkspaceStore', () => {
  it('默认 browse 模式，支持订阅与取消订阅', () => {
    const store = createWorkspaceStore();
    expect(store.getState()).toMatchObject({ mode: 'browse', editorTool: 'select' });
    const listener = vi.fn();
    const unsub = store.subscribe(listener);
    store.setMode('path');
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener.mock.calls[0]?.[0].mode).toBe('path');
    expect(listener.mock.calls[0]?.[1].mode).toBe('browse');
    unsub();
    store.setMode('edit');
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('返回的状态快照不可外部篡改内部状态', () => {
    const store = createWorkspaceStore();
    const snap = store.getState();
    expect(Object.isFrozen(snap)).toBe(true);
    expect(() => {
      (snap as { mode: string }).mode = 'edit';
    }).toThrow();
    expect(store.getState().mode).toBe('browse');
  });

  it('进出 edit 模式时重置工具为 select', () => {
    const store = createWorkspaceStore();
    store.setMode('edit');
    store.setEditorTool('draw-way');
    expect(store.getState().editorTool).toBe('draw-way');
    // edit 内切换其他模式前先离开
    store.setMode('path');
    expect(store.getState().editorTool).toBe('select');
    // path 下 setEditorTool 无效
    store.setEditorTool('delete');
    expect(store.getState().editorTool).toBe('select');
    store.setMode('edit');
    expect(store.getState().editorTool).toBe('select');
    store.setEditorTool('turn');
    // edit -> edit 同模式保持不变
    store.setMode('edit');
    expect(store.getState().editorTool).toBe('turn');
  });

  it('非 edit 模式下 setEditorTool 为空操作且不通知订阅者', () => {
    const store = createWorkspaceStore('path');
    const listener = vi.fn();
    store.subscribe(listener);
    store.setEditorTool('add-node');
    expect(store.getState().editorTool).toBe('select');
    expect(listener).not.toHaveBeenCalled();
  });

  it('replayAvailable=false 时禁止进入 replay，无操作模式切换不发通知', () => {
    const store = createWorkspaceStore('path');
    const listener = vi.fn();
    store.subscribe(listener);
    expect(store.setMode('replay')).toBe(false);
    expect(store.getState().mode).toBe('path');
    expect(store.setMode('path')).toBe(false);
    expect(listener).not.toHaveBeenCalled();
  });

  it('replay 中 setReplayAvailable(false) 自动退回 path 并通知', () => {
    const store = createWorkspaceStore();
    store.setReplayAvailable(true);
    expect(store.setMode('replay')).toBe(true);
    expect(store.getState().mode).toBe('replay');
    const listener = vi.fn();
    store.subscribe(listener);
    store.setReplayAvailable(false);
    expect(store.getState().mode).toBe('path');
    expect(store.getState().replayAvailable).toBe(false);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('任务 startTask / endTask 的匹配与清空规则', () => {
    const store = createWorkspaceStore();
    const listener = vi.fn();
    store.subscribe(listener);
    store.startTask({ id: 't1', label: '导入', startedAt: 100 });
    expect(store.getState().task?.id).toBe('t1');
    store.endTask('other');
    expect(store.getState().task?.id).toBe('t1');
    store.endTask('t1');
    expect(store.getState().task).toBeNull();
    store.endTask();
    expect(listener).toHaveBeenCalledTimes(2);
    store.startTask({ id: 't2', label: '导出', startedAt: 200 });
    store.endTask();
    expect(store.getState().task).toBeNull();
    expect(listener).toHaveBeenCalledTimes(4);
  });

  it.each<WorkspaceMode>(['browse', 'path', 'edit'])(
    'initialMode=%s 时可正常初始化',
    (mode) => {
      const store = createWorkspaceStore(mode);
      expect(store.getState().mode).toBe(mode);
    },
  );
});

describe('resolveMapClickIntent', () => {
  it('覆盖所有模式与工具分支', () => {
    expect(resolveMapClickIntent(makeState({ mode: 'browse' }))).toBe('property');
    expect(resolveMapClickIntent(makeState({ mode: 'path' }))).toBe('path-pick');
    expect(resolveMapClickIntent(makeState({ mode: 'replay', replayAvailable: true }))).toBe('none');
    expect(resolveMapClickIntent(makeState({ mode: 'edit', editorTool: 'turn' }))).toBe('turn-pick');
    expect(resolveMapClickIntent(makeState({ mode: 'edit', editorTool: 'select' }))).toBe(
      'editor-tool',
    );
    expect(resolveMapClickIntent(makeState({ mode: 'edit', editorTool: 'draw-way' }))).toBe(
      'editor-tool',
    );
  });
});
