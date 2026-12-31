// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { choiceDialog, confirmDialog, isDialogOpen, toast } from './ui-feedback';

function clickButton(text: string): void {
  const btn = Array.from(document.querySelectorAll<HTMLButtonElement>('.ui-modal button')).find(
    (el) => el.textContent === text,
  );
  expect(btn).toBeDefined();
  btn?.click();
}

afterEach(() => {
  document.body.replaceChildren();
});

describe('confirmDialog', () => {
  it('确认按钮 resolve true 并移除弹窗', async () => {
    const p = confirmDialog({ title: '删除道路', body: '确定删除该道路？', danger: true });
    expect(isDialogOpen()).toBe(true);
    const confirmBtn = document.querySelector<HTMLButtonElement>('.ui-modal__confirm');
    expect(confirmBtn?.classList.contains('is-danger')).toBe(true);

    clickButton('确认');
    await expect(p).resolves.toBe(true);
    expect(isDialogOpen()).toBe(false);
  });

  it('取消按钮与点击遮罩 resolve false', async () => {
    const p1 = confirmDialog({ title: '提示' });
    clickButton('取消');
    await expect(p1).resolves.toBe(false);
    expect(isDialogOpen()).toBe(false);

    const p2 = confirmDialog({ title: '提示' });
    const backdrop = document.querySelector<HTMLElement>('.ui-modal-backdrop');
    backdrop?.click();
    await expect(p2).resolves.toBe(false);
    expect(isDialogOpen()).toBe(false);
  });

  it('Escape 键 resolve false 并恢复先前焦点', async () => {
    const input = document.createElement('input');
    document.body.appendChild(input);
    input.focus();

    const p = confirmDialog({ title: '确认操作', confirmText: '继续' });
    expect(isDialogOpen()).toBe(true);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));

    await expect(p).resolves.toBe(false);
    expect(isDialogOpen()).toBe(false);
    expect(document.activeElement).toBe(input);
  });
});

describe('choiceDialog', () => {
  it('点击选项 resolve 对应 value', async () => {
    const p = choiceDialog({
      title: '导出格式',
      choices: [
        { label: 'GeoJSON', value: 'geojson', style: 'primary' },
        { label: '自定义格式', value: 'gisalgo-custom' },
      ],
    });
    expect(isDialogOpen()).toBe(true);
    clickButton('自定义格式');
    await expect(p).resolves.toBe('gisalgo-custom');
    expect(isDialogOpen()).toBe(false);
  });

  it('取消按钮与 Escape resolve null', async () => {
    const p1 = choiceDialog({ title: '选择', choices: [{ label: 'A', value: 'a' }] });
    clickButton('取消');
    await expect(p1).resolves.toBeNull();

    const p2 = choiceDialog({ title: '选择', choices: [{ label: 'A', value: 'a' }] });
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await expect(p2).resolves.toBeNull();
    expect(isDialogOpen()).toBe(false);
  });
});

describe('toast', () => {
  it('渲染文本与 data-kind，关闭按钮移除元素', () => {
    toast('保存成功', 'ok');
    const el = document.querySelector<HTMLElement>('.ui-toast');
    expect(el?.dataset.kind).toBe('ok');
    expect(el?.textContent).toContain('保存成功');

    const closeBtn = el?.querySelector<HTMLButtonElement>('button[aria-label="关闭提示"]');
    closeBtn?.click();
    expect(document.querySelector('.ui-toast')).toBeNull();
  });

  it('pending 默认常驻，返回的 dismiss 幂等移除', () => {
    const dismiss = toast('正在导入…', 'pending');
    const el = document.querySelector<HTMLElement>('.ui-toast');
    expect(el?.dataset.kind).toBe('pending');

    dismiss();
    expect(document.querySelector('.ui-toast')).toBeNull();
    expect(() => dismiss()).not.toThrow();
  });

  it('使用 textContent 渲染，不注入 HTML', () => {
    const payload = '<img src=x onerror=alert(1)>';
    const dismiss = toast(payload, 'error');
    expect(document.querySelector('img')).toBeNull();
    expect(document.querySelector('.ui-toast')?.textContent).toContain(payload);
    dismiss();
  });
});
