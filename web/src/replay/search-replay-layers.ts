import type { Layer } from '@deck.gl/core';
import { LineLayer, PathLayer, ScatterplotLayer } from '@deck.gl/layers';
import type { SearchTrace, SearchTraceStep } from '@gisalgo/shared';
import type { SearchReplayFrame } from './search-trace-model.js';
import type { SearchTraceEdgeGeometry, SearchTraceGeometry } from './search-trace-geometry.js';

export interface SearchReplayRenderInput {
  trace: SearchTrace;
  finalCoordinates: readonly [number, number][];
  geometry: SearchTraceGeometry;
  frame: SearchReplayFrame;
}

const VISITED_EDGE: [number, number, number, number] = [79, 159, 231, 34];
const VISITED_POINT: [number, number, number, number] = [79, 159, 231, 105];
const FRONTIER_LINE: [number, number, number, number] = [225, 242, 255, 245];
const CURRENT_EDGE: [number, number, number, number] = [242, 198, 109, 235];
const CURRENT_POINT: [number, number, number, number] = [255, 244, 196, 255];
const PATH_HALO: [number, number, number, number] = [255, 255, 255, 210];
const PATH_COLOR: [number, number, number, number] = [242, 198, 109, 255];
const POINT_STROKE: [number, number, number, number] = [10, 14, 18, 210];

interface FrontierPoint {
  edgeId: number;
  f: number;
  position: [number, number];
}

function geometryOf(
  step: { edgeId: number },
  geometry: SearchTraceGeometry,
): SearchTraceEdgeGeometry | undefined {
  return geometry.edges.get(step.edgeId);
}

/** 三态图层：已访问扩散、frontier 边界、最终路径；输入均为采样轨迹。 */
export function buildSearchReplayLayers(input: SearchReplayRenderInput): Layer[] {
  const { trace, geometry, frame, finalCoordinates } = input;
  const layers: Layer[] = [];
  const visitedSteps = trace.steps.slice(0, frame.index + 1);
  const visitedEdges = visitedSteps.flatMap((step) => {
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
        getWidth: 1.5,
        widthUnits: 'pixels',
        pickable: false,
      }),
      new ScatterplotLayer<SearchTraceEdgeGeometry>({
        id: 'search-replay-visited-nodes',
        data: visitedEdges,
        getPosition: (edge) => edge.to,
        getFillColor: VISITED_POINT,
        getRadius: 2.3,
        radiusUnits: 'pixels',
        pickable: false,
      }),
    );
  }

  const frontierPoints: FrontierPoint[] = [];
  const seenFrontierEdges = new Set<number>();
  // frontier 是服务端按步保存的历史快照；即使该候选后来已被访问，也保留最近一次
  // 快照用于回放展示（面板会标明快照步数），否则早于当前步的候选会被全部滤空。
  for (const entry of frame.frontier?.top ?? []) {
    if (seenFrontierEdges.has(entry.edgeId)) continue;
    const edge = geometryOf(entry, geometry);
    if (edge === undefined) continue;
    seenFrontierEdges.add(entry.edgeId);
    frontierPoints.push({ ...entry, position: edge.to });
  }
  if (frontierPoints.length > 0) {
    layers.push(
      new ScatterplotLayer<FrontierPoint>({
        id: 'search-replay-frontier',
        data: frontierPoints,
        getPosition: (entry) => entry.position,
        getFillColor: [164, 216, 255, 38],
        getLineColor: FRONTIER_LINE,
        getRadius: 4.5,
        radiusUnits: 'pixels',
        lineWidthMinPixels: 2,
        stroked: true,
        pickable: false,
      }),
    );
  }

  const currentEdge = frame.step === null ? undefined : geometryOf(frame.step, geometry);
  if (currentEdge !== undefined) {
    const currentData: SearchTraceStep[] = frame.step === null ? [] : [frame.step];
    layers.push(
      new LineLayer<SearchTraceEdgeGeometry>({
        id: 'search-replay-current-edge',
        data: [currentEdge],
        getSourcePosition: (edge) => edge.from,
        getTargetPosition: (edge) => edge.to,
        getColor: CURRENT_EDGE,
        getWidth: 4,
        widthUnits: 'pixels',
        pickable: false,
      }),
      new ScatterplotLayer<SearchTraceStep>({
        id: 'search-replay-current-node',
        data: currentData,
        getPosition: () => currentEdge.to,
        getFillColor: CURRENT_POINT,
        getLineColor: POINT_STROKE,
        getRadius: 5,
        radiusUnits: 'pixels',
        lineWidthMinPixels: 1.5,
        stroked: true,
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
        capRounded: true,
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
        capRounded: true,
        jointRounded: true,
        pickable: false,
      }),
    );
  }
  return layers;
}
