import { describe, expect, it } from 'vitest';
import type { RoadEdge } from '@gisalgo/shared';
import { Graph } from './index.js';

const nodes = new Map<number, [number, number]>([
  [1, [30.0, 114.0]],
  [2, [30.0, 114.1]],
  [3, [30.0, 114.2]],
]);

function edge(id: number, from: number, to: number): RoadEdge {
  return { id, from, to, wayId: 1 };
}

describe('Graph', () => {
  it('构造后统计与邻接正确', () => {
    const g = new Graph(nodes, [edge(0, 1, 2), edge(1, 2, 3), edge(2, 2, 1)]);
    expect(g.nodeCount).toBe(3);
    expect(g.edgeCount).toBe(3);
    expect(g.outEdges(2).map((e) => e.to)).toEqual([3, 1]);
    expect(g.outDegree(2)).toBe(2);
    expect(g.inDegree(2)).toBe(1);
    expect(g.outDegree(3)).toBe(0);
    expect(g.inDegree(3)).toBe(1);
  });

  it('coordinates 返回 [lat, lon]', () => {
    const g = new Graph(nodes, []);
    const c = g.coordinates(2)!;
    expect(c[0]).toBeCloseTo(30.0, 6);
    expect(c[1]).toBeCloseTo(114.1, 5); // Float32 约 7 位有效数字
    expect(g.coordinates(999)).toBeUndefined();
  });

  it('addNode / addEdge / removeEdge', () => {
    const g = new Graph(nodes, []);
    g.addNode(4, [30.0, 114.3]);
    g.addEdge(edge(10, 3, 4));
    expect(g.nodeCount).toBe(4);
    expect(g.edgeCount).toBe(1);
    expect(g.outEdges(3).map((e) => e.to)).toEqual([4]);
    expect(g.removeEdge(10)).toBe(true);
    expect(g.removeEdge(10)).toBe(false);
    expect(g.edgeCount).toBe(0);
  });

  it('addEdge 端点缺失时抛错', () => {
    const g = new Graph(nodes, []);
    expect(() => g.addEdge(edge(0, 1, 999))).toThrow();
  });

  it('addNode 坐标非法时抛错且不产生节点', () => {
    const g = new Graph(nodes, []);
    expect(() => g.addNode(9, [NaN, 114.0])).toThrow();
    expect(() => g.addNode(9, [30.0, Infinity])).toThrow();
    expect(g.hasNode(9)).toBe(false);
    expect(g.nodeCount).toBe(3);
  });

  it('hasNode 与节点迭代', () => {
    const g = new Graph(nodes, []);
    expect(g.hasNode(2)).toBe(true);
    expect(g.hasNode(5)).toBe(false);
    expect([...g.nodes()].sort((a, b) => a - b)).toEqual([1, 2, 3]);
  });

  it('toTransfer / fromTransfer 往返保持大节点 id、坐标、边长与邻接一致', () => {
    const bigNodes = new Map<number, [number, number]>([
      [13610599227, [30.592847123, 114.305471987]],
      [13610599228, [30.593912345, 114.306623456]],
      [13610599229, [30.591123456, 114.307834567]],
      [4000000001, [30.594567891, 114.304512345]],
    ]);
    const bigEdges: RoadEdge[] = [
      { id: 900000000001, from: 13610599227, to: 13610599228, wayId: 7000000001 },
      { id: 900000000002, from: 13610599228, to: 13610599229, wayId: 7000000001 },
      { id: 900000000003, from: 13610599227, to: 13610599229, wayId: 7000000002 },
      { id: 900000000004, from: 13610599228, to: 13610599227, wayId: 7000000003 },
      { id: 900000000005, from: 4000000001, to: 13610599227, wayId: 7000000003 },
    ];
    const g = new Graph(bigNodes, bigEdges);
    const data = g.toTransfer();
    expect(data.nodeIds).toBeInstanceOf(Float64Array);
    expect(data.lat).toBeInstanceOf(Float32Array);
    expect(data.lon).toBeInstanceOf(Float32Array);
    expect(data.edgeIds).toBeInstanceOf(Float64Array);
    expect(data.edgeFrom).toBeInstanceOf(Int32Array);
    expect(data.edgeTo).toBeInstanceOf(Int32Array);
    expect(data.edgeWayIds).toBeInstanceOf(Float64Array);
    expect(data.edgeLen).toBeInstanceOf(Float64Array);

    const restored = Graph.fromTransfer(data);
    expect(restored.nodeCount).toBe(g.nodeCount);
    expect(restored.edgeCount).toBe(g.edgeCount);
    expect([...restored.nodes()]).toEqual([...g.nodes()]);
    expect([...restored.edges()]).toEqual([...g.edges()]);
    for (const id of bigNodes.keys()) {
      expect(restored.hasNode(id)).toBe(true);
      expect(restored.indexOf(id)).toBe(g.indexOf(id));
      expect(restored.coordinates(id)).toEqual(g.coordinates(id));
      expect(restored.outEdges(id)).toEqual(g.outEdges(id));
      expect(restored.outDegree(id)).toBe(g.outDegree(id));
      expect(restored.inDegree(id)).toBe(g.inDegree(id));
    }
    expect(restored.coordinates(999)).toBeUndefined();
    for (const e of bigEdges) {
      expect(restored.edge(e.id)).toEqual(g.edge(e.id));
      expect(restored.edgeLength(e.id)).toBe(g.edgeLength(e.id));
      expect(restored.edgeLength(e.id)).not.toBe(0);
    }
  });

  it('fromTransfer 支持空图，addEdge 仍校验缺失端点', () => {
    const empty = new Graph(new Map(), []);
    const restored = Graph.fromTransfer(empty.toTransfer());
    expect(restored.nodeCount).toBe(0);
    expect(restored.edgeCount).toBe(0);
    expect(() => restored.addEdge(edge(1, 123, 456))).toThrow('addEdge 端点不存在');
  });
});
