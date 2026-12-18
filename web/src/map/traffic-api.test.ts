import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchTrafficProfile } from './traffic-api.js';

const payload = {
  congestion: {
    slotMinutes: 30,
    curve: [
      [0, 0.85],
      [8.5, 1.85],
    ],
    highwaySensitivity: { primary: 1 },
  },
  events: [{ wayIds: [1], kind: 'closure' }],
  notes: { determinism: 'deterministic' },
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('交通时段接口消费', () => {
  it('读取 /api/weights/traffic 的时间槽与事件', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => payload });
    vi.stubGlobal('fetch', fetchMock);
    const result = await fetchTrafficProfile();
    expect(fetchMock).toHaveBeenCalledWith('/api/weights/traffic');
    expect(result?.congestion.slotMinutes).toBe(30);
    expect(result?.events).toEqual(payload.events);
  });

  it('接口错误或结构不合法时降级为 null', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }));
    expect(await fetchTrafficProfile()).toBeNull();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ congestion: {} }) }),
    );
    expect(await fetchTrafficProfile()).toBeNull();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response('error', { status: 503 })),
    );
    expect(await fetchTrafficProfile()).toBeNull();
  });
});
