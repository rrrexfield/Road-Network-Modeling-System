import type { Layer } from '@deck.gl/core';
import type { SearchTrace } from '@gisalgo/shared';
import {
  buildSearchReplayFrames,
  frameForProgress,
  progressForFrame,
  type SearchReplayFrame,
} from './search-trace-model.js';
import type { SearchTraceGeometry } from './search-trace-geometry.js';
import { buildSearchReplayLayers } from './search-replay-layers.js';
import './search-replay-panel.css';

export interface SearchReplayInput {
  trace: SearchTrace;
  finalCoordinates: readonly [number, number][];
  geometry: SearchTraceGeometry;
}

export interface SearchReplayPanelHandle {
  element: HTMLElement;
  setTrace(input: SearchReplayInput): void;
  clear(): void;
  getLayers(): Layer[];
  dispose(): void;
}

export interface SearchReplayPanelOptions {
  onLayersChange: () => void;
  /** 用户点关闭按钮时通知宿主恢复选路卡的静态路径；程序性 clear 不触发。 */
  onDismiss?: () => void;
}

const SPEED_OPTIONS = [0.5, 1, 2, 4] as const;
const PLAYBACK_DURATION_MS = 12_000;
const VISUAL_INTERVAL_MS = 80;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function fmt(value: number): string {
  if (!Number.isFinite(value)) return '∞';
  return value >= 1000 ? value.toFixed(0) : value.toFixed(1);
}

/** A* 三态回放控制条：requestAnimationFrame 时间轴，支持暂停、倍速与拖动。 */
export function createSearchReplayPanel(
  options: SearchReplayPanelOptions,
): SearchReplayPanelHandle {
  const root = el('section', 'search-replay');
  root.hidden = true;
  const head = el('div', 'search-replay__head');
  const title = el('h2', 'search-replay__title', 'A* 搜索回放');
  const source = el('span', 'search-replay__source', '原图轨迹 · 按边回放');
  const close = el('button', 'search-replay__close', '×');
  close.type = 'button';
  close.title = '关闭回放';
  head.append(title, source, close);

  const controls = el('div', 'search-replay__controls');
  const play = el('button', 'search-replay__play', '播放');
  play.type = 'button';
  const speeds = el('div', 'search-replay__speeds');
  const speedMap = new Map<number, HTMLButtonElement>();
  for (const value of SPEED_OPTIONS) {
    const button = el('button', 'search-replay__speed', `${value}×`);
    button.type = 'button';
    button.addEventListener('click', () => {
      rate = value;
      syncControls();
    });
    speedMap.set(value, button);
    speeds.append(button);
  }
  controls.append(play, speeds);

  const timeline = document.createElement('input');
  timeline.type = 'range';
  timeline.className = 'search-replay__timeline';
  timeline.min = '0';
  timeline.max = '1000';
  timeline.step = '1';
  timeline.value = '0';
  timeline.setAttribute('aria-label', 'A* 回放进度');
  timeline.addEventListener('input', () => {
    const nextProgress = Number(timeline.value) / 1000;
    pause();
    progress = nextProgress;
    frameIndex = frameIndexForProgress(progress);
    updateView(true);
  });

  const legend = el('div', 'search-replay__legend');
  for (const [className, label] of [
    ['visited', '已扩展边'],
    ['frontier', 'Frontier 候选边'],
    ['current', '当前扩展边'],
    ['path', '最终路径'],
  ] as const) {
    const item = el('span', 'search-replay__legend-item');
    item.append(
      el('i', `search-replay__swatch search-replay__swatch--${className}`),
      document.createTextNode(label),
    );
    legend.append(item);
  }

  const stats = el('div', 'search-replay__stats');
  const progressText = el('span', 'search-replay__progress');
  const currentText = el('span', 'search-replay__current');
  const costText = el('span', 'search-replay__cost');
  stats.append(progressText, currentText, costText);
  root.append(head, controls, timeline, legend, stats);

  let trace: SearchTrace | null = null;
  let finalCoordinates: readonly [number, number][] = [];
  let geometry: SearchTraceGeometry | null = null;
  let frames: SearchReplayFrame[] = [];
  let frameIndex = 0;
  let progress = 0;
  let rate = 1;
  let playing = false;
  let rafId = 0;
  let lastTimestamp = 0;
  let lastVisualAt = 0;

  function frameIndexForProgress(value: number): number {
    return Math.max(0, Math.min(frames.length - 1, Math.round(value * (frames.length - 1))));
  }

  function syncControls(): void {
    play.textContent = playing ? '暂停' : '播放';
    play.setAttribute('aria-pressed', String(playing));
    for (const [value, button] of speedMap) {
      button.classList.toggle('is-active', value === rate);
      button.setAttribute('aria-pressed', String(value === rate));
    }
    timeline.value = String(Math.round(progress * 1000));
  }

  function updateView(emit: boolean): void {
    syncControls();
    if (trace === null) return;
    const frame = frameForProgress(frames, progress);
    const totalSampled = trace.steps.length;
    if (frame?.finalPathVisible) {
      progressText.textContent = '回放结束 · 最终路径';
      currentText.textContent = `共扩展 ${trace.expandedEdges.toLocaleString()} 条边`;
      costText.textContent = `耗时 ${trace.elapsedMs.toFixed(1)} ms`;
    } else if (frame?.step === null || frame?.step === undefined) {
      progressText.textContent = `已扩展 ${trace.expandedEdges.toLocaleString()} 条边`;
      currentText.textContent = 'Frontier 队列 0';
      costText.textContent = `耗时 ${trace.elapsedMs.toFixed(1)} ms`;
    } else {
      progressText.textContent = `已回放边 ${(frame.index + 1).toLocaleString()} / ${totalSampled.toLocaleString()} · 全程共扩展 ${trace.expandedEdges.toLocaleString()} 条`;
      const snapshot = frame.frontier;
      currentText.textContent =
        snapshot === null
          ? 'Frontier 队列 0'
          : `Frontier 队列 ${snapshot.queueSize.toLocaleString()} · 快照步 ${snapshot.step.toLocaleString()}`;
      costText.textContent = `g ${fmt(frame.step.g)} · h ${fmt(frame.step.h)} · f ${fmt(frame.step.f)}`;
    }
    if (emit) options.onLayersChange();
  }

  function stopLoop(): void {
    if (rafId !== 0) cancelAnimationFrame(rafId);
    rafId = 0;
    lastTimestamp = 0;
  }

  function pause(): void {
    playing = false;
    stopLoop();
    syncControls();
  }

  function tick(timestamp: number): void {
    if (!playing) return;
    if (lastTimestamp === 0) lastTimestamp = timestamp;
    const delta = Math.min(100, timestamp - lastTimestamp);
    lastTimestamp = timestamp;
    progress = Math.min(1, progress + (delta * rate) / PLAYBACK_DURATION_MS);
    if (progress >= 1) {
      playing = false;
      stopLoop();
      frameIndex = frames.length - 1;
      updateView(true);
      return;
    }
    const nextIndex = frameIndexForProgress(progress);
    if (nextIndex !== frameIndex && timestamp - lastVisualAt >= VISUAL_INTERVAL_MS) {
      frameIndex = nextIndex;
      lastVisualAt = timestamp;
      updateView(true);
    } else {
      syncControls();
    }
    rafId = requestAnimationFrame(tick);
  }

  function playPause(): void {
    if (trace === null) return;
    if (playing) {
      pause();
      return;
    }
    if (progress >= 1) progress = 0;
    frameIndex = frameIndexForProgress(progress);
    playing = true;
    lastTimestamp = 0;
    lastVisualAt = 0;
    updateView(true);
    rafId = requestAnimationFrame(tick);
  }

  function clear(): void {
    pause();
    root.hidden = true;
    trace = null;
    geometry = null;
    frames = [];
    finalCoordinates = [];
    progress = 0;
    frameIndex = 0;
    options.onLayersChange();
  }

  play.addEventListener('click', playPause);
  close.addEventListener('click', () => {
    options.onDismiss?.();
    clear();
  });

  return {
    element: root,
    setTrace(input): void {
      pause();
      trace = input.trace;
      finalCoordinates = input.finalCoordinates;
      geometry = input.geometry;
      frames = buildSearchReplayFrames(trace);
      progress = 0;
      frameIndex = 0;
      rate = 1;
      root.hidden = false;
      const sampledSteps =
        trace.steps.length < trace.expandedEdges
          ? `采样 ${trace.steps.length.toLocaleString()} / ${trace.expandedEdges.toLocaleString()} 步`
          : `${trace.steps.length.toLocaleString()} 步轨迹`;
      const sampledFrontier =
        trace.frontiers.length > 0 && trace.frontiers.length < trace.steps.length
          ? ` · frontier 采样 ${trace.frontiers.length.toLocaleString()} 次`
          : '';
      source.textContent = `${sampledSteps}${sampledFrontier}`;
      updateView(true);
    },
    clear,
    getLayers(): Layer[] {
      if (trace === null || geometry === null) return [];
      const frame = frameForProgress(frames, progress);
      if (frame === null) return [];
      return buildSearchReplayLayers({
        trace,
        finalCoordinates,
        geometry,
        frame,
      });
    },
    dispose(): void {
      pause();
      root.remove();
    },
  };
}

export { progressForFrame };
