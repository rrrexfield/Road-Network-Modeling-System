import { describe, expect, it } from 'vitest';
import type { NetworkBatchOperation } from '@gisalgo/shared';
import {
  compileBatchOperations,
  compileInverseOperations,
  DraftSession,
  invertBatchOperations,
  type WayDraftValue,
} from './canvas-draft-model';

interface StoredNode {
  lon: number;
  lat: number;
  tags: { k: string; v: string }[];
}

interface StoredWay {
  highway: string;
  name?: string;
  tags: Record<string, string>;
  nds: number[];
}

/** 模拟服务端批量应用语义：upsertNode 未给 tags 时保留原 tags。 */
function applyOperationsToMaps(
  nodes: Map<number, StoredNode>,
  ways: Map<number, StoredWay>,
  ops: NetworkBatchOperation[],
): void {
  for (const op of ops) {
    if (op.op === 'upsertNode') {
      const prev = nodes.get(op.nodeId);
      nodes.set(op.nodeId, {
        lon: op.input.lon,
        lat: op.input.lat,
        tags: op.input.tags
          ? op.input.tags.map((t) => ({ ...t }))
          : prev
            ? prev.tags.map((t) => ({ ...t }))
            : [],
      });
    } else if (op.op === 'deleteNode') {
      nodes.delete(op.nodeId);
    } else if (op.op === 'upsertWay') {
      ways.set(op.wayId, {
        highway: op.input.highway,
        ...(op.input.name !== undefined ? { name: op.input.name } : {}),
        tags: { ...(op.input.tags ?? {}) },
        nds: [...op.input.nds],
      });
    } else {
      ways.delete(op.wayId);
    }
  }
}

function baseWay(overrides: Partial<WayDraftValue> = {}): WayDraftValue {
  return { highway: 'residential', tags: {}, nds: [1, 2], ...overrides };
}

describe('DraftSession 节点草稿', () => {
  it('新增节点分配负临时 ID 且避开已知 ID，移动新增节点原地更新', () => {
    const session = new DraftSession({ isKnownNodeId: (id) => id === -100000 });
    const a = session.addDraftNode([114.3, 30.6]);
    const b = session.addDraftNode([114.31, 30.61]);
    expect(a).toBe(-100001);
    expect(b).toBe(-100002);
    expect(session.isEmpty()).toBe(false);

    expect(session.moveNode(a, [114.32, 30.62], [114.3, 30.6])).toBe(true);
    expect(session.getState().addedNodes.get(a)).toEqual({ lon: 114.32, lat: 30.62 });
    expect(session.getState().movedNodes.size).toBe(0);
    expect(session.summary().addedNodes).toBe(2);
  });

  it('已存在节点移动：回到原位自动清除 movedNodes，删除优先', () => {
    const session = new DraftSession();
    expect(session.moveNode(10, [120, 30], [114, 30.5])).toBe(true);
    expect(session.getState().movedNodes.get(10)).toEqual({
      from: [114, 30.5],
      to: [120, 30],
    });
    // 再移动保留原始 from
    session.moveNode(10, [121, 31], [114, 30.5]);
    expect(session.getState().movedNodes.get(10)?.from).toEqual([114, 30.5]);
    // 回到原位（1e-12 容差内）
    session.moveNode(10, [114, 30.5], [114, 30.5]);
    expect(session.getState().movedNodes.size).toBe(0);
    expect(session.isEmpty()).toBe(true);

    // 移动后删除节点 → 清 movedNodes 记 deletedNodes
    session.moveNode(10, [115, 31], [114, 30.5]);
    expect(session.deleteNode(10)).toBe(true);
    expect(session.deleteNode(10)).toBe(false);
    expect(session.getState().movedNodes.size).toBe(0);
    expect(session.getState().deletedNodes.has(10)).toBe(true);
    expect(session.moveNode(10, [116, 31], [114, 30.5])).toBe(false);
  });

  it('删除新增节点时清理草稿新增道路：剔除节点，不足 2 点丢弃道路', () => {
    const session = new DraftSession();
    const n1 = session.addDraftNode([1, 1]);
    const n2 = session.addDraftNode([2, 2]);
    const n3 = session.addDraftNode([3, 3]);
    const keepWay = session.addDraftWay(baseWay({ nds: [n1, n2, n3] }));
    const dropWay = session.addDraftWay(baseWay({ nds: [n1, 99] }));
    const untouchedWay = session.addDraftWay(baseWay({ nds: [98, 99] }));

    expect(session.deleteNode(n1)).toBe(true);
    const state = session.getState();
    expect(state.addedNodes.has(n1)).toBe(false);
    expect(state.addedWays.get(keepWay)?.nds).toEqual([n2, n3]);
    expect(state.addedWays.has(dropWay)).toBe(false);
    expect(state.addedWays.get(untouchedWay)?.nds).toEqual([98, 99]);
  });

  it('getState 返回深拷贝，外部修改不影响会话', () => {
    const session = new DraftSession();
    const id = session.addDraftNode([10, 20]);
    const snap = session.getState();
    snap.addedNodes.clear();
    expect(session.getState().addedNodes.has(id)).toBe(true);
  });
});

describe('DraftSession 道路草稿', () => {
  it('已存在道路多次编辑保留初始 before，改回原值自动移出 modifiedWays', () => {
    const session = new DraftSession();
    const server = baseWay({ name: '解放大道', tags: { lanes: '2' } });
    expect(session.updateDraftWay(50, { name: '改名' }, server)).toBe(true);
    expect(session.updateDraftWay(50, { highway: 'primary' }, server)).toBe(true);
    const entry = session.getState().modifiedWays.get(50);
    expect(entry?.before.name).toBe('解放大道');
    expect(entry?.before.highway).toBe('residential');
    expect(entry?.after).toMatchObject({ highway: 'primary', name: '改名' });

    // 不传 serverCurrent 时沿用已有 modified 记录
    expect(session.updateDraftWay(50, { highway: 'residential', name: '解放大道' })).toBe(true);
    expect(session.getState().modifiedWays.size).toBe(0);

    // 删除已修改道路记录原始 before
    session.updateDraftWay(50, { highway: 'primary' }, server);
    expect(session.deleteWay(50, server)).toBe(true);
    expect(session.getState().modifiedWays.size).toBe(0);
    expect(session.getState().deletedWays.get(50)?.highway).toBe('residential');
    expect(session.updateDraftWay(50, { name: 'x' }, server)).toBe(false);
    expect(session.restoreDeletedWay(50)).toBe(true);
    expect(session.getState().deletedWays.size).toBe(0);
  });

  it('草稿新增道路的修改与删除不留 modified/deleted 记录', () => {
    const session = new DraftSession();
    const id = session.addDraftWay(baseWay());
    expect(session.setWayNds(id, [3, 4, 5], baseWay())).toBe(true);
    expect(session.getState().addedWays.get(id)?.nds).toEqual([3, 4, 5]);
    expect(session.deleteWay(id, baseWay())).toBe(true);
    expect(session.isEmpty()).toBe(true);
    expect(session.isEmpty()).toBe(true);
  });
});

describe('DraftSession undo/redo 与 clear', () => {
  it('多步撤销/重做，新操作清空 redo 栈；no-op 不产生撤销记录', () => {
    const session = new DraftSession();
    const id1 = session.addDraftNode([1, 1]);
    const id2 = session.addDraftNode([2, 2]);
    expect(session.undo()).toBe(true);
    expect(session.getState().addedNodes.has(id1)).toBe(true);
    expect(session.getState().addedNodes.has(id2)).toBe(false);
    expect(session.redo()).toBe(true);
    expect(session.getState().addedNodes.size).toBe(2);

    // 新操作清空 redo
    expect(session.undo()).toBe(true);
    expect(session.canRedo()).toBe(true);
    session.moveNode(999, [5, 5], [5, 5]); // no-op
    expect(session.canRedo()).toBe(true);
    session.addDraftWay(baseWay({ nds: [id1, 777] }));
    expect(session.canRedo()).toBe(false);
    expect(session.undo()).toBe(true);
    expect(session.undo()).toBe(true);
    expect(session.undo()).toBe(false);
  });

  it('clear 清空草稿与历史；toBatchOperations 顺序正确', () => {
    const session = new DraftSession();
    const nAdd = session.addDraftNode([114.4, 30.4]);
    const nDel = 201;
    session.moveNode(200, [115, 31], [114, 30]);
    session.deleteNode(nDel);
    const wAdd = session.addDraftWay(baseWay({ nds: [nAdd, 200], tags: { a: 'b' }, name: '新路' }));
    const wMod = 301;
    session.updateDraftWay(wMod, { highway: 'primary' }, baseWay({ nds: [200, 202] }));
    const wDel = 302;
    session.deleteWay(wDel, baseWay({ nds: [203, 204] }));

    const ops = session.toBatchOperations();
    const summaryOps = ops.map((o) => `${o.op}:${'nodeId' in o ? o.nodeId : o.wayId}`);
    expect(summaryOps).toEqual([
      `upsertNode:${nAdd}`,
      'upsertNode:200',
      `upsertWay:${wAdd}`,
      `upsertWay:${wMod}`,
      `deleteWay:${wDel}`,
      `deleteNode:${nDel}`,
    ]);
    const moveOp = ops.find((o) => o.op === 'upsertNode' && o.nodeId === 200);
    expect(moveOp && moveOp.op === 'upsertNode' ? moveOp.input.tags : 'x').toBeUndefined();
    expect(session.summary().total).toBe(6);

    session.clear();
    expect(session.isEmpty()).toBe(true);
    expect(session.canUndo()).toBe(false);
    expect(session.canRedo()).toBe(false);
    expect(compileBatchOperations(session.getState())).toEqual([]);
  });
});

describe('invertBatchOperations 逆操作回环', () => {
  it('应用批次后再应用逆操作，精确还原初始节点与道路', () => {
    const initialNodes = new Map<number, StoredNode>([
      [1, { lon: 114.0, lat: 30.5, tags: [{ k: 'name', v: '起点' }] }],
      [2, { lon: 114.01, lat: 30.51, tags: [] }],
      [3, { lon: 114.02, lat: 30.52, tags: [] }],
    ]);
    const initialWays = new Map<number, StoredWay>([
      [10, { highway: 'residential', name: '原路', tags: { lanes: '2' }, nds: [1, 2] }],
      [11, { highway: 'service', tags: {}, nds: [2, 3] }],
    ]);
    const nodes = structuredClone(initialNodes);
    const ways = structuredClone(initialWays);

    const beforeNodes = new Map<number, StoredNode | undefined>();
    const beforeWays = new Map<number, WayDraftValue | undefined>();
    const touchNode = (id: number) => {
      if (!beforeNodes.has(id)) beforeNodes.set(id, nodes.get(id) ? structuredClone(nodes.get(id)!) : undefined);
    };
    const touchWay = (id: number) => {
      if (!beforeWays.has(id)) beforeWays.set(id, ways.get(id) ? structuredClone(ways.get(id)!) : undefined);
    };

    const applied: NetworkBatchOperation[] = [
      { op: 'upsertNode', nodeId: 1, input: { lon: 115, lat: 31, tags: [{ k: 'name', v: '改' }] } },
      { op: 'deleteNode', nodeId: 3 },
      { op: 'upsertNode', nodeId: -100000, input: { lon: 116, lat: 32 } },
      { op: 'deleteWay', wayId: 10 },
      { op: 'upsertWay', wayId: 11, input: { highway: 'trunk', nds: [1, 2] } },
      { op: 'upsertWay', wayId: -200000, input: { highway: 'footway', nds: [1, -100000] } },
    ];
    // 模拟批次内触碰对象的 before 快照（按首个触碰时刻）
    for (const op of applied) {
      if (op.op === 'upsertNode' || op.op === 'deleteNode') touchNode(op.nodeId);
      else touchWay(op.wayId);
    }

    applyOperationsToMaps(nodes, ways, applied);
    expect(ways.has(10)).toBe(false);

    const inverse = invertBatchOperations(applied, beforeNodes, beforeWays);
    // 验证安全顺序：恢复点在所有删除新建点之前，删除新建线也在删除新建点之前
    const kinds = inverse.map((op) => op.op);
    expect(kinds.indexOf('deleteNode')).toBeGreaterThan(kinds.lastIndexOf('upsertNode'));
    expect(kinds.lastIndexOf('upsertWay')).toBeLessThan(kinds.indexOf('deleteWay'));

    applyOperationsToMaps(nodes, ways, inverse);
    expect(nodes).toEqual(initialNodes);
    expect(ways).toEqual(initialWays);

    // 别名导出保持一致
    expect(compileInverseOperations(applied, beforeNodes, beforeWays)).toEqual(inverse);
  });
});

describe('DraftSession.transact 合并撤销', () => {
  it('多个子操作只产生一次撤销步', () => {
    const session = new DraftSession();
    session.transact(() => {
      const a = session.addDraftNode([114.3, 30.5]);
      const b = session.addDraftNode([114.31, 30.5]);
      session.addDraftWay({ highway: 'residential', tags: {}, nds: [a, b] });
    });
    expect(session.summary().total).toBe(3);
    expect(session.canUndo()).toBe(true);
    session.undo();
    expect(session.isEmpty()).toBe(true);
    session.redo();
    expect(session.summary().total).toBe(3);
  });
});
