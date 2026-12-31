import './workspace.css';

export type ToastKind = 'ok' | 'error' | 'info' | 'pending';

export interface ConfirmOptions {
  title: string;
  body?: string | HTMLElement;
  confirmText?: string;
  cancelText?: string;
  danger?: boolean;
}

export interface ChoiceDialogOption {
  label: string;
  value: string;
  style?: 'primary' | 'danger' | 'default';
}

export interface ChoiceOptions {
  title: string;
  body?: string | HTMLElement;
  choices: ChoiceDialogOption[];
  cancelText?: string;
}

const DEFAULT_TOAST_DURATION: Record<ToastKind, number> = {
  ok: 3000,
  info: 3500,
  error: 6500,
  pending: 0,
};
const MAX_TOASTS = 5;

function getToastStack(): HTMLElement {
  let stack = document.body.querySelector<HTMLElement>('.ui-toast-stack');
  if (!stack) {
    stack = document.createElement('div');
    stack.className = 'ui-toast-stack';
    stack.setAttribute('aria-live', 'polite');
    document.body.appendChild(stack);
  }
  return stack;
}

/** 弹出轻量提示，返回幂等的关闭函数。 */
export function toast(message: string, kind: ToastKind = 'info', durationMs?: number): () => void {
  const stack = getToastStack();
  const item = document.createElement('div');
  item.className = 'ui-toast';
  item.dataset.kind = kind;

  const text = document.createElement('span');
  text.className = 'ui-toast__msg';
  text.textContent = message;

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'ui-toast__close';
  closeBtn.setAttribute('aria-label', '关闭提示');
  closeBtn.textContent = '×';

  item.append(text, closeBtn);
  stack.appendChild(item);

  while (stack.children.length > MAX_TOASTS) {
    const nonPending = Array.from(stack.children).find(
      (el) => (el as HTMLElement).dataset.kind !== 'pending',
    ) as HTMLElement | undefined;
    (nonPending ?? (stack.firstElementChild as HTMLElement)).remove();
  }

  let timer: ReturnType<typeof setTimeout> | null = null;
  let dismissed = false;
  const dismiss = (): void => {
    if (dismissed) return;
    dismissed = true;
    if (timer !== null) clearTimeout(timer);
    timer = null;
    closeBtn.removeEventListener('click', dismiss);
    item.remove();
  };
  closeBtn.addEventListener('click', dismiss);

  const delay = durationMs ?? DEFAULT_TOAST_DURATION[kind];
  if (delay > 0) timer = setTimeout(dismiss, delay);
  return dismiss;
}

function appendBody(container: HTMLElement, body: string | HTMLElement | undefined): void {
  if (body === undefined) return;
  if (typeof body === 'string') {
    const p = document.createElement('p');
    p.textContent = body;
    container.appendChild(p);
  } else {
    container.appendChild(body);
  }
}

function makeButton(label: string, className: string, onClick: () => void): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = className;
  btn.textContent = label;
  btn.addEventListener('click', onClick);
  return btn;
}

/** 通用模态骨架：Esc、遮罩点击、Tab 焦点循环与防重复 resolve。 */
function openModal<T>(
  title: string,
  body: string | HTMLElement | undefined,
  cancelValue: T,
  buildFooter: (finish: (value: T) => void) => { footer: HTMLElement; initialFocus?: HTMLElement },
): Promise<T> {
  return new Promise<T>((resolve) => {
    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    let settled = false;

    const backdrop = document.createElement('div');
    backdrop.className = 'ui-modal-backdrop';

    const dialog = document.createElement('div');
    dialog.className = 'ui-modal';
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');

    const heading = document.createElement('h3');
    heading.className = 'ui-modal__title';
    heading.textContent = title;

    const bodyWrap = document.createElement('div');
    bodyWrap.className = 'ui-modal__body';
    appendBody(bodyWrap, body);

    const finish = (value: T): void => {
      if (settled) return;
      settled = true;
      document.removeEventListener('keydown', onKeydown, true);
      backdrop.remove();
      if (previouslyFocused && previouslyFocused.isConnected) previouslyFocused.focus();
      resolve(value);
    };

    const { footer, initialFocus } = buildFooter(finish);
    dialog.append(heading, bodyWrap, footer);
    backdrop.appendChild(dialog);

    const onKeydown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        finish(cancelValue);
        return;
      }
      if (event.key !== 'Tab') return;
      const buttons = Array.from(
        dialog.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'),
      );
      if (buttons.length === 0) return;
      const first = buttons.at(0);
      const last = buttons.at(-1);
      if (!first || !last) return;
      const active = document.activeElement;
      if (event.shiftKey && (active === first || !dialog.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || !dialog.contains(active))) {
        event.preventDefault();
        first.focus();
      }
    };

    backdrop.addEventListener('click', (event) => {
      if (event.target === backdrop) finish(cancelValue);
    });
    document.addEventListener('keydown', onKeydown, true);
    document.body.appendChild(backdrop);
    (initialFocus ?? dialog.querySelector<HTMLButtonElement>('button'))?.focus();
  });
}

/** 确认对话框：确认 true，取消/遮罩/Esc false。 */
export function confirmDialog(options: ConfirmOptions): Promise<boolean> {
  return openModal<boolean>(options.title, options.body, false, (finish) => {
    const footer = document.createElement('div');
    footer.className = 'ui-modal__footer';
    const cancelBtn = makeButton(options.cancelText ?? '取消', 'ui-btn ui-modal__cancel', () =>
      finish(false),
    );
    const confirmBtn = makeButton(
      options.confirmText ?? '确认',
      options.danger
        ? 'ui-btn ui-btn--danger ui-modal__confirm is-danger'
        : 'ui-btn ui-btn--primary ui-modal__confirm',
      () => finish(true),
    );
    footer.append(cancelBtn, confirmBtn);
    return { footer, initialFocus: options.danger ? cancelBtn : confirmBtn };
  });
}

/** 多选对话框：返回所选 value，取消/遮罩/Esc 返回 null。 */
export function choiceDialog(options: ChoiceOptions): Promise<string | null> {
  return openModal<string | null>(options.title, options.body, null, (finish) => {
    const footer = document.createElement('div');
    footer.className = 'ui-modal__footer';
    let firstPrimary: HTMLButtonElement | undefined;
    for (const choice of options.choices) {
      const cls =
        choice.style === 'primary'
          ? 'ui-btn ui-btn--primary'
          : choice.style === 'danger'
            ? 'ui-btn ui-btn--danger is-danger'
            : 'ui-btn';
      const btn = makeButton(choice.label, cls, () => finish(choice.value));
      btn.dataset.value = choice.value;
      if (choice.style === 'primary' && !firstPrimary) firstPrimary = btn;
      footer.appendChild(btn);
    }
    const cancelBtn = makeButton(options.cancelText ?? '取消', 'ui-btn ui-modal__cancel', () =>
      finish(null),
    );
    footer.appendChild(cancelBtn);
    return { footer, initialFocus: firstPrimary ?? cancelBtn };
  });
}

/** 是否已有模态框在 DOM 中（供全局 Esc 去重判断）。 */
export function isDialogOpen(): boolean {
  return document.querySelector('.ui-modal-backdrop') !== null;
}
