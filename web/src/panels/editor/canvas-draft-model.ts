import type { NetworkBatchOperation } from '@gisalgo/shared';

/** WGS84 坐标元组 [lon, lat]；服务端 NodeUpsertRequest 则使用 { lon, lat }。 */
export type Position = [number, number];

export interface WayDraftValue {
  highway: string;
  name?: string;
  tags: Record<string, string>;
  nds: number[];
}

export interface NodeDraftRecord {
  lon: number;
  lat: number;
  tags?: { k: string; v: string }[];
}

export interface DraftState {
  addedNodes: Map<number, NodeDraftRecord>;
  movedNodes: Map<number, { from: Position; to: Position }>;
  deletedNodes: Set<number>;
  addedWays: Map<number, WayDraftValue>;
  modifiedWays: Map<number, { before: WayDraftValue; after: WayDraftValue }>;
  deletedWays: Map<number, WayDraftValue>;
}

export interface DraftSummary {
  addedNodes: number;
  movedNodes: number;
  deletedNodes: number;
  addedWays: number;
  modifiedWays: number;
  deletedWays: number;
  total: number;
}

export interface DraftSessionOptions {
  isKnownNodeId?: (id: number) => boolean;
  isKnownWayId?: (id: number) => boolean;
}

type BeforeNode = { lon: number; lat: number; tags?: { k: string; v: string }[] } | undefined;

const HISTORY_LIMIT = 100;
const EPSILON = 1e-12;
const INITIAL_TEMP_ID = -100000;

function emptyDraft(): DraftState {
  return {
    addedNodes: new Map(),
    movedNodes: new Map(),
    deletedNodes: new Set(),
    addedWays: new Map(),
    modifiedWays: new Map(),
    deletedWays: new Map(),
  };
}

function cloneWay(value: WayDraftValue): WayDraftValue {
  return {
    highway: value.highway,
    ...(value.name !== undefined ? { name: value.name } : {}),
    tags: { ...value.tags },
    nds: [...value.nds],
  };
}

function wayEquals(a: WayDraftValue, b: WayDraftValue): boolean {
  if (a.highway !== b.highway || a.name !== b.name) return false;
  if (a.nds.length !== b.nds.length || a.nds.some((id, i) => id !== b.nds[i])) return false;
  const aKeys = Object.keys(a.tags);
  const bKeys = Object.keys(b.tags);
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every((k) => Object.prototype.hasOwnProperty.call(b.tags, k) && a.tags[k] === b.tags[k]);
}

function posEquals(a: Position, b: Position): boolean {
  return Math.abs(a[0] - b[0]) <= EPSILON && Math.abs(a[1] - b[1]) <= EPSILON;
}

function wayInput(value: WayDraftValue) {
  return {
    highway: value.highway,
    ...(value.name !== undefined ? { name: value.name } : {}),
    ...(value.tags && Object.keys(value.tags).length > 0 ? { tags: { ...value.tags } } : {}),
    nds: [...value.nds],
  };
}

/**
 * 纯前端画布草稿编辑会话：内部草稿 + 本地 undo/redo + 批量操作编译。
 * 拖拽过程中的临时坐标由 UI 在模型外持有，仅在 mouseup 调用 moveNode 落草稿。
 */
export class DraftSession {
  private state: DraftState = emptyDraft();
  private undoStack: DraftState[] = [];
  private redoStack: DraftState[] = [];
  private nextNodeId = INITIAL_TEMP_ID;
  private nextWayId = INITIAL_TEMP_ID;

  constructor(private readonly options: DraftSessionOptions = {}) {}

  /** 返回深拷贝快照，外部修改不会污染内部状态。 */
  getState(): DraftState {
    return structuredClone(this.state);
  }

  canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  undo(): boolean {
    const prev = this.undoStack.pop();
    if (!prev) return false;
    this.redoStack.push(structuredClone(this.state));
    this.state = prev;
    return true;
  }

  redo(): boolean {
    const next = this.redoStack.pop();
    if (!next) return false;
    this.pushUndo(structuredClone(this.state));
    this.state = next;
    return true;
  }

  /** 清空草稿与全部历史（用于“放弃草稿”或提交成功后）。 */
  clear(): void {
    this.state = emptyDraft();
    this.undoStack = [];
    this.redoStack = [];
  }

  isEmpty(): boolean {
    const s = this.state;
    return (
      s.addedNodes.size === 0 &&
      s.movedNodes.size === 0 &&
      s.deletedNodes.size === 0 &&
      s.addedWays.size === 0 &&
      s.modifiedWays.size === 0 &&
      s.deletedWays.size === 0
    );
  }

  summary(): DraftSummary {
    const s = this.state;
    const addedNodes = s.addedNodes.size;
    const movedNodes = s.movedNodes.size;
    const deletedNodes = s.deletedNodes.size;
    const addedWays = s.addedWays.size;
    const modifiedWays = s.modifiedWays.size;
    const deletedWays = s.deletedWays.size;
    return {
      addedNodes,
      movedNodes,
      deletedNodes,
      addedWays,
      modifiedWays,
      deletedWays,
      total: addedNodes + movedNodes + deletedNodes + addedWays + modifiedWays + deletedWays,
    };
  }

  /** 新增草稿节点并分配不与现有/已用负 ID 冲突的临时 ID，返回该临时 ID。 */
  addDraftNode(position: Position): number {
    const id = this.allocateId('node');
    this.commit((draft) => {
      draft.addedNodes.set(id, { lon: position[0], lat: position[1] });
      return true;
    });
    return id;
  }

  moveNode(nodeId: number, to: Position, currentServerPosition: Position): boolean {
    if (this.state.deletedNodes.has(nodeId)) return false;
    return this.commit((draft) => {
      const added = draft.addedNodes.get(nodeId);
      if (added) {
        if (added.lon === to[0] && added.lat === to[1]) return false;
        added.lon = to[0];
        added.lat = to[1];
        return true;
      }
      const moved = draft.movedNodes.get(nodeId);
      if (moved) {
        if (posEquals(to, moved.from)) {
          draft.movedNodes.delete(nodeId);
          return true;
        }
        if (posEquals(to, moved.to)) return false;
        moved.to = [to[0], to[1]];
        return true;
      }
      if (posEquals(to, currentServerPosition)) return false;
      draft.movedNodes.set(nodeId, {
        from: [currentServerPosition[0], currentServerPosition[1]],
        to: [to[0], to[1]],
      });
      return true;
    });
  }

  /**
   * 删除节点：新建节点直接从草稿移除，并从草稿新增道路 nds 中剔除（剩余 <2 点则一并丢弃该草稿道路）；
   * 已存在节点记入 deletedNodes 并清除其 movedNodes。
   */
  deleteNode(nodeId: number): boolean {
    if (this.state.deletedNodes.has(nodeId)) return false;
    return this.commit((draft) => {
      if (draft.addedNodes.has(nodeId)) {
        draft.addedNodes.delete(nodeId);
        for (const [wayId, way] of [...draft.addedWays]) {
          if (!way.nds.includes(nodeId)) continue;
          const nds = way.nds.filter((id) => id !== nodeId);
          if (nds.length < 2) draft.addedWays.delete(wayId);
          else draft.addedWays.set(wayId, { ...way, nds });
        }
        return true;
      }
      if (draft.deletedNodes.has(nodeId)) return false;
      draft.movedNodes.delete(nodeId);
      draft.deletedNodes.add(nodeId);
      return true;
    });
  }

  addDraftWay(value: WayDraftValue): number {
    const id = this.allocateId('way');
    this.commit((draft) => {
      draft.addedWays.set(id, cloneWay(value));
      return true;
    });
    return id;
  }

  /**
   * 更新草稿道路或已存在道路；已存在道路保留最初的 before，
   * 改回与 before 完全一致时自动移出 modifiedWays。已删除道路不可修改。
   */
  updateDraftWay(
    wayId: number,
    patch: Partial<WayDraftValue>,
    serverCurrent?: WayDraftValue,
  ): boolean {
    if (this.state.deletedWays.has(wayId)) return false;
    return this.commit((draft) => {
      const merge = (base: WayDraftValue): WayDraftValue => {
        const next: WayDraftValue = {
          highway: patch.highway !== undefined ? patch.highway : base.highway,
          tags: patch.tags ? { ...patch.tags } : { ...base.tags },
          nds: patch.nds ? [...patch.nds] : [...base.nds],
        };
        const name = 'name' in patch ? patch.name : base.name;
        if (name !== undefined) next.name = name;
        return next;
      };

      const added = draft.addedWays.get(wayId);
      if (added) {
        const next = merge(added);
        if (wayEquals(added, next)) return false;
        draft.addedWays.set(wayId, next);
        return true;
      }

      const existing = draft.modifiedWays.get(wayId);
      const before = existing ? cloneWay(existing.before) : serverCurrent ? cloneWay(serverCurrent) : undefined;
      const current = existing ? existing.after : serverCurrent;
      if (!before || !current) return false;
      const after = merge(current);
      if (wayEquals(before, after)) {
        return draft.modifiedWays.delete(wayId);
      }
      if (existing && wayEquals(existing.after, after)) return false;
      draft.modifiedWays.set(wayId, { before, after });
      return true;
    });
  }

  setWayNds(wayId: number, nds: number[], serverCurrent: WayDraftValue): boolean {
    return this.updateDraftWay(wayId, { nds }, serverCurrent);
  }

  deleteWay(wayId: number, serverCurrent: WayDraftValue): boolean {
    if (this.state.deletedWays.has(wayId)) return false;
    return this.commit((draft) => {
      if (draft.addedWays.has(wayId)) {
        draft.addedWays.delete(wayId);
        return true;
      }
      const modified = draft.modifiedWays.get(wayId);
      const before = modified ? modified.before : serverCurrent;
      draft.modifiedWays.delete(wayId);
      draft.deletedWays.set(wayId, cloneWay(before));
      return true;
    });
  }

  restoreDeletedWay(wayId: number): boolean {
    return this.commit((draft) => draft.deletedWays.delete(wayId));
  }

  toBatchOperations(): NetworkBatchOperation[] {
    return compileBatchOperations(this.state);
  }

  private allocateId(kind: 'node' | 'way'): number {
    if (kind === 'node') {
      while (
        this.state.addedNodes.has(this.nextNodeId) ||
        this.state.movedNodes.has(this.nextNodeId) ||
        this.state.deletedNodes.has(this.nextNodeId) ||
        this.options.isKnownNodeId?.(this.nextNodeId)
      ) {
        this.nextNodeId -= 1;
      }
      return this.nextNodeId--;
    }
    while (
      this.state.addedWays.has(this.nextWayId) ||
      this.options.isKnownWayId?.(this.nextWayId)
    ) {
      this.nextWayId -= 1;
    }
    return this.nextWayId--;
  }

  private pushUndo(prev: DraftState): void {
    this.undoStack.push(prev);
    if (this.undoStack.length > HISTORY_LIMIT) {
      this.undoStack.splice(0, this.undoStack.length - HISTORY_LIMIT);
    }
  }

  private transactionDepth = 0;
  private transactionStart: DraftState | null = null;
  private transactionDirty = false;

  /** 把多次草稿变更合并为一条撤销记录（如画一条路时新增多个节点与一条线只撤销一步）。 */
  transact<T>(fn: () => T): T {
    if (this.transactionDepth === 0) {
      this.transactionStart = structuredClone(this.state);
      this.transactionDirty = false;
    }
    this.transactionDepth += 1;
    try {
      return fn();
    } finally {
      this.transactionDepth -= 1;
      if (this.transactionDepth === 0) {
        if (this.transactionDirty && this.transactionStart !== null) {
          this.pushUndo(this.transactionStart);
        }
        this.transactionStart = null;
        this.transactionDirty = false;
      }
    }
  }

  private commit(mutator: (draft: DraftState) => boolean): boolean {
    const prev = structuredClone(this.state);
    const next = structuredClone(this.state);
    if (!mutator(next)) return false;
    this.redoStack = [];
    this.state = next;
    if (this.transactionDepth > 0) {
      this.transactionDirty = true;
      return true;
    }
    this.pushUndo(prev);
    return true;
  }
}

/** 将净草稿编译为原子批量操作：先点（新增/移动）后线（新增/修改），先删线再删点。 */
export function compileBatchOperations(draft: DraftState): NetworkBatchOperation[] {
  const ops: NetworkBatchOperation[] = [];
  for (const [nodeId, rec] of draft.addedNodes) {
    ops.push({
      op: 'upsertNode',
      nodeId,
      input: {
        lon: rec.lon,
        lat: rec.lat,
        ...(rec.tags ? { tags: rec.tags.map((t) => ({ ...t })) } : {}),
      },
    });
  }
  for (const [nodeId, move] of draft.movedNodes) {
    ops.push({ op: 'upsertNode', nodeId, input: { lon: move.to[0], lat: move.to[1] } });
  }
  for (const [wayId, value] of draft.addedWays) {
    ops.push({ op: 'upsertWay', wayId, input: wayInput(value) });
  }
  for (const [wayId, entry] of draft.modifiedWays) {
    ops.push({ op: 'upsertWay', wayId, input: wayInput(entry.after) });
  }
  for (const wayId of draft.deletedWays.keys()) {
    ops.push({ op: 'deleteWay', wayId });
  }
  for (const nodeId of draft.deletedNodes) {
    ops.push({ op: 'deleteNode', nodeId });
  }
  return ops;
}

/**
 * 为已提交的批次生成安全逆操作（用于撤销已生效的服务端批次）。
 * beforeNodes / beforeWays 记录批次执行前各触碰对象的快照，undefined 表示当时不存在。
 * 顺序：恢复原有点 → 恢复原线 → 删除新建线 → 删除新建点（避免引用缺失节点）。
 */
export function invertBatchOperations(
  applied: NetworkBatchOperation[],
  beforeNodes: ReadonlyMap<number, BeforeNode>,
  beforeWays: ReadonlyMap<number, WayDraftValue | undefined>,
): NetworkBatchOperation[] {
  const touchedNodeIds: number[] = [];
  const touchedWayIds: number[] = [];
  const seenNodes = new Set<number>();
  const seenWays = new Set<number>();

  for (const op of applied) {
    if (op.op === 'upsertNode' || op.op === 'deleteNode') {
      if (!seenNodes.has(op.nodeId)) {
        seenNodes.add(op.nodeId);
        touchedNodeIds.push(op.nodeId);
      }
    } else if (!seenWays.has(op.wayId)) {
      seenWays.add(op.wayId);
      touchedWayIds.push(op.wayId);
    }
  }

  const restoreNodes: NetworkBatchOperation[] = [];
  const deleteNewNodes: NetworkBatchOperation[] = [];
  for (const nodeId of touchedNodeIds) {
    const before = beforeNodes.get(nodeId);
    if (before === undefined) {
      deleteNewNodes.push({ op: 'deleteNode', nodeId });
    } else {
      restoreNodes.push({
        op: 'upsertNode',
        nodeId,
        input: {
          lon: before.lon,
          lat: before.lat,
          tags: before.tags ? before.tags.map((t) => ({ ...t })) : [],
        },
      });
    }
  }

  const restoreWays: NetworkBatchOperation[] = [];
  const deleteNewWays: NetworkBatchOperation[] = [];
  for (const wayId of touchedWayIds) {
    const before = beforeWays.get(wayId);
    if (before === undefined) {
      deleteNewWays.push({ op: 'deleteWay', wayId });
    } else {
      restoreWays.push({ op: 'upsertWay', wayId, input: wayInput(before) });
    }
  }

  return [...restoreNodes, ...restoreWays, ...deleteNewWays, ...deleteNewNodes];
}

/** invertBatchOperations 的语义别名。 */
export const compileInverseOperations = invertBatchOperations;
