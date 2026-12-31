import { highwayColor, type RoadFeature } from '@gisalgo/shared';
import {
  buildTrafficEventLookup,
  congestionFactorAtHour,
  type RoadTrafficContext,
} from './traffic-model.js';

export type RoadColorMode = 'highway' | 'speed' | 'congestion';
export type RoadColor = [number, number, number, number];

export interface RoadColorSpeedContext {
  speedFactor?: number;
  speedOverridesKmh?: Readonly<Record<string, number>>;
  speedTable?: Readonly<Record<string, number>>;
  traffic?: RoadTrafficContext | null;
}

export interface RoadColorLegendItem {
  label: string;
  color: RoadColor;
}

const FALLBACK_SPEED_KMH: Readonly<Record<string, number>> = {
  motorway: 100,
  trunk: 80,
  primary: 60,
  secondary: 50,
  tertiary: 40,
  residential: 30,
  unclassified: 30,
  service: 15,
  living_street: 10,
  footway: 5,
  path: 5,
  cycleway: 15,
  steps: 3,
};

// 车速表达:绿 > 黄 > 红的饱和度/不透明度，与拥堵表达的强调方向相反。
const SPEED_OK: RoadColor = [88, 220, 146, 240];
const SPEED_WAIT: RoadColor = [208, 173, 96, 205];
const SPEED_BAD: RoadColor = [184, 116, 116, 162];

// 拥堵表达:红 > 黄 > 绿的饱和度/不透明度，降低畅通道路的视觉噪声。
const CONGESTION_OK: RoadColor = [104, 150, 122, 148];
const CONGESTION_WAIT: RoadColor = [210, 170, 92, 210];
const CONGESTION_BAD: RoadColor = [244, 76, 76, 250];

const SPEED_LEGEND: readonly RoadColorLegendItem[] = [
  { label: '≤ 60 秒/km', color: SPEED_OK },
  { label: '60–120 秒/km', color: SPEED_WAIT },
  { label: '> 120 秒/km', color: SPEED_BAD },
];

const CONGESTION_LEGEND: readonly RoadColorLegendItem[] = [
  { label: '畅通 ≤ 1.15×', color: CONGESTION_OK },
  { label: '缓行 1.15–1.55×', color: CONGESTION_WAIT },
  { label: '拥堵 > 1.55×', color: CONGESTION_BAD },
];

const HIGHWAY_LEGEND: readonly RoadColorLegendItem[] = [
  { label: '高速', color: highwayColor('motorway') },
  { label: '快速路', color: highwayColor('trunk') },
  { label: '主干路', color: highwayColor('primary') },
  { label: '次干路', color: highwayColor('secondary') },
  { label: '支路', color: highwayColor('tertiary') },
  { label: '居住道路', color: highwayColor('residential') },
  { label: '服务道路', color: highwayColor('service') },
  { label: '自行车道', color: highwayColor('cycleway') },
  { label: '步道', color: highwayColor('footway') },
];

function positive(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;
}

function baseSpeedKmh(highway: string, context: RoadColorSpeedContext): number {
  return positive(
    context.speedOverridesKmh?.[highway] ??
      context.speedTable?.[highway] ??
      FALLBACK_SPEED_KMH[highway],
    30,
  );
}

/** 当前权重配置下的车速，单位 km/h。 */
export function roadSpeedKmh(feature: RoadFeature, context: RoadColorSpeedContext): number {
  return baseSpeedKmh(feature.properties.highway, context) * positive(context.speedFactor, 1);
}

/** 行程时间口径：秒/公里；道路不可通行时返回 Infinity。 */
export function roadSecondsPerKm(feature: RoadFeature, context: RoadColorSpeedContext): number {
  const speed = roadSpeedKmh(feature, context);
  return speed > 0 ? 3600 / speed : Number.POSITIVE_INFINITY;
}

export function speedColor(secondsPerKm: number): RoadColor {
  if (!Number.isFinite(secondsPerKm)) return SPEED_BAD;
  if (secondsPerKm <= 60) return SPEED_OK;
  if (secondsPerKm <= 120) return SPEED_WAIT;
  return SPEED_BAD;
}

export function congestionColor(factor: number): RoadColor {
  if (!Number.isFinite(factor) || factor > 1.55) return CONGESTION_BAD;
  if (factor > 1.15) return CONGESTION_WAIT;
  return CONGESTION_OK;
}

/**
 * 为 deck.gl PathLayer 创建稳定 resolver。
 *
 * resolver 按 highway 缓存结果，避免约 5.5 万条 Way 在每次图层重建时重复做
 * 速度合成和分档；权重配置变化时重新创建 resolver 即可刷新缓存。
 */
export function createRoadColorResolver(
  mode: RoadColorMode,
  context: RoadColorSpeedContext = {},
): (feature: RoadFeature) => RoadColor {
  const traffic = context.traffic ?? null;
  const events =
    traffic?.enabled && traffic.eventsEnabled
      ? buildTrafficEventLookup(traffic.events, traffic.hourOfDay)
      : null;
  const cache = new Map<string, RoadColor>();
  return (feature) => {
    const highway = feature.properties.highway;
    if (mode === 'highway') return highwayColor(highway);
    const event = events?.get(feature.properties.id);
    const key =
      event === undefined
        ? `${mode}:${highway}`
        : `${mode}:${highway}:${event.closure ? 'closure' : event.speedFactor}`;
    const cached = cache.get(key);
    if (cached !== undefined) return cached;

    const baseSpeed = baseSpeedKmh(highway, context) * positive(context.speedFactor, 1);
    let color: RoadColor;
    if (!traffic?.enabled) {
      color =
        mode === 'speed'
          ? speedColor(baseSpeed > 0 ? 3600 / baseSpeed : Number.POSITIVE_INFINITY)
          : congestionColor(1);
    } else if (event?.closure) {
      color = mode === 'speed' ? SPEED_BAD : CONGESTION_BAD;
    } else {
      let slowdown =
        traffic.congestionEnabled && traffic.profile !== null
          ? congestionFactorAtHour(traffic.profile, traffic.hourOfDay, highway)
          : 1;
      if (traffic.eventsEnabled && event !== undefined) {
        slowdown /= event.speedFactor;
      }
      if (mode === 'speed') {
        const effectiveSpeed = slowdown > 0 ? baseSpeed / slowdown : baseSpeed;
        color = speedColor(effectiveSpeed > 0 ? 3600 / effectiveSpeed : Number.POSITIVE_INFINITY);
      } else {
        color = congestionColor(slowdown);
      }
    }

    cache.set(key, color);
    return color;
  };
}

export function legendForRoadColorMode(mode: RoadColorMode): readonly RoadColorLegendItem[] {
  if (mode === 'speed') return SPEED_LEGEND;
  if (mode === 'congestion') return CONGESTION_LEGEND;
  return HIGHWAY_LEGEND;
}
