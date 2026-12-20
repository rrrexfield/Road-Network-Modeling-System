import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NetworkGenerationInfo, NetworkImportResponse } from '@gisalgo/shared';
import {
  deleteNode,
  deleteWay,
  exportNetwork,
  importNetwork,
  upsertNode,
  upsertWay,
} from './network-edit-api.js';

const editResponse: NetworkGenerationInfo = {
  generation: 3,
  nodeCount: 10,
  edgeCount: 20,
  wayCount: 5,
};

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('路网编辑与导入导出 API', () => {
  it('节点/道路 PUT、DELETE 使用约定方法与路径', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(editResponse));
    vi.stubGlobal('fetch', fetchMock);

    expect(await upsertNode(900001, { lon: 114.3, lat: 30.5 })).toEqual({
      ok: true,
      data: editResponse,
    });
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      '/api/network/nodes/900001',
      expect.objectContaining({ method: 'PUT', body: JSON.stringify({ lon: 114.3, lat: 30.5 }) }),
    );

    await deleteNode(900001);
    expect(fetchMock).toHaveBeenNthCalledWith(2, '/api/network/nodes/900001', { method: 'DELETE' });

    await upsertWay(900001, { highway: 'residential', nds: [1, 2] });
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      '/api/network/ways/900001',
      expect.objectContaining({ method: 'PUT' }),
    );
    await deleteWay(900001);
    expect(fetchMock).toHaveBeenNthCalledWith(4, '/api/network/ways/900001', { method: 'DELETE' });
  });

  it('透传服务端错误信封（含 409 引用限制）', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          jsonResponse(
            { error: { message: '节点 900001 仍被道路引用: 900002；请先修改或删除这些道路' } },
            409,
          ),
        ),
    );
    expect(await deleteNode(900001)).toEqual({
      ok: false,
      status: 409,
      message: '节点 900001 仍被道路引用: 900002；请先修改或删除这些道路',
    });
  });

  it('按格式上传 OSM/GeoJSON/自定义文件', async () => {
    const importResult: NetworkImportResponse = {
      ...editResponse,
      format: 'geojson',
      diagnosticCount: 1,
      diagnostics: [{ code: 'missing-node', featureIndex: 0 }],
    };
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(importResult));
    vi.stubGlobal('fetch', fetchMock);
    const file = new File(['{"type":"FeatureCollection"}'], 'map.geojson', {
      type: 'application/geo+json',
    });
    if (typeof file.text !== 'function') {
      Object.defineProperty(file, 'text', { value: async () => '{"type":"FeatureCollection"}' });
    }

    expect(await importNetwork('geojson', file)).toEqual({ ok: true, data: importResult });
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/import/geojson',
      expect.objectContaining({ method: 'POST', headers: { 'Content-Type': 'application/json' } }),
    );

    const osm = new File(['<osm></osm>'], 'wuhan.osm', { type: 'application/xml' });
    await importNetwork('osm', osm);
    expect(fetchMock).toHaveBeenLastCalledWith(
      '/api/import/osm',
      expect.objectContaining({ body: osm, headers: { 'Content-Type': 'application/xml' } }),
    );
  });

  it('导出请求带格式/拓扑参数并读取 generation 响应头', async () => {
    const blob = new Blob(['{}'], { type: 'application/geo+json' });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        blob: async () => blob,
        headers: new Headers({ 'X-Network-Generation': '7' }),
      } as unknown as Response),
    );
    const result = await exportNetwork('geojson', true);
    expect(result).toEqual({
      ok: true,
      data: { blob, filename: 'gisalgo-network.geojson', generation: '7' },
    });
    expect(fetch).toHaveBeenCalledWith('/api/export?format=geojson&includeTopology=1');
  });
});
