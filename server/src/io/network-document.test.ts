import { describe, expect, it } from 'vitest';
import { fromLoadedNetwork, toLoadedNetwork, importOsmXml } from './index.js';
import { buildModalTopology } from '../topology/index.js';

async function* xml(text: string) {
  yield Buffer.from(text);
}
describe('统一导入与LoadedNetwork转换', () => {
  it('XML转换为运行时：坐标、标签、关系与转换点均可消费', async () => {
    const r = await importOsmXml(
      xml(
        `<osm><node id="1" lat="30" lon="114"><tag k="amenity" v="parking"/></node><node id="2" lat="31" lon="115"/><way id="10"><nd ref="1"/><nd ref="2"/><tag k="highway" v="residential"/></way><relation id="20"><member type="way" ref="999" role="from"/></relation></osm>`,
      ),
    );
    const loaded = toLoadedNetwork(r.network);
    expect(loaded.meta.bbox).toEqual([114, 30, 115, 31]);
    expect(loaded.meta.segmentCount).toBe(1);
    expect(loaded.geojson.features[0]?.geometry.coordinates).toEqual([
      [114, 30],
      [115, 31],
    ]);
    expect(loaded.transferPoints.points).toHaveLength(1);
    expect(r.diagnostics.some((d) => d.code === 'missing-member-reference')).toBe(true);
    expect(
      buildModalTopology(loaded.nodes, loaded.ways, 'car', loaded.nodeTags).topology.edges,
    ).toHaveLength(2);
    loaded.dataWarnings.push('保留原诊断');
    expect(toLoadedNetwork(fromLoadedNetwork(loaded))).toEqual(loaded);
  });
  it('缺失节点处拆分显示线，不把缺口两边连起来', () => {
    const loaded = toLoadedNetwork({
      nodes: new Map([
        [1, [30, 114]],
        [2, [31, 115]],
        [4, [32, 116]],
        [5, [33, 117]],
      ]),
      ways: [{ id: 10, highway: 'residential', tags: {}, nds: [1, 2, 3, 4, 5] }],
      nodeTags: new Map(),
      relations: [],
    });
    expect(loaded.geojson.features.map((f) => f.geometry.coordinates.length)).toEqual([2, 2]);
    expect(loaded.meta.segmentCount).toBe(2);
  });
});
