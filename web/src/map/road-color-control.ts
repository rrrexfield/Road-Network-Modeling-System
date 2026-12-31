import type { RoadColorLegendItem, RoadColorMode } from './road-color-model.js';
import { legendForRoadColorMode } from './road-color-model.js';
import { formatTrafficHour, trafficPeriodLabel } from './traffic-model.js';
import './road-color-control.css';

export interface RoadColorControlOptions {
  initialMode?: RoadColorMode;
  initialTrafficHour?: number;
  trafficSlotMinutes?: number;
  onChange?: (mode: RoadColorMode) => void;
  onTrafficHourChange?: (hour: number, playing: boolean) => void;
}

export type TrafficStatus = 'loading' | 'ready' | 'unavailable';

export interface RoadColorControlHandle {
  element: HTMLElement;
  getMode(): RoadColorMode;
  setMode(mode: RoadColorMode): void;
  setTrafficHour(hour: number, active?: boolean): void;
  /** 同步权重面板的「拥堵时间槽」开关，关闭时提示当前按基线 1× 着色。 */
  setCongestionEnabled(enabled: boolean): void;
  setTrafficStatus(status: TrafficStatus, slotMinutes?: number): void;
  dispose(): void;
}

const MODE_OPTIONS: readonly { mode: RoadColorMode; label: string }[] = [
  { mode: 'highway', label: '按等级' },
  { mode: 'speed', label: '按车速' },
  { mode: 'congestion', label: '按拥堵' },
];
const SPEED_OPTIONS = [0.5, 1, 2, 4] as const;
const PLAYBACK_DAY_MS = 24_000;

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function renderLegend(host: HTMLElement, items: readonly RoadColorLegendItem[]): void {
  host.replaceChildren(
    ...items.map((item) => {
      const row = element('span', 'road-color-control__legend-item');
      const swatch = element('i', 'road-color-control__swatch');
      const [red, green, blue, alpha] = item.color;
      const alphaText = typeof alpha === 'number' ? (Math.max(0, Math.min(255, alpha)) / 255).toFixed(3) : '1';
      swatch.style.backgroundColor = `rgba(${red} ${green} ${blue} / ${alphaText})`;
      row.append(swatch, element('span', 'road-color-control__legend-label', item.label));
      return row;
    }),
  );
  host.hidden = items.length === 0;
}

export function createRoadColorControl(
  options: RoadColorControlOptions = {},
): RoadColorControlHandle {
  let mode = options.initialMode ?? 'highway';
  let trafficStatus: TrafficStatus = 'loading';
  let slotMinutes = options.trafficSlotMinutes ?? 30;
  let hour = Math.min(24, Math.max(0, options.initialTrafficHour ?? 8.5));
  let playhead = hour;
  let trafficActive = false;
  let congestionEnabled = true;
  let rate = 1;
  let playing = false;
  let rafId = 0;
  let lastTimestamp: number | null = null;

  const root = element('section', 'road-color-control');
  const title = element('h2', 'road-color-control__title', '路网着色');
  const buttons = element('div', 'road-color-control__buttons');
  const legendSection = element('div', 'road-color-control__legend-section');
  const legendTitle = element('span', 'road-color-control__legend-title', '图例');
  const legend = element('div', 'road-color-control__legend');
  const note = element('p', 'road-color-control__note');
  const buttonMap = new Map<RoadColorMode, HTMLButtonElement>();

  for (const option of MODE_OPTIONS) {
    const button = element('button', 'road-color-control__button', option.label);
    button.type = 'button';
    button.addEventListener('click', () => {
      if (mode === option.mode) return;
      mode = option.mode;
      if (mode !== 'congestion' && playing) pause(true);
      sync();
      options.onChange?.(mode);
    });
    buttonMap.set(option.mode, button);
    buttons.append(button);
  }

  const playback = element('div', 'road-color-control__playback');
  const playbackHead = element('div', 'road-color-control__playback-head');
  const playbackTitle = element('span', 'road-color-control__playback-title', '时段回放');
  const timeValue = element('span', 'road-color-control__time');
  const playButton = element(
    'button',
    'road-color-control__button road-color-control__play',
    '播放',
  );
  playButton.type = 'button';
  playbackHead.append(playbackTitle, timeValue, playButton);

  const timeline = document.createElement('input');
  timeline.type = 'range';
  timeline.className = 'road-color-control__timeline';
  timeline.min = '0';
  timeline.max = '24';
  timeline.step = String(slotMinutes / 60);
  timeline.setAttribute('aria-label', '拥堵时段回放进度');
  timeline.addEventListener('input', () => {
    pause(false);
    hour = Number(timeline.value);
    playhead = hour;
    trafficActive = true;
    syncPlayback();
    options.onTrafficHourChange?.(hour, false);
  });

  const speeds = element('div', 'road-color-control__speeds');
  const speedMap = new Map<number, HTMLButtonElement>();
  for (const value of SPEED_OPTIONS) {
    const button = element(
      'button',
      'road-color-control__button road-color-control__speed',
      `${value}×`,
    );
    button.type = 'button';
    button.addEventListener('click', () => {
      rate = value;
      syncPlayback();
    });
    speedMap.set(value, button);
    speeds.append(button);
  }
  playback.append(playbackHead, timeline, speeds);

  function stopLoop(): void {
    if (rafId !== 0) cancelAnimationFrame(rafId);
    rafId = 0;
    lastTimestamp = null;
  }

  function pause(notify: boolean): void {
    if (!playing) return;
    playing = false;
    stopLoop();
    syncPlayback();
    if (notify) options.onTrafficHourChange?.(hour, false);
  }

  function tick(timestamp: number): void {
    if (!playing) return;
    if (lastTimestamp === null) lastTimestamp = timestamp;
    const delta = Math.min(100, Math.max(0, timestamp - lastTimestamp));
    lastTimestamp = timestamp;
    playhead = (playhead + (delta * rate * 24) / PLAYBACK_DAY_MS) % 24;
    const step = slotMinutes / 60;
    const nextHour = Math.floor(playhead / step) * step;
    if (Math.abs(nextHour - hour) >= 1e-9) {
      hour = nextHour;
      syncPlayback();
      options.onTrafficHourChange?.(hour, true);
    }
    rafId = requestAnimationFrame(tick);
  }

  function togglePlay(): void {
    if (playing) {
      pause(true);
      return;
    }
    if (hour >= 24) hour = 0;
    playhead = hour;
    trafficActive = true;
    playing = true;
    lastTimestamp = null;
    syncPlayback();
    rafId = requestAnimationFrame(tick);
  }
  playButton.addEventListener('click', togglePlay);

  function syncPlayback(): void {
    playback.hidden = mode !== 'congestion';
    timeValue.textContent = `${formatTrafficHour(hour)} · ${trafficPeriodLabel(hour)}${trafficActive ? '' : ' · 预览'}`;
    timeline.value = String(hour);
    playButton.textContent = playing ? '暂停' : '播放';
    playButton.setAttribute('aria-pressed', String(playing));
    for (const [value, button] of speedMap) {
      button.classList.toggle('is-active', value === rate);
      button.setAttribute('aria-pressed', String(value === rate));
    }
    if (mode === 'highway') note.textContent = '按 highway 等级着色';
    else if (mode === 'speed') {
      note.textContent = trafficActive
        ? '秒/公里，随权重配置与时段变化'
        : '秒/公里，随当前权重配置变化';
    } else if (trafficStatus === 'loading') note.textContent = '拥堵时段数据加载中…';
    else if (trafficStatus === 'unavailable') note.textContent = '拥堵时段数据不可用';
    else if (!congestionEnabled) note.textContent = '权重面板已关闭「拥堵时间槽」，当前按基线 1× 着色';
    else if (trafficActive) note.textContent = `按 D 的 ${slotMinutes} 分钟拥堵时间槽着色`;
    else note.textContent = `按 ${formatTrafficHour(hour)} 拥堵预览；播放或拖动即启用时段回放`;
  }

  function sync(): void {
    for (const [value, button] of buttonMap) {
      const active = value === mode;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', String(active));
    }
    renderLegend(legend, legendForRoadColorMode(mode));
    legendTitle.textContent = mode === 'congestion' ? '图例（通行时间倍数）' : '图例';
    syncPlayback();
    root.dataset.mode = mode;
  }

  legendSection.append(legendTitle, legend);
  root.append(title, buttons, legendSection, playback, note);
  sync();

  return {
    element: root,
    getMode: () => mode,
    setMode(next): void {
      if (mode === next) return;
      mode = next;
      if (mode !== 'congestion' && playing) pause(true);
      sync();
    },
    setCongestionEnabled(enabled: boolean): void {
      congestionEnabled = enabled;
      syncPlayback();
    },
    setTrafficHour(nextHour, active = true): void {
      if (playing) pause(false);
      hour = Math.min(24, Math.max(0, nextHour));
      playhead = hour;
      trafficActive = active;
      sync();
    },
    setTrafficStatus(status, nextSlotMinutes): void {
      trafficStatus = status;
      if (
        status === 'ready' &&
        typeof nextSlotMinutes === 'number' &&
        Number.isFinite(nextSlotMinutes) &&
        nextSlotMinutes > 0
      ) {
        slotMinutes = nextSlotMinutes;
        const step = slotMinutes / 60;
        timeline.step = String(step);
        hour = Math.min(24, Math.round(hour / step) * step);
        playhead = hour;
      }
      sync();
    },
    dispose(): void {
      playing = false;
      stopLoop();
    },
  };
}
