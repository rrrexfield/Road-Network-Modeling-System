import { describe, expect, it } from 'vitest';
import { importOsmXml } from './osm-xml.js';
import { buildTopology } from '../topology/index.js';

async function* bytes(text: string, size = 7) {
  const data = Buffer.from(text);
  for (let i = 0; i < data.length; i += size) yield data.subarray(i, i + size);
}
const road = `<way id="10"><nd ref="1"/><nd ref="2"/><tag k="highway" v="residential"/><tag k="name" v="道路 &amp; &#x4E2D;文"/><tag k="oneway" v="yes"/><tag k="maxspeed" v="30"/></way>`;
const nodes = `<node id="1" lat="30" lon="114"><tag k="barrier" v="gate"/></node><node id="2" lat="30.1" lon="114.1"/>`;

describe('OSM XML流式解析核心', () => {
  it('逐字节跨中文/标签/实体读取，支持way先于node，结果直接构图', async () => {
    const progress: number[] = [];
    const text = `<?xml version="1.0" encoding="UTF-8"?><osm version="0.6"><!-- 注释 -->${road}${nodes}<relation id="20"><member type="way" ref="10" role="from"/><tag k="type" v="restriction"/></relation></osm>`;
    const r = await importOsmXml(bytes(text, 1), { onProgress: (p) => progress.push(p.bytesRead) });
    expect(r.network.ways[0]?.name).toBe('道路 & 中文');
    expect(r.network.nodeTags.get(1)).toEqual([{ k: 'barrier', v: 'gate' }]);
    expect(r.network.relations[0]?.members[0]?.ref).toBe(10);
    expect(r.diagnosticCount).toBe(0);
    expect(progress.at(-1)).toBe(Buffer.byteLength(text));
    expect(buildTopology(r.network.nodes, r.network.ways).edges).toHaveLength(1);
  });
  it('坐标错误与缺节点诊断，保留原始引用，不跨缺口补线', async () => {
    const r = await importOsmXml(
      bytes(`<osm>${road}<node id="1" lat="" lon="114"/><node id="2" lat="30" lon="114"/></osm>`),
    );
    expect(r.diagnostics.map((d) => d.code)).toEqual([
      'invalid-coordinate',
      'missing-node-reference',
    ]);
    expect(r.network.ways[0]?.nds).toEqual([1, 2]);
    expect(buildTopology(r.network.nodes, r.network.ways).edges).toEqual([]);
  });
  it('未知方向记录诊断并由现有构图排除，不篡改原始标签', async () => {
    const r = await importOsmXml(
      bytes(`<osm>${nodes}${road.replace('v="yes"', 'v="reversible"')}</osm>`),
    );
    expect(r.diagnostics[0]?.code).toBe('unsupported-direction');
    expect(r.network.ways[0]?.tags.oneway).toBe('reversible');
    expect(buildTopology(r.network.nodes, r.network.ways).edges).toEqual([]);
  });
  it.each([
    '<osm><node',
    '<osm><way></osm>',
    '<!DOCTYPE osm><osm/>',
    '<osm><node id="1" lat="30" lon="114"><tag k="name" v="&unknown;"/></node></osm>',
  ])('拒绝不完整或不支持的XML：%s', async (text) => {
    await expect(importOsmXml(bytes(text))).rejects.toThrow();
  });
  it('诊断明细有界，总计数不丢', async () => {
    const r = await importOsmXml(bytes(`<osm>${'<node id="x"/>'.repeat(150)}</osm>`, 8192));
    expect(r.diagnosticCount).toBe(300);
    expect(r.diagnostics).toHaveLength(100);
  });
});
