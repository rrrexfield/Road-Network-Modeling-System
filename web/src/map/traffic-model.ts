import type { CongestionProfile, TrafficEvent } from '@gisalgo/shared';

export interface TrafficProfileResponse {
  congestion: CongestionProfile;
  events: TrafficEvent[];
  notes?: { composition?: string; determinism?: string };
}

export interface TrafficSelectionState {
  hourEnabled: boolean;
  hourOfDay: number;
  congestionEnabled: boolean;
  eventsEnabled: boolean;
}

export interface TrafficQueryOptions {
  hour?: number;
  congestionOff?: boolean;
  eventsOff?: boolean;
}

export interface RoadTrafficContext {
  profile: CongestionProfile | null;
  events: readonly TrafficEvent[];
  hourOfDay: number;
  congestionEnabled: boolean;
  eventsEnabled: boolean;
  /** 时段计算/预览是否启用；为 false 时按无交通基线着色。 */
  enabled: boolean;
}

export interface TrafficEventEffect {
  closure: boolean;
  speedFactor: number;
}

const MINUTES_PER_DAY = 1440;

export function clampHourOfDay(hourOfDay: number): number {
  if (!Number.isFinite(hourOfDay)) return 0;
  return Math.min(24, Math.max(0, hourOfDay));
}

export function trafficSlotMinutes(profile: CongestionProfile | null | undefined): number {
  const minutes = profile?.slotMinutes;
  return typeof minutes === 'number' && Number.isFinite(minutes) && minutes > 0 ? minutes : 30;
}

/** 与 server/src/weights/traffic.ts 同口径的时间槽下标。 */
export function slotIndexForHour(hourOfDay: number, slotMinutes: number): number {
  const minutes = Number.isFinite(slotMinutes) && slotMinutes > 0 ? slotMinutes : 30;
  const slots = Math.ceil(MINUTES_PER_DAY / minutes);
  return Math.min(Math.floor((clampHourOfDay(hourOfDay) * 60) / minutes), slots - 1);
}

export function curveFactorAtHour(curve: CongestionProfile['curve'], hourOfDay: number): number {
  if (curve.length === 0) return 1;
  const hour = clampHourOfDay(hourOfDay);
  const sorted = [...curve].sort((a, b) => a[0] - b[0]);
  if (hour <= sorted[0]![0]) return sorted[0]![1];
  const last = sorted[sorted.length - 1]!;
  if (hour >= last[0]) return last[1];
  for (let index = 1; index < sorted.length; index += 1) {
    const [h1, f1] = sorted[index]!;
    const [h0, f0] = sorted[index - 1]!;
    if (hour <= h1) return f0 + ((f1 - f0) * (hour - h0)) / (h1 - h0 || 1);
  }
  return last[1];
}

/**
 * 当前时间槽的拥堵系数（乘在时间上）。公式与 D 的
 * server/src/weights/traffic.ts 保持一致，E 仅做显示换算，不另造模型。
 */
export function congestionFactorAtHour(
  profile: CongestionProfile,
  hourOfDay: number,
  highway?: string,
): number {
  const slotMinutes = trafficSlotMinutes(profile);
  const midHour = ((slotIndexForHour(hourOfDay, slotMinutes) + 0.5) * slotMinutes) / 60;
  const curveFactor = curveFactorAtHour(profile.curve, midHour);
  const sensitivity = highway === undefined ? 1 : (profile.highwaySensitivity[highway] ?? 1);
  return curveFactor * (Number.isFinite(sensitivity) && sensitivity > 0 ? sensitivity : 1);
}

function eventActiveAt(event: TrafficEvent, hourOfDay: number): boolean {
  const range = event.activeHours;
  if (range === undefined) return true;
  const [start, end] = range;
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return false;
  const hour = clampHourOfDay(hourOfDay);
  return hour >= start && hour < end;
}

/** 与 D 的事件合成规则一致：closure 优先；多个 incident 乘子连乘。 */
export function buildTrafficEventLookup(
  events: readonly TrafficEvent[],
  hourOfDay: number,
): Map<number, TrafficEventEffect> {
  const lookup = new Map<number, TrafficEventEffect>();
  for (const event of events) {
    if (!eventActiveAt(event, hourOfDay)) continue;
    for (const wayId of event.wayIds) {
      const current = lookup.get(wayId) ?? { closure: false, speedFactor: 1 };
      if (event.kind === 'closure') current.closure = true;
      else {
        const factor = event.speedFactor;
        if (typeof factor === 'number' && Number.isFinite(factor) && factor > 0) {
          current.speedFactor *= factor;
        }
      }
      lookup.set(wayId, current);
    }
  }
  return lookup;
}

export function toTrafficQueryOptions(state: TrafficSelectionState): TrafficQueryOptions {
  if (!state.hourEnabled) return {};
  return {
    hour: state.hourOfDay,
    congestionOff: !state.congestionEnabled ? true : undefined,
    eventsOff: !state.eventsEnabled ? true : undefined,
  };
}

export function formatTrafficHour(hourOfDay: number): string {
  const clamped = Math.min(24, Math.max(0, hourOfDay));
  const hours = Math.floor(clamped);
  const minutes = Math.round((clamped - hours) * 60);
  return `${String(hours).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

export function trafficPeriodLabel(hourOfDay: number): string {
  const hour = clampHourOfDay(hourOfDay);
  if (hour >= 7 && hour < 9.5) return '早高峰';
  if (hour >= 17 && hour < 19.5) return '晚高峰';
  if (hour < 5.5 || hour >= 23) return '夜间畅通';
  return '平峰';
}
