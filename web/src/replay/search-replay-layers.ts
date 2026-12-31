import type { Layer } from '@deck.gl/core';
import { LineLayer, PathLayer } from '@deck.gl/layers';
import type { SearchTrace } from '@gisalgo/shared';
import type { SearchReplayFrame } from './search-trace-model.js';
import type { SearchTraceEdgeGeometry, SearchTraceGeometry } from './search-trace-geometry.js';

export interface SearchReplayRenderInput {
  trace: SearchTrace;
  finalCoordinates: readonly [number, number][];
  geometry: SearchTraceGeometry;
  frame: SearchReplayFrame;
}

// 按边展示：已扩展边用可读蓝色线段，Frontier 用青色亮线光晕，当前扩展边用金色粗线。
const VISITED_EDGE: [number, number, number, number] = [66, 152, 245, 128];
const FRONTIER_GLOW: [number, number, number, number] = [64, 214, 255, 48];
const FRONTIER_EDGE: [number, number, number, number] = [88, 224, 255, 235];
const CURRENT_HALO: [number, number, number, number] = [255, 140, 48, 70];
const CURRENT_EDGE: [number, number, number, number] = [255, 140, 48, 255];
const CURRENT_TIP: [number, number, number, number] = [255, 232, 190, 255];
const PATH_HALO: [number, number, number, number] = [255, 255, 255, 210];
const PATH_COLOR: [number, number, number, number] = [242, 198, 109, 255];

interface FrontierEdge {
  edgeId: number;
  f: number;
  from: [number, number];
  to: [number, number];
}

interface CurrentSegment {
  from: [number, number];
  to: [number, number];
}

function geometryOf(
  entry: { edgeId: number },
  geometry: SearchTraceGeometry,
): SearchTraceEdgeGeometry | undefined {
  return geometry.edges.get(entry.edgeId);
}

/** 取当前边末端 32% 作为推进方向提示亮段（宽度单位像素，任意缩放级别均可见）。 */
function leadingSegment(edge: SearchTraceEdgeGeometry): CurrentSegment {
  const ratio = 0.68;
  return {
    from: [
      edge.from[0] + (edge.to[0] - edge.from[0]) * ratio,
      edge.from[1] + (edge.to[1] - edge.from[1]) * ratio,
    ],
    to: [edge.to[0], edge.to[1]],
  };
}

/**
 * A* 按边三态回放图层：
 * 1. `visitedEdges`：截至当前帧已扩展（结算）的入边线段；
 * 2. `frontier.top`：当前 frontier 快照中最低 f 的候选边线段（非节点圆点）；
 * 3. `currentEdge`：本帧正在结算的有向边（末端亮段指向扩展方向）；
 * 4. 最后一帧叠加最终路径。
 */
export function buildSearchReplayLayers(input: SearchReplayRenderInput): Layer[] {
  const { trace, geometry, frame, finalCoordinates } = input;
  const layers: Layer[] = [];
  const visitedEdges = trace.steps.slice(0, frame.index + 1).flatMap((step) => {
    const edge = geometryOf(step, geometry);
    return edge === undefined ? [] : [edge];
  });

  if (visitedEdges.length > 0) {
    layers.push(
      new LineLayer<SearchTraceEdgeGeometry>({
        id: 'search-replay-visited-edges',
        data: visitedEdges,
        getSourcePosition: (edge) => edge.from,
        getTargetPosition: (edge) => edge.to,
        getColor: VISITED_EDGE,
        getWidth: 2.4,
        widthUnits: 'pixels',
        pickable: false,
      }),
    );
  }

  const frontierEdges: FrontierEdge[] = [];
  const seenFrontierEdges = new Set<number>();
  // frontier 是服务端按步保存的历史快照；即使该候选后来已被访问，也保留最近一次
  // 快照用于回放展示（面板会标明快照步数），否则早于当前步的候选会被全部滤空。
  for (const entry of frame.frontier?.top ?? []) {
    if (seenFrontierEdges.has(entry.edgeId)) continue;
    const edge = geometryOf(entry, geometry);
    if (edge === undefined) continue;
    seenFrontierEdges.add(entry.edgeId);
    frontierEdges.push({ edgeId: entry.edgeId, f: entry.f, from: edge.from, to: edge.to });
  }
  if (frontierEdges.length > 0) {
    layers.push(
      new LineLayer<FrontierEdge>({
        id: 'search-replay-frontier-glow',
        data: frontierEdges,
        getSourcePosition: (edge) => edge.from,
        getTargetPosition: (edge) => edge.to,
        getColor: FRONTIER_GLOW,
        getWidth: 9,
        widthUnits: 'pixels',
        pickable: false,
      }),
      new LineLayer<FrontierEdge>({
        id: 'search-replay-frontier',
        data: frontierEdges,
        getSourcePosition: (edge) => edge.from,
        getTargetPosition: (edge) => edge.to,
        getColor: FRONTIER_EDGE,
        getWidth: 3.4,
        widthUnits: 'pixels',
        pickable: false,
      }),
    );
  }

  const currentEdge = frame.step === null ? undefined : geometryOf(frame.step, geometry);
  if (currentEdge !== undefined) {
    const currentData: CurrentSegment[] = [{ from: currentEdge.from, to: currentEdge.to }];
    layers.push(
      new LineLayer<CurrentSegment>({
        id: 'search-replay-current-halo',
        data: currentData,
        getSourcePosition: (edge) => edge.from,
        getTargetPosition: (edge) => edge.to,
        getColor: CURRENT_HALO,
        getWidth: 13,
        widthUnits: 'pixels',
        pickable: false,
      }),
      new LineLayer<CurrentSegment>({
        id: 'search-replay-current-edge',
        data: currentData,
        getSourcePosition: (edge) => edge.from,
        getTargetPosition: (edge) => edge.to,
        getColor: CURRENT_EDGE,
        getWidth: 5.5,
        widthUnits: 'pixels',
        pickable: false,
      }),
      new LineLayer<CurrentSegment>({
        id: 'search-replay-current-tip',
        data: [leadingSegment(currentEdge)],
        getSourcePosition: (edge) => edge.from,
        getTargetPosition: (edge) => edge.to,
        getColor: CURRENT_TIP,
        getWidth: 5.5,
        widthUnits: 'pixels',
        pickable: false,
      }),
    );
  }

  if (frame.finalPathVisible && finalCoordinates.length > 1) {
    const path = finalCoordinates.map(([lon, lat]) => [lon, lat]);
    layers.push(
      new PathLayer<[number, number][]>({
        id: 'search-replay-final-halo',
        data: [path],
        getPath: (item) => item,
        getColor: PATH_HALO,
        getWidth: 8,
        widthUnits: 'pixels',
        jointRounded: true,
        pickable: false,
      }),
      new PathLayer<[number, number][]>({
        id: 'search-replay-final-path',
        data: [path],
        getPath: (item) => item,
        getColor: PATH_COLOR,
        getWidth: 4.5,
        widthUnits: 'pixels',
        jointRounded: true,
        pickable: false,
      }),
    );
  }
  return layers;
}
