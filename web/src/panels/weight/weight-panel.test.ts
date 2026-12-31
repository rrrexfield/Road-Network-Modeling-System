// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createWeightPanel } from './weight-panel.js';

afterEach(() => {
  document.body.replaceChildren();
});

describe('权重面板时段状态同步', () => {
  it('setTraffic 外部同步不触发 onChange，同步后再改速度系数不会丢失时段模拟状态', async () => {
    const onChange = vi.fn();
    const panel = createWeightPanel({ debounceMs: 10, onChange });
    document.body.append(panel.element);

    panel.setTraffic({ hourEnabled: true, hourOfDay: 18, congestionEnabled: true, eventsEnabled: true });
    expect(onChange).not.toHaveBeenCalled();

    const hourCheck = panel.element.querySelector<HTMLInputElement>('#gis-traffic-toggle')!;
    const hourRange = panel.element.querySelector<HTMLInputElement>('.gis-traffic input[type=range]')!;
    expect(hourCheck.checked).toBe(true);
    expect(hourRange.disabled).toBe(false);
    expect(hourRange.value).toBe('18');
    expect(panel.getTraffic()).toMatchObject({ hourEnabled: true, hourOfDay: 18 });

    const factorRange = panel.element.querySelector<HTMLInputElement>('.gis-field input[type=range]')!;
    factorRange.value = '1.2';
    factorRange.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((r) => window.setTimeout(r, 40));

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0]?.[0]).toMatchObject({ speedFactor: 1.2 });
    expect(onChange.mock.calls[0]?.[1]).toMatchObject({ hourEnabled: true, hourOfDay: 18 });

    panel.setTraffic({ hourEnabled: false, hourOfDay: 18, congestionEnabled: true, eventsEnabled: true });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(hourCheck.checked).toBe(false);
    expect(hourRange.disabled).toBe(true);
    panel.dispose();
  });
});
