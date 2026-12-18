import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchPathWithTraffic } from './traffic-path-request.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('路径请求的时段参数透传', () => {
  it('启用时段时按已冻结契约带上 hour/congestion/events', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      status: 200,
      ok: true,
      json: async () => ({ distance: 1, coordinates: [] }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await fetchPathWithTraffic(
      [114.3, 30.5],
      [114.31, 30.51],
      'time',
      'car',
      undefined,
      { speedFactor: 1.2, speedOverridesKmh: { primary: 50 } },
      { hour: 8.5, congestionOff: true, eventsOff: true },
    );

    expect(result.ok).toBe(true);
    const url = String(fetchMock.mock.calls[0]?.[0]);
    expect(url).toContain('/api/path?');
    expect(url).toContain('mode=car');
    expect(url).toContain('speedFactor=1.2');
    expect(url).toContain('speedKmh=primary%3A50');
    expect(url).toContain('hour=8.5');
    expect(url).toContain('congestion=off');
    expect(url).toContain('events=off');
  });

  it('未启用时段时不追加交通参数并沿用原有错误映射', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ status: 404, ok: false });
    vi.stubGlobal('fetch', fetchMock);
    const result = await fetchPathWithTraffic(
      [114.3, 30.5],
      [114.31, 30.51],
      'distance',
      undefined,
      undefined,
      undefined,
      {},
    );
    expect(result).toEqual({ ok: false, reason: 'unreachable' });
    const url = String(fetchMock.mock.calls[0]?.[0]);
    expect(url).not.toContain('hour=');
    expect(url).not.toContain('congestion=');
  });
});
