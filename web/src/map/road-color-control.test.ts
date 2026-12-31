// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRoadColorControl } from './road-color-control.js';

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

describe('路网着色与拥堵时段回放', () => {
  it('拥堵模式显示 30 分钟时间轴，播放、倍速、拖动与暂停均可驱动小时变化', () => {
    const callbacks = new Map<number, FrameRequestCallback>();
    let nextId = 1;
    vi.stubGlobal(
      'requestAnimationFrame',
      vi.fn((callback: FrameRequestCallback) => {
        const id = nextId++;
        callbacks.set(id, callback);
        return id;
      }),
    );
    vi.stubGlobal(
      'cancelAnimationFrame',
      vi.fn((id: number) => callbacks.delete(id)),
    );
    const advance = (timestamp: number): void => {
      const entry = callbacks.entries().next().value as [number, FrameRequestCallback] | undefined;
      expect(entry).toBeDefined();
      callbacks.delete(entry![0]);
      entry![1](timestamp);
    };

    const hourChanges = vi.fn();
    const control = createRoadColorControl({
      initialMode: 'congestion',
      initialTrafficHour: 8.5,
      onTrafficHourChange: hourChanges,
    });
    document.body.append(control.element);
    control.setTrafficStatus('ready', 30);

    const playback = control.element.querySelector<HTMLElement>('.road-color-control__playback')!;
    const play = control.element.querySelector<HTMLButtonElement>('.road-color-control__play')!;
    expect(playback.hidden).toBe(false);

    play.click();
    expect(play.textContent).toBe('暂停');
    expect(control.element.querySelector('.road-color-control__note')?.textContent).toContain(
      '30 分钟',
    );
    for (let t = 0; t <= 600; t += 100) advance(t);
    expect(hourChanges).toHaveBeenCalledWith(9, true);

    play.click();
    expect(play.textContent).toBe('播放');
    expect(hourChanges).toHaveBeenLastCalledWith(9, false);

    const timeline = control.element.querySelector<HTMLInputElement>(
      '.road-color-control__timeline',
    )!;
    timeline.value = '12.5';
    timeline.dispatchEvent(new window.Event('input', { bubbles: true }));
    expect(hourChanges).toHaveBeenLastCalledWith(12.5, false);
    expect(control.element.querySelector('.road-color-control__time')?.textContent).toContain(
      '12:30',
    );

    const speed4 = [
      ...control.element.querySelectorAll<HTMLButtonElement>('.road-color-control__speed'),
    ].find((button) => button.textContent === '4×')!;
    speed4.click();
    play.click();
    advance(0);
    advance(100);
    advance(200);
    advance(300);
    expect(hourChanges).toHaveBeenLastCalledWith(13.5, true);
    control.dispose();
  });

  it('切到其它着色模式会隐藏回放并暂停，外部时段同步不触发循环回调', () => {
    vi.stubGlobal(
      'requestAnimationFrame',
      vi.fn(() => 1),
    );
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    const hourChanges = vi.fn();
    const control = createRoadColorControl({
      initialMode: 'congestion',
      onTrafficHourChange: hourChanges,
    });
    document.body.append(control.element);
    control.setTrafficStatus('ready', 30);
    const playback = control.element.querySelector<HTMLElement>('.road-color-control__playback')!;
    const play = control.element.querySelector<HTMLButtonElement>('.road-color-control__play')!;
    play.click();
    control.setMode('speed');
    expect(playback.hidden).toBe(true);
    expect(hourChanges).toHaveBeenLastCalledWith(8.5, false);

    control.setTrafficHour(15.5, true);
    const timeline = control.element.querySelector<HTMLInputElement>(
      '.road-color-control__timeline',
    )!;
    expect(timeline.value).toBe('15.5');
    expect(hourChanges).toHaveBeenCalledTimes(1);
    control.dispose();
  });
});

describe('拥堵图例与拥堵开关提示', () => {
  it('图例色块保留透明度与地图一致，拥堵系数关闭时给出明确说明', () => {
    const control = createRoadColorControl({ initialMode: 'congestion' });
    document.body.append(control.element);
    control.setTrafficStatus('ready', 30);

    const swatches = [...control.element.querySelectorAll<HTMLElement>('.road-color-control__swatch')];
    expect(swatches).toHaveLength(3);
    expect(swatches[0]!.style.backgroundColor).toContain('0.58');
    expect(control.element.querySelector('.road-color-control__legend')?.textContent).toContain('畅通');

    control.setCongestionEnabled(false);
    expect(control.element.querySelector('.road-color-control__note')?.textContent).toContain('基线 1×');
    control.setCongestionEnabled(true);
    expect(control.element.querySelector('.road-color-control__note')?.textContent).not.toContain('基线 1×');
    control.dispose();
  });
});
