import { describe, expect, it } from 'vitest';
import type { RoadFeature } from '@gisalgo/shared';
import { buildSearchTraceGeometry, neededTraceEdgeIds } from './search-trace-geometry.js';

function feature(
  id: number,
  coords: [number, number][],
  tags: Record<string, string> = {},
): RoadFeature {
  return {
    type: 'Feature',
    geometry: { type: 'LineString', coordinates: coords },
    properties: { id, highway: 'residential', tags },
  };
}

describe('A* 基础原图几何映射', () => {
  it('按 Way 顺序和方向生成连续有向 edgeId', () => {
    const features = [
      feature(
        100,
        [
          [0, 0],
          [1, 0],
          [2, 0],
        ],
        { oneway: 'yes' },
      ), // 0,1 正向
      feature(
        200,
        [
          [2, 0],
          [3, 0],
        ],
        { oneway: 'no' },
      ), // 2 正向，3 反向
      feature(
        300,
        [
          [3, 0],
          [4, 0],
        ],
        { oneway: '-1' },
      ), // 4 反向
    ];
    const geometry = buildSearchTraceGeometry(features);
    expect([...geometry.edges.keys()]).toEqual([0, 1, 2, 3, 4]);
    expect(geometry.edges.get(0)).toMatchObject({ wayId: 100, from: [0, 0], to: [1, 0] });
    expect(geometry.edges.get(3)).toMatchObject({ wayId: 200, from: [3, 0], to: [2, 0] });
    expect(geometry.edges.get(4)).toMatchObject({ wayId: 300, from: [4, 0], to: [3, 0] });
  });

  it('只为轨迹需要的 edgeId 保存对象，但编号仍保持一致', () => {
    const features = [
      feature(
        100,
        [
          [0, 0],
          [1, 0],
        ],
        { oneway: 'no' },
      ),
      feature(
        200,
        [
          [1, 0],
          [2, 0],
        ],
        { oneway: 'yes' },
      ),
    ];
    const needed = neededTraceEdgeIds([{ edgeId: 2 }], [{ top: [{ edgeId: 1 }] }]);
    const geometry = buildSearchTraceGeometry(features, needed);
    expect([...geometry.edges.keys()].sort()).toEqual([1, 2]);
    expect(geometry.edges.get(2)?.wayId).toBe(200);
  });

  it('conditions/motorway_link 等不支持方向不占 edgeId', () => {
    const features = [
      feature(
        100,
        [
          [0, 0],
          [1, 0],
        ],
        { 'oneway:conditional': 'yes @ 08:00' },
      ),
      {
        ...feature(200, [
          [1, 0],
          [2, 0],
        ]),
        properties: { id: 200, highway: 'motorway_link', tags: {} },
      },
      feature(
        300,
        [
          [2, 0],
          [3, 0],
        ],
        { oneway: 'yes' },
      ),
    ];
    const geometry = buildSearchTraceGeometry(features);
    expect([...geometry.edges.keys()]).toEqual([0]);
    expect(geometry.edges.get(0)?.wayId).toBe(300);
  });
});
