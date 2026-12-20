import { describe, expect, it } from 'vitest';
import {
  formatImportDiagnostic,
  formatNetworkGeneration,
  parseNodeForm,
  parseNodeIds,
  parseSafeInteger,
  parseWayForm,
} from './network-edit-model.js';

describe('路网编辑表单模型', () => {
  it('校验节点 ID、经纬度并构造请求体', () => {
    expect(parseSafeInteger('900001')).toBe(900001);
    expect(parseSafeInteger('1.5')).toBeNull();
    expect(parseSafeInteger('abc')).toBeNull();
    expect(parseNodeForm({ id: '900001', lon: '114.305', lat: '30.593' })).toEqual({
      ok: true,
      value: { nodeId: 900001, payload: { lon: 114.305, lat: 30.593 } },
    });
    expect(parseNodeForm({ id: '900001', lon: '181', lat: '30' })).toEqual({
      ok: false,
      message: '经度需在 -180 到 180 之间',
    });
    expect(parseNodeForm({ id: '', lon: '114', lat: '30' }).ok).toBe(false);
  });

  it('解析道路节点序列与道路请求体', () => {
    expect(parseNodeIds('900001, 900002，900003')).toEqual([900001, 900002, 900003]);
    expect(parseNodeIds('900001\n900002')).toEqual([900001, 900002]);
    expect(parseNodeIds('900001')).toBeNull();
    expect(parseNodeIds('900001, abc')).toBeNull();

    expect(
      parseWayForm({
        id: '900001',
        highway: 'residential',
        name: ' 测试道路 ',
        nds: '900001,900002',
      }),
    ).toEqual({
      ok: true,
      value: {
        wayId: 900001,
        payload: { highway: 'residential', name: '测试道路', nds: [900001, 900002] },
      },
    });
    expect(parseWayForm({ id: 'x', highway: 'primary', name: '', nds: '1,2' })).toMatchObject({
      ok: false,
    });
  });

  it('格式化版本摘要与导入诊断', () => {
    expect(
      formatNetworkGeneration({
        generation: 2,
        nodeCount: 10,
        edgeCount: 20,
        wayCount: 3,
      }),
    ).toBe('第 2 版 · 10 节点 · 20 边 · 3 道路');
    expect(
      formatImportDiagnostic({
        code: 'missing-node',
        elementType: 'way',
        elementId: 42,
        message: '引用节点缺失',
      }),
    ).toBe('missing-node · way 42 · 引用节点缺失');
  });
});
