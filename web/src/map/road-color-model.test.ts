import { describe, expect, it } from 'vitest';
import type { CongestionProfile, RoadFeature } from '@gisalgo/shared';
import {
  congestionColor,
  createRoadColorResolver,
  legendForRoadColorMode,
  roadSecondsPerKm,
  speedColor,
} from './road-color-model.js';
import { congestionFactorAtHour, type RoadTrafficContext } from './traffic-model.js';

function road(highway: string): RoadFeature {
  return {
    type: 'Feature',
    geometry: {
      type: 'LineString',
      coordinates: [
        [114.3, 30.5],
        [114.301, 30.5],
      ],
    },
    properties: { id: 1, highway, tags: {} },
  };
}

describe('路网颜色模型', () => {
  it('按当前权重速度表计算秒/公里并分档', () => {
    const feature = road('primary');
    const context = {
      speedTable: { primary: 60 },
      speedFactor: 2,
      speedOverridesKmh: {},
    };
    expect(roadSecondsPerKm(feature, context)).toBe(30);
    expect(speedColor(30)).toEqual([88, 220, 146, 240]);
    expect(speedColor(90)).toEqual([208, 173, 96, 205]);
    expect(speedColor(121)).toEqual([184, 116, 116, 162]);
  });

  it('拥堵使用正常、等待、异常三档语义色', () => {
    expect(congestionColor(1)).toEqual([104, 150, 122, 148]);
    expect(congestionColor(1.3)).toEqual([210, 170, 92, 210]);
    expect(congestionColor(1.8)).toEqual([244, 76, 76, 250]);
  });

  it('模式 resolver 和公开图例使用同一分档', () => {
    const feature = road('primary');
    const context = { speedTable: { primary: 60 }, speedFactor: 1 };
    const speed = createRoadColorResolver('speed', context)(feature);
    const congestion = createRoadColorResolver('congestion', context)(feature);
    expect(speed).toEqual(speedColor(roadSecondsPerKm(feature, context)));
    expect(congestion).toEqual(congestionColor(1));
    expect(legendForRoadColorMode('speed')).toHaveLength(3);
    expect(legendForRoadColorMode('congestion')).toHaveLength(3);
    expect(legendForRoadColorMode('highway').length).toBeGreaterThanOrEqual(8);
  });

  it('拥堵与车速着色消费 D 的时间槽数据，并随小时变化', () => {
    const feature = road('primary');
    const profile: CongestionProfile = {
      slotMinutes: 30,
      curve: [
        [0, 0.8],
        [8, 1.8],
        [20, 0.8],
      ],
      highwaySensitivity: { primary: 1 },
    };
    const trafficAt = (hourOfDay: number): RoadTrafficContext => ({
      profile,
      events: [],
      hourOfDay,
      congestionEnabled: true,
      eventsEnabled: true,
      enabled: true,
    });
    const peakContext = {
      speedTable: { primary: 60 },
      speedFactor: 1,
      traffic: trafficAt(8.5),
    };
    const nightContext = { ...peakContext, traffic: trafficAt(2) };

    expect(congestionFactorAtHour(profile, 8.5, 'primary')).toBeGreaterThan(1.55);
    const peakFactor = congestionFactorAtHour(profile, 8.5, 'primary');
    expect(createRoadColorResolver('congestion', peakContext)(feature)).toEqual(
      congestionColor(peakFactor),
    );
    expect(createRoadColorResolver('congestion', nightContext)(feature)).not.toEqual(
      createRoadColorResolver('congestion', peakContext)(feature),
    );
    expect(createRoadColorResolver('speed', peakContext)(feature)).toEqual(
      speedColor(3600 / (60 / peakFactor)),
    );
  });

  it('事件 closure/incident 影响拥堵与车速颜色', () => {
    const feature = road('primary');
    const profile: CongestionProfile = {
      slotMinutes: 30,
      curve: [[0, 1.8]],
      highwaySensitivity: { primary: 1 },
    };
    const baseTraffic: RoadTrafficContext = {
      profile,
      events: [{ wayIds: [1], kind: 'closure' }],
      hourOfDay: 8,
      congestionEnabled: false,
      eventsEnabled: true,
      enabled: true,
    };
    expect(createRoadColorResolver('congestion', { traffic: baseTraffic })(feature)).toEqual([
      244, 76, 76, 250,
    ]);
    expect(createRoadColorResolver('speed', { traffic: baseTraffic })(feature)).toEqual([
      184, 116, 116, 162,
    ]);

    const incident: RoadTrafficContext = {
      ...baseTraffic,
      events: [{ wayIds: [1], kind: 'incident', speedFactor: 0.3 }],
      congestionEnabled: true,
    };
    expect(createRoadColorResolver('congestion', { traffic: incident })(feature)).toEqual([
      244, 76, 76, 250,
    ]);
  });
});
