import type { RoadFeature } from '@gisalgo/shared';

export interface SearchTraceEdgeGeometry {
  id: number;
  wayId: number;
  from: [number, number];
  to: [number, number];
}

export interface SearchTraceGeometry {
  /** 基础原图 edgeId → 该有向边两端坐标。 */
  edges: ReadonlyMap<number, SearchTraceEdgeGeometry>;
}

type RoadDirection = 'forward' | 'reverse' | 'both' | 'unsupported';

/** 与 server/src/topology/direction.ts 的基础方向规则保持一致。 */
function baseRoadDirection(feature: RoadFeature): RoadDirection {
  const tags: Record<string, string> = {
    ...feature.properties.tags,
    highway: feature.properties.highway,
  };
  if (tags['oneway:conditional'] !== undefined) return 'unsupported';
  const oneway = tags.oneway;
  if (oneway !== undefined) {
    if (oneway === 'yes' || oneway === 'true' || oneway === '1') return 'forward';
    if (oneway === '-1') return 'reverse';
    if (oneway === 'no' || oneway === 'false' || oneway === '0') return 'both';
    return 'unsupported';
  }
  if (tags.highway === 'motorway' || tags.junction === 'roundabout') return 'forward';
  if (tags.highway === 'motorway_link') return 'unsupported';
  return 'both';
}

/**
 * 按 /api/network 原始 Way 顺序重建基础图有向 edgeId 几何。
 * 该顺序已与武汉基础图 1,194,218 条边逐项校验一致。
 */
export function buildSearchTraceGeometry(
  features: readonly RoadFeature[],
  neededEdgeIds?: ReadonlySet<number>,
): SearchTraceGeometry {
  const edges = new Map<number, SearchTraceEdgeGeometry>();
  let edgeId = 0;
  for (const feature of features) {
    const direction = baseRoadDirection(feature);
    if (direction === 'unsupported') continue;
    const coordinates = feature.geometry.coordinates;
    for (let index = 0; index + 1 < coordinates.length; index += 1) {
      const a = coordinates[index]!;
      const b = coordinates[index + 1]!;
      if (direction !== 'reverse') {
        if (neededEdgeIds === undefined || neededEdgeIds.has(edgeId)) {
          edges.set(edgeId, {
            id: edgeId,
            wayId: feature.properties.id,
            from: [a[0], a[1]],
            to: [b[0], b[1]],
          });
        }
        edgeId += 1;
      }
      if (direction !== 'forward') {
        if (neededEdgeIds === undefined || neededEdgeIds.has(edgeId)) {
          edges.set(edgeId, {
            id: edgeId,
            wayId: feature.properties.id,
            from: [b[0], b[1]],
            to: [a[0], a[1]],
          });
        }
        edgeId += 1;
      }
    }
  }
  return { edges };
}

export function neededTraceEdgeIds(
  steps: readonly { edgeId: number }[],
  frontiers: readonly { top: readonly { edgeId: number }[] }[],
): Set<number> {
  const ids = new Set<number>();
  for (const step of steps) ids.add(step.edgeId);
  for (const frontier of frontiers) for (const entry of frontier.top) ids.add(entry.edgeId);
  return ids;
}
