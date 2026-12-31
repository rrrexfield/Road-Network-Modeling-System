import type { RoadFeature, RoadFeatureCollection, WayProperties } from '@gisalgo/shared';
import type { LoadedWay } from '../io/index.js';
import type { TopologyResult } from '../topology/index.js';

/**
 * 生成指定模态的道路 GeoJSON 要素（纯函数，主线程与后台 worker 共用）。
 *
 * 只保留真正参与该模态有向图（准入通过且至少贡献一条有向边）的道路；
 * 方向未支持的道路虽不产生边，但不在结果中出现，避免渲染出误导的可通行道路。
 */
export function buildModalRoadFeatures(
  ways: readonly LoadedWay[],
  nodes: ReadonlyMap<number, readonly [number, number]>,
  topology: TopologyResult,
): RoadFeatureCollection {
  const edgedWayIds = new Set<number>();
  for (const edge of topology.edges) edgedWayIds.add(edge.wayId);
  const features: RoadFeature[] = [];
  for (const way of ways) {
    if (!topology.ways.has(way.id) || !edgedWayIds.has(way.id)) continue;
    const coordinates: [number, number][] = [];
    for (const nodeId of way.nds) {
      const point = nodes.get(nodeId);
      if (point === undefined) continue;
      coordinates.push([point[1], point[0]]);
    }
    if (coordinates.length < 2) continue;
    const properties: WayProperties = { id: way.id, highway: way.highway, tags: way.tags };
    if (way.name !== undefined) properties.name = way.name;
    features.push({
      type: 'Feature',
      geometry: { type: 'LineString', coordinates },
      properties,
    });
  }
  return { type: 'FeatureCollection', features };
}
