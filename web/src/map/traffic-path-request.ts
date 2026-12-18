import type { TravelMode } from '@gisalgo/shared';
import {
  buildPathQuery,
  fetchPath,
  type PathFetchResult,
  type PathWeightParams,
} from '../api-client.js';
import type { TrafficQueryOptions } from './traffic-model.js';

/**
 * 选路请求的时段参数扩展。
 *
 * A 的 api-client.fetchPath 当前尚未列出 hour/congestion/events；这里先按已冻结的
 * /api/path 查询参数透传，未启用时段时仍直接走 fetchPath，保持既有调用形状不变。
 */
export async function fetchPathWithTraffic(
  from: [number, number],
  to: [number, number],
  metric: 'distance' | 'time',
  mode: TravelMode | undefined,
  modes: TravelMode[] | undefined,
  profile: PathWeightParams | undefined,
  traffic: TrafficQueryOptions | undefined,
): Promise<PathFetchResult> {
  if (traffic?.hour === undefined) {
    return fetchPath(from, to, metric, mode, modes, profile);
  }

  const parts = [
    buildPathQuery(from, to, metric, mode, modes, profile),
    `hour=${encodeURIComponent(String(traffic.hour))}`,
  ];
  if (traffic.congestionOff === true) parts.push('congestion=off');
  if (traffic.eventsOff === true) parts.push('events=off');

  try {
    const response = await fetch(`/api/path?${parts.join('&')}`);
    if (response.status === 404) return { ok: false, reason: 'unreachable' };
    if (!response.ok) return { ok: false, reason: 'error' };
    return { ok: true, path: await response.json() };
  } catch {
    return { ok: false, reason: 'error' };
  }
}
