import { LineLayer } from '@deck.gl/layers';
import { describe, expect, it } from 'vitest';
import type { SearchTrace } from '@gisalgo/shared';
import { buildSearchReplayLayers } from './search-replay-layers.js';
import { buildSearchReplayFrames } from './search-trace-model.js';
import type { SearchTraceGeometry } from './search-trace-geometry.js';

const trace: SearchTrace = {
  steps: [
    { step: 1, edgeId: 10, nodeId: 2, g: 1, h: 2, f: 3 },
    { step: 2, edgeId: 11, nodeId: 3, g: 2, h: 1, f: 3 },
  ],
  frontiers: [{ step: 1, queueSize: 3, top: [{ edgeId: 12, f: 4 }] }],
  finalPath: { distance: 3, nodeIds: [1, 2, 3], edgeIds: [10, 11] },
  expandedEdges: 2,
  poppedEntries: 3,
  elapsedMs: 1.2,
};

const geometry: SearchTraceGeometry = {
  edges: new Map([
    [10, { id: 10, wayId: 1, from: [0, 0], to: [1, 0] }],
    [11, { id: 11, wayId: 1, from: [1, 0], to: [2, 0] }],
    [12, { id: 12, wayId: 2, from: [0, 0], to: [0, 1] }],
  ]),
};

describe('A* 按边回放图层', () => {
  it('已扩展边与 Frontier 均以线段呈现，不再绘制访问节点圆点', () => {
    const frames = buildSearchReplayFrames(trace);
    const layers = buildSearchReplayLayers({
      trace,
      finalCoordinates: [
        [0, 0],
        [1, 0],
        [2, 0],
      ],
      geometry,
      frame: frames[0]!,
    });
    const ids = layers.map((l) => l.id);
    expect(ids).not.toContain('search-replay-visited-nodes');
    expect(ids).not.toContain('search-replay-current-node');

    const visited = layers.find((l) => l.id === 'search-replay-visited-edges');
    const frontier = layers.find((l) => l.id === 'search-replay-frontier');
    const current = layers.find((l) => l.id === 'search-replay-current-edge');
    expect(visited).toBeInstanceOf(LineLayer);
    expect(frontier).toBeInstanceOf(LineLayer);
    expect(current).toBeInstanceOf(LineLayer);

    // 已扩展边透明度显著可见（不再是原 34/255 几乎看不见）
    const visitedColor = (visited as LineLayer).props.getColor as [number, number, number, number];
    expect(visitedColor[3]).toBeGreaterThan(100);

    const frontierData = (frontier as LineLayer).props.data as Array<{ edgeId: number }>;
    expect(frontierData.map((d) => d.edgeId)).toEqual([12]);
  });
});
