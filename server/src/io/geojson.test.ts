import { describe, expect, it } from 'vitest';
import { exportGeoJson, importGeoJson, type NetworkDocument } from './index.js';
import { buildTopology } from '../topology/index.js';

function document(): NetworkDocument {
  return {
    nodes: new Map([
      [1, [30, 114]],
      [2, [31, 115]],
      [3, [32, 116]],
      [4, [33, 117]],
    ]),
    ways: [
      {
        id: 10,
        highway: 'residential',
        name: '中文路',
        tags: { oneway: 'yes', access: 'yes' },
        nds: [1, 2],
      },
      {
        id: 20,
        highway: 'primary',
        tags: { maxspeed: '60', bridge: 'yes', layer: '1' },
        nds: [2, 3],
      },
    ],
    nodeTags: new Map([[2, [{ k: 'barrier', v: 'gate' }]]]),
    relations: [
      { id: 8, tags: [{ k: 'type', v: 'route' }], members: [{ type: 'way', ref: 10, role: '' }] },
    ],
    turns: { car: { saved: true, records: [] } },
  };
}
describe('GeoJSON道路交换', () => {
  it('按经纬度输出，带可选扩展时保留共享节点、孤立节点、关系和清空禁转', () => {
    const d = document();
    const exported = exportGeoJson(d, { includeTopology: true });
    expect(exported.features[0]!.geometry.coordinates).toEqual([
      [114, 30],
      [115, 31],
    ]);
    const restored = importGeoJson(JSON.parse(JSON.stringify(exported)));
    expect(restored.network).toEqual(d);
    expect(restored.diagnostics).toEqual([]);
    expect(buildTopology(restored.network.nodes, restored.network.ways)).toEqual(
      buildTopology(d.nodes, d.ways),
    );
    exported.features[0]!.properties.tags.access = 'no';
    expect(d.ways[0]!.tags.access).toBe('yes');
  });
  it('普通线不凭跨way坐标重合接路，并报告无法还原原拓扑', () => {
    const exported = exportGeoJson(document());
    expect(exported['gisalgo:network']).toBeUndefined();
    const { network, diagnostics } = importGeoJson(exported);
    expect(network.ways[0]!.nds[1]).not.toBe(network.ways[1]!.nds[0]);
    expect(network.nodes.size).toBe(4);
    expect(network.ways[0]!.tags.oneway).toBe('yes');
    expect(diagnostics[0]!.code).toBe('missing-topology');
  });
  it('缺节点拆线，不跨缺口导出，扩展保留原nds', () => {
    const d = document();
    d.ways = [{ ...d.ways[0]!, nds: [1, 2, 999, 3, 4] }];
    const exported = exportGeoJson(d, { includeTopology: true });
    expect(exported.features.map((f) => f.geometry.coordinates)).toEqual([
      [
        [114, 30],
        [115, 31],
      ],
      [
        [116, 32],
        [117, 33],
      ],
    ]);
    expect(importGeoJson(exported).network.ways[0]!.nds).toEqual([1, 2, 999, 3, 4]);
  });
  it('拒绝线与扩展不一致，不用旧缓存或旧拓扑掩盖编辑', () => {
    const d = document();
    d.geojson = { type: 'FeatureCollection', features: [] };
    const exported = exportGeoJson(d, { includeTopology: true });
    expect(exported.features).toHaveLength(2);
    exported.features[0]!.geometry.coordinates[0]![0] = 100;
    expect(() => importGeoJson(exported)).toThrow('不一致');
  });
  it('不依赖几何及标签对象键顺序', () => {
    const exported = exportGeoJson(document(), { includeTopology: true });
    const f = exported.features[0]!;
    f.geometry = { coordinates: f.geometry.coordinates, type: 'LineString' };
    f.properties.tags = { access: 'yes', oneway: 'yes' };
    expect(importGeoJson(exported).network.ways).toEqual(document().ways);
  });
  it('不支持的几何、三维及坏坐标明确诊断，拒绝非WGS84声明', () => {
    const value = {
      type: 'FeatureCollection',
      features: [
        { type: 'Feature', geometry: { type: 'Point', coordinates: [114, 30] }, properties: {} },
        {
          type: 'Feature',
          geometry: {
            type: 'LineString',
            coordinates: [
              [114, 30, 5],
              [115, 31, 5],
            ],
          },
          properties: { highway: 'primary' },
        },
        {
          type: 'Feature',
          geometry: {
            type: 'LineString',
            coordinates: [
              [114, 95],
              [115, 31],
            ],
          },
          properties: { highway: 'primary' },
        },
      ],
    };
    const result = importGeoJson(value);
    expect(result.network.ways).toHaveLength(0);
    expect(result.diagnostics.map((d) => d.code)).toEqual([
      'missing-topology',
      'unsupported-geometry',
      'invalid-road',
      'invalid-road',
    ]);
    expect(() => importGeoJson({ ...value, crs: {} })).toThrow('WGS84');
  });
});
