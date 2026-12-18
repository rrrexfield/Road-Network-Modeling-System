import { describe, expect, it } from 'vitest';
import type { RoadFeature } from '@gisalgo/shared';
import {
  buildRoadRenderModel,
  queryRoadViewport,
  roadLodForZoom,
  unwrapRoadFeature,
} from './road-lod.js';

function feature(
  id: number,
  coordinates: [number, number][],
  highway = 'residential',
): RoadFeature {
  return {
    type: 'Feature',
    geometry: { type: 'LineString', coordinates },
    properties: { id, highway, tags: { highway } },
  };
}

describe('路网视口裁剪与度-2 链 LOD', () => {
  it('按缩放级别选择 full / medium / coarse', () => {
    expect(roadLodForZoom(10)).toBe('coarse');
    expect(roadLodForZoom(11.49)).toBe('coarse');
    expect(roadLodForZoom(11.5)).toBe('medium');
    expect(roadLodForZoom(13.5)).toBe('full');
  });

  it('coarse 压缩普通折点但保留共享 Way 端点，medium 保留更大弯曲', () => {
    const way1 = feature(1, [
      [114, 30],
      [114.0005, 30.0001],
      [114.001, 30],
      [114.0015, 30.0001],
      [114.002, 30],
    ]);
    const way2 = feature(2, [
      [114.001, 30],
      [114.002, 30.1],
    ]);
    const model = buildRoadRenderModel([way1, way2]);
    const first = model.items.find((item) => item.feature.properties.id === 1)!;

    expect(first.paths.medium).toHaveLength(5);
    expect(first.paths.coarse.map(([lon, lat]) => [lon, lat])).toEqual([
      [114, 30],
      [114.001, 30],
      [114.002, 30],
    ]);
    expect(first.vertexCounts.coarse).toBeLessThan(first.vertexCounts.full);
  });

  it('只返回与缓冲视口相交的 Way，并统计实际提交的顶点数', () => {
    const near = feature(1, [
      [114, 30],
      [114.001, 30.0001],
      [114.002, 30],
    ]);
    const far = feature(2, [
      [115, 31],
      [115.01, 31.01],
    ]);
    const model = buildRoadRenderModel([near, far]);
    const view = queryRoadViewport(
      model,
      { minLon: 113.99, minLat: 29.99, maxLon: 114.01, maxLat: 30.01 },
      11,
      { bufferRatio: 0.1 },
    );

    expect(view.lod).toBe('coarse');
    expect(view.items.map((item) => item.feature.properties.id)).toEqual([1]);
    expect(view.visibleWayCount).toBe(1);
    expect(view.renderedVertexCount).toBe(view.items[0]!.vertexCounts.coarse);
    expect(view.renderedVertexCount).toBeLessThan(model.totalVertexCount);
  });

  it('空路网与空视口安全返回零结果', () => {
    const empty = buildRoadRenderModel([]);
    expect(empty.bounds).toBeNull();
    const view = queryRoadViewport(empty, { minLon: 0, minLat: 0, maxLon: 1, maxLat: 1 }, 12);
    expect(view.items).toEqual([]);
    expect(view.renderedVertexCount).toBe(0);
  });

  it('拾取结果可还原原始 RoadFeature', () => {
    const original = feature(1, [
      [114, 30],
      [114.01, 30],
    ]);
    const item = buildRoadRenderModel([original]).items[0]!;
    expect(unwrapRoadFeature(item)).toBe(original);
    expect(unwrapRoadFeature(original)).toBe(original);
    expect(unwrapRoadFeature(null)).toBeNull();
  });
});
