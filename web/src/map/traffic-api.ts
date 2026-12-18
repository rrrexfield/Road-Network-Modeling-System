import type { CongestionAnchor, TrafficEvent } from '@gisalgo/shared';
import { fetchTrafficProfile as requestTrafficProfile } from '../api-client.js';
import type { TrafficProfileResponse } from './traffic-model.js';

function isCongestionProfile(value: unknown): value is TrafficProfileResponse['congestion'] {
  if (typeof value !== 'object' || value === null) return false;
  const profile = value as {
    slotMinutes?: unknown;
    curve?: unknown;
    highwaySensitivity?: unknown;
  };
  return (
    typeof profile.slotMinutes === 'number' &&
    profile.slotMinutes > 0 &&
    Array.isArray(profile.curve) &&
    profile.curve.every(
      (anchor) =>
        Array.isArray(anchor) &&
        anchor.length >= 2 &&
        Number.isFinite(anchor[0]) &&
        Number.isFinite(anchor[1]),
    ) &&
    typeof profile.highwaySensitivity === 'object' &&
    profile.highwaySensitivity !== null
  );
}

function normalizeTrafficResponse(value: unknown): TrafficProfileResponse | null {
  if (typeof value !== 'object' || value === null) return null;
  const raw = value as { congestion?: unknown; events?: unknown; notes?: unknown };
  if (!isCongestionProfile(raw.congestion)) return null;
  const events = Array.isArray(raw.events) ? (raw.events as TrafficEvent[]) : [];
  return {
    congestion: {
      slotMinutes: raw.congestion.slotMinutes,
      curve: raw.congestion.curve as readonly CongestionAnchor[],
      highwaySensitivity: raw.congestion.highwaySensitivity,
    },
    events,
    notes:
      typeof raw.notes === 'object' && raw.notes !== null
        ? (raw.notes as TrafficProfileResponse['notes'])
        : undefined,
  };
}

/** 经统一 api-client 读取 D 的拥堵时间槽与事件场景；失败时返回 null，由界面降级提示。 */
export async function fetchTrafficProfile(): Promise<TrafficProfileResponse | null> {
  try {
    return normalizeTrafficResponse(await requestTrafficProfile());
  } catch {
    return null;
  }
}

export { normalizeTrafficResponse };
