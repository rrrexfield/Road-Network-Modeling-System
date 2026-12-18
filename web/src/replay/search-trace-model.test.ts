import { describe, expect, it } from 'vitest';
import type { SearchTrace } from '@gisalgo/shared';
import {
  buildSearchReplayFrames,
  frameForProgress,
  progressForFrame,
} from './search-trace-model.js';

const trace: SearchTrace = {
  steps: [
    { step: 1, edgeId: 10, nodeId: 1, g: 1, h: 5, f: 6 },
    { step: 3, edgeId: 11, nodeId: 2, g: 2, h: 4, f: 6 },
    { step: 5, edgeId: 12, nodeId: 3, g: 3, h: 0, f: 3 },
  ],
  frontiers: [
    { step: 1, queueSize: 3, top: [{ edgeId: 11, f: 6 }] },
    { step: 4, queueSize: 2, top: [{ edgeId: 12, f: 3 }] },
  ],
  finalPath: { distance: 3, nodeIds: [0, 1, 2, 3], edgeIds: [9, 10, 12] },
  expandedEdges: 8,
  poppedEntries: 8,
  elapsedMs: 12,
};

describe('A* 回放帧模型', () => {
  it('每帧沿用最近一次 frontier 快照并仅在末帧显示最终路径', () => {
    const frames = buildSearchReplayFrames(trace);
    expect(frames).toHaveLength(3);
    expect(frames[0]!.frontier?.step).toBe(1);
    expect(frames[1]!.frontier?.step).toBe(1);
    expect(frames[2]!.frontier?.step).toBe(4);
    expect(frames.map((frame) => frame.finalPathVisible)).toEqual([false, false, true]);
  });

  it('进度与帧索引可双向映射并裁剪越界', () => {
    expect(progressForFrame(0, 3)).toBe(0);
    expect(progressForFrame(2, 3)).toBe(1);
    expect(frameForProgress(buildSearchReplayFrames(trace), -1)?.index).toBe(0);
    expect(frameForProgress(buildSearchReplayFrames(trace), 2)?.index).toBe(2);
  });

  it('空 steps 仍生成可展示最终路径的帧', () => {
    const frames = buildSearchReplayFrames({ ...trace, steps: [], frontiers: [] });
    expect(frames).toHaveLength(1);
    expect(frames[0]!.finalPathVisible).toBe(true);
  });
});
