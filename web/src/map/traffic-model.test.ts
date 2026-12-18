import { describe, expect, it } from 'vitest';
import type { CongestionProfile } from '@gisalgo/shared';
import {
  buildTrafficEventLookup,
  congestionFactorAtHour,
  formatTrafficHour,
  slotIndexForHour,
  toTrafficQueryOptions,
  trafficPeriodLabel,
} from './traffic-model.js';

const profile: CongestionProfile = {
  slotMinutes: 30,
  curve: [
    [0, 0.8],
    [8, 1.8],
    [20, 0.8],
  ],
  highwaySensitivity: { primary: 1.5, residential: 0.5 },
};

describe('权重时段可视化模型', () => {
  it('与 D 的 30 分钟时间槽和曲线中点插值一致', () => {
    expect(slotIndexForHour(8.49, 30)).toBe(16);
    expect(slotIndexForHour(8.5, 30)).toBe(17);
    expect(congestionFactorAtHour(profile, 8.5, 'primary')).toBeCloseTo((1.8 - 0.75 / 12) * 1.5, 6);
    expect(congestionFactorAtHour(profile, 8.5, 'residential')).toBeCloseTo(
      congestionFactorAtHour(profile, 8.5, 'primary') / 3,
      6,
    );
    expect(congestionFactorAtHour(profile, 24, 'primary')).toBeCloseTo(0.8 * 1.5, 6);
  });

  it('事件 lookup 遵循 closure 优先、incident 连乘与 activeHours 左闭右开', () => {
    const events = [
      { wayIds: [10, 11], kind: 'closure' as const, activeHours: [7, 10] as const },
      { wayIds: [1], kind: 'incident' as const, speedFactor: 0.5 },
      { wayIds: [1], kind: 'incident' as const, speedFactor: 0.4, activeHours: [8, 12] as const },
      { wayIds: [2], kind: 'closure' as const, activeHours: [12, 12] as const },
    ];
    const atEight = buildTrafficEventLookup(events, 8);
    expect(atEight.get(10)?.closure).toBe(true);
    expect(atEight.get(1)?.speedFactor).toBeCloseTo(0.2, 8);
    expect(atEight.has(2)).toBe(false);

    const atTwelve = buildTrafficEventLookup(events, 12);
    expect(atTwelve.has(10)).toBe(false);
    expect(atTwelve.get(1)?.speedFactor).toBeCloseTo(0.5, 8);
  });

  it('时段状态转换为路径/统计查询参数并格式化时间标签', () => {
    expect(
      toTrafficQueryOptions({
        hourEnabled: false,
        hourOfDay: 8.5,
        congestionEnabled: true,
        eventsEnabled: true,
      }),
    ).toEqual({});
    expect(
      toTrafficQueryOptions({
        hourEnabled: true,
        hourOfDay: 8.5,
        congestionEnabled: false,
        eventsEnabled: false,
      }),
    ).toEqual({ hour: 8.5, congestionOff: true, eventsOff: true });
    expect(formatTrafficHour(8.5)).toBe('08:30');
    expect(formatTrafficHour(24)).toBe('24:00');
    expect(trafficPeriodLabel(8)).toBe('早高峰');
    expect(trafficPeriodLabel(12)).toBe('平峰');
    expect(trafficPeriodLabel(18)).toBe('晚高峰');
    expect(trafficPeriodLabel(2)).toBe('夜间畅通');
  });
});
