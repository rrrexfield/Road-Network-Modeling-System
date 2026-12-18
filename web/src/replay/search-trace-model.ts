import type { SearchTrace, SearchTraceFrontierSnapshot, SearchTraceStep } from '@gisalgo/shared';

export interface SearchReplayFrame {
  index: number;
  step: SearchTraceStep | null;
  frontier: SearchTraceFrontierSnapshot | null;
  finalPathVisible: boolean;
}

/** 将已采样的 SearchTrace 转成离散回放帧；frontier 沿用最近一次快照。 */
export function buildSearchReplayFrames(trace: SearchTrace): SearchReplayFrame[] {
  if (trace.steps.length === 0) {
    return [
      {
        index: 0,
        step: null,
        frontier: trace.frontiers.at(-1) ?? null,
        finalPathVisible: trace.finalPath.nodeIds.length > 0,
      },
    ];
  }
  const frames: SearchReplayFrame[] = [];
  let frontierIndex = -1;
  for (let index = 0; index < trace.steps.length; index += 1) {
    const step = trace.steps[index]!;
    while (
      frontierIndex + 1 < trace.frontiers.length &&
      trace.frontiers[frontierIndex + 1]!.step <= step.step
    ) {
      frontierIndex += 1;
    }
    frames.push({
      index,
      step,
      frontier: frontierIndex >= 0 ? trace.frontiers[frontierIndex]! : null,
      finalPathVisible: index === trace.steps.length - 1,
    });
  }
  return frames;
}

export function frameForProgress(
  frames: readonly SearchReplayFrame[],
  progress: number,
): SearchReplayFrame | null {
  if (frames.length === 0) return null;
  const clamped = Math.max(0, Math.min(1, progress));
  return frames[Math.round(clamped * (frames.length - 1))] ?? null;
}

export function progressForFrame(frameIndex: number, frameCount: number): number {
  if (frameCount <= 1) return 0;
  return Math.max(0, Math.min(1, frameIndex / (frameCount - 1)));
}
