import { describe, expect, it } from 'vitest';
import { rebuildNetworkTopology, TurnRestrictionStore, type NetworkDocument } from './index.js';
import { buildTopology, buildModalTopology } from '../topology/index.js';

function document(): NetworkDocument {
  return {
    nodes: new Map([
      [1, [30, 114]],
      [2, [30, 114.1]],
      [3, [30.1, 114.1]],
      [4, [29.9, 114.1]],
    ]),
    ways: [
      { id: 100, highway: 'residential', tags: { oneway: 'yes' }, nds: [1, 2] },
      { id: 200, highway: 'residential', tags: { oneway: 'yes' }, nds: [2, 3] },
      { id: 300, highway: 'residential', tags: { oneway: 'yes' }, nds: [2, 4] },
    ],
    nodeTags: new Map(),
    relations: [
      {
        id: 9,
        tags: [
          { k: 'type', v: 'restriction' },
          { k: 'restriction', v: 'no_left_turn' },
        ],
        members: [
          { type: 'way', ref: 100, role: 'from' },
          { type: 'node', ref: 2, role: 'via' },
          { type: 'way', ref: 200, role: 'to' },
        ],
      },
    ],
  };
}
function withSnapshot() {
  const d = document();
  d.turns = {
    car: {
      saved: true,
      records: TurnRestrictionStore.encode(buildTopology(d.nodes, d.ways), [
        { viaNode: 2, fromEdge: 0, toEdge: 1 },
      ]),
    },
  };
  return d;
}
describe('编辑后全量重建与禁转恢复', () => {
  it('默认只构建base，清除旧meta/GeoJSON，不修改输入', () => {
    const d = document();
    d.geojson = { type: 'FeatureCollection', features: [] };
    const before = structuredClone(d);
    const result = rebuildNetworkTopology(d);
    expect(result.modal).toEqual({});
    expect(result.turns).toEqual({});
    expect(result.base.edges.map(({ from, to }) => [from, to])).toEqual([
      [1, 2],
      [2, 3],
      [2, 4],
    ]);
    expect(result.loaded.geojson.features).toHaveLength(3);
    expect(result.loaded.meta.source).toBe('network-rebuild');
    expect(d).toEqual(before);
  });
  it('增删节点和道路、修改方向后的结果等于直接全量构图，节点准入重新生效', () => {
    const d = document();
    d.nodes.delete(4);
    d.nodes.set(5, [30.2, 114.1]);
    d.ways.pop();
    d.ways[0]!.tags.oneway = '-1';
    d.ways.push({ id: 400, highway: 'footway', tags: {}, nds: [3, 5] });
    d.nodeTags.set(2, [
      { k: 'motor_vehicle', v: 'no' },
      { k: 'foot', v: 'yes' },
    ]);
    const r = rebuildNetworkTopology(d, { modes: ['car', 'walk'] });
    expect(r.base).toEqual(buildTopology(d.nodes, d.ways));
    expect(r.modal.car).toEqual(buildModalTopology(d.nodes, d.ways, 'car', d.nodeTags));
    expect(r.modal.walk).toEqual(buildModalTopology(d.nodes, d.ways, 'walk', d.nodeTags));
    expect(r.base.edges[0]).toMatchObject({ from: 2, to: 1 });
    expect(r.modal.car!.topology.edges).toHaveLength(0);
    expect(r.modal.walk!.topology.edges.some((e) => e.to === 5)).toBe(true);
    expect(r.modal.walk!.topology.nodes.has(4)).toBe(false);
  });
  it('按道路段恢复新edgeId，每个模式单独匹配', () => {
    const d = withSnapshot();
    const walk = buildModalTopology(d.nodes, d.ways, 'walk', d.nodeTags).topology;
    const from = walk.edges.find((e) => e.wayId === 100 && e.to === 2)!;
    const to = walk.edges.find((e) => e.wayId === 200 && e.from === 2)!;
    d.turns!.walk = {
      saved: true,
      records: TurnRestrictionStore.encode(walk, [
        { viaNode: 2, fromEdge: from.id, toEdge: to.id },
      ]),
    };
    d.ways.reverse();
    const r = rebuildNetworkTopology(d, { modes: ['car', 'walk'] });
    expect(r.turns.car).toMatchObject({
      source: 'snapshot',
      saved: true,
      pairs: [{ viaNode: 2, fromEdge: 2, toEdge: 1 }],
      issues: [],
    });
    const pair = r.turns.walk!.pairs[0]!;
    expect(r.modal.walk!.topology.edges.find((e) => e.id === pair.fromEdge)!.wayId).toBe(100);
    expect(r.modal.walk!.topology.edges.find((e) => e.id === pair.toEdge)!.wayId).toBe(200);
  });
  it.each(['move', 'delete', 'access'])('修改导致规则失配时保留可定位诊断：%s', (edit) => {
    const d = withSnapshot();
    if (edit === 'move') d.nodes.set(2, [30.01, 114.1]);
    if (edit === 'delete') d.ways.splice(1, 1);
    if (edit === 'access') d.nodeTags.set(2, [{ k: 'motor_vehicle', v: 'no' }]);
    const r = rebuildNetworkTopology(d, { modes: ['car'] });
    expect(r.turns.car!.pairs).toEqual([]);
    expect(r.turns.car!.issues).toEqual([
      { ordinal: 0, reason: edit === 'move' ? 'geometry-changed' : 'missing-segment' },
    ]);
    expect(d.turns!.car!.records).toHaveLength(1);
  });
  it('无人工保存时按新OSM关系导入；已保存空集不重新启用OSM', () => {
    const d = document();
    expect(rebuildNetworkTopology(d, { modes: ['car'] }).turns.car).toMatchObject({
      source: 'osm',
      saved: false,
      pairs: [{ viaNode: 2, fromEdge: 0, toEdge: 1 }],
    });
    d.turns = { car: { saved: false, records: [] } };
    expect(rebuildNetworkTopology(d, { modes: ['car'] }).turns.car!.pairs).toHaveLength(1);
    d.turns.car!.saved = true;
    expect(rebuildNetworkTopology(d, { modes: ['car'] }).turns.car).toMatchObject({
      source: 'snapshot',
      saved: true,
      pairs: [],
      issues: [],
    });
  });
});
