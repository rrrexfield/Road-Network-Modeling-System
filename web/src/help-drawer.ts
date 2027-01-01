import { isDialogOpen } from './ui-feedback.js';
import './workspace.css';

export interface HelpDrawerHandle {
  element: HTMLElement;
  open: () => void;
  close: () => void;
  isOpen: () => boolean;
  dispose: () => void;
}

function section(title: string, body: HTMLElement): HTMLElement {
  const wrap = document.createElement('section');
  wrap.className = 'help-drawer__section';
  const h = document.createElement('h4');
  h.textContent = title;
  wrap.append(h, body);
  return wrap;
}

function list(items: string[]): HTMLUListElement {
  const ul = document.createElement('ul');
  for (const text of items) {
    const li = document.createElement('li');
    li.textContent = text;
    ul.appendChild(li);
  }
  return ul;
}

/** 右侧帮助抽屉与快捷键速查。 */
export function createHelpDrawer(options?: { onSwitchToCar?: () => void }): HelpDrawerHandle {
  const drawer = document.createElement('aside');
  drawer.className = 'help-drawer';
  drawer.setAttribute('role', 'dialog');
  drawer.setAttribute('aria-modal', 'false');
  drawer.setAttribute('aria-label', '操作帮助与快捷键');
  drawer.setAttribute('aria-hidden', 'true');
  drawer.hidden = true;

  const header = document.createElement('div');
  header.className = 'help-drawer__header';
  const title = document.createElement('h3');
  title.textContent = '操作帮助';
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'help-drawer__close';
  closeBtn.setAttribute('aria-label', '关闭帮助');
  closeBtn.textContent = '×';
  header.append(title, closeBtn);
  drawer.appendChild(header);

  drawer.appendChild(
    section(
      '四种工作模式',
      list([
        '浏览：点击道路查看道路属性与等级信息。',
        '选路：点击地图选择起点和终点进行路径规划，可切换 A* 回放查看搜索过程。',
        '编辑：直接在地图上加点、画路、拖动节点、删除元素与设置转向禁转。',
        '回放：分步演示搜索过程，支持暂停、倍速播放与拖动进度。',
      ]),
    ),
  );

  drawer.appendChild(
    section(
      '鼠标操作',
      list([
        '「选择」工具：点击道路编辑属性或等级，按住节点拖动可移动位置。',
        '「加点」工具：在地图上连续单击放置新节点。',
        '「画路」工具：连续单击取折点，双击、右键或按 Enter 结束并填写道路信息。',
        '「删除」工具：点击道路或节点标记将其删除。',
      ]),
    ),
  );

  const table = document.createElement('table');
  table.className = 'help-drawer__table';
  const rows: Array<[string, string]> = [
    ['1 / 2 / 3 / 4', '浏览 / 选路 / 编辑 / 回放'],
    ['V N W D T', '选择 / 加点 / 画路 / 删除 / 禁转'],
    ['Ctrl+Z', '撤销草稿'],
    ['Ctrl+Y', '重做草稿（同 Ctrl+Shift+Z）'],
    ['Enter', '完成画线'],
    ['Delete', '删除选中对象（入草稿）'],
    ['Esc', '逐级取消弹窗 / 画线 / 选中'],
  ];
  for (const [key, desc] of rows) {
    const tr = document.createElement('tr');
    const th = document.createElement('td');
    th.className = 'help-drawer__key';
    th.textContent = key;
    const td = document.createElement('td');
    td.textContent = desc;
    tr.append(th, td);
    table.appendChild(tr);
  }
  drawer.appendChild(section('快捷键表', table));

  const dataWrap = document.createElement('div');
  dataWrap.append(
    list([
      '编辑先进入本地草稿，点「应用更改」一次提交（提交前可本地撤销/重做）。',
      '已提交的批次可通过「撤销上次操作」回滚。',
      '所有修改只写入服务端内存、不自动覆盖磁盘文件；需要长期保留请点击「导出」下载保存。',
      '画布新建的节点和道路自动分配负数编号，避免与原始地图正整数编号冲突。',
    ]),
  );
  drawer.appendChild(section('数据与编辑口径', dataWrap));

  if (options?.onSwitchToCar) {
    const switchBtn = document.createElement('button');
    switchBtn.type = 'button';
    switchBtn.className = 'ui-btn help-drawer__switch';
    switchBtn.textContent = '切换为驾车模态';
    switchBtn.addEventListener('click', () => options.onSwitchToCar?.());
    drawer.appendChild(switchBtn);
  }

  let openState = false;
  const onKeydown = (event: KeyboardEvent): void => {
    if (!openState || event.key !== 'Escape' || event.defaultPrevented || isDialogOpen()) return;
    close();
  };

  const open = (): void => {
    if (openState) return;
    openState = true;
    drawer.hidden = false;
    drawer.setAttribute('aria-hidden', 'false');
    document.addEventListener('keydown', onKeydown);
  };
  const close = (): void => {
    if (!openState) return;
    openState = false;
    drawer.hidden = true;
    drawer.setAttribute('aria-hidden', 'true');
    document.removeEventListener('keydown', onKeydown);
  };

  closeBtn.addEventListener('click', close);

  return {
    element: drawer,
    open,
    close,
    isOpen: () => openState,
    dispose() {
      document.removeEventListener('keydown', onKeydown);
      drawer.remove();
    },
  };
}

const ONBOARDING_KEY = 'gisalgo.onboarding.v1';

/** 首次使用浮动提示卡（localStorage 记忆只显示一次）。 */
export function showOnboardingTip(onOpenHelp: () => void): void {
  try {
    if (localStorage.getItem(ONBOARDING_KEY)) return;
  } catch {
    // localStorage 被禁用时不阻断提示展示
  }

  const card = document.createElement('div');
  card.className = 'onboarding-tip';
  card.setAttribute('role', 'status');

  const text = document.createElement('p');
  text.className = 'onboarding-tip__text';
  text.textContent =
    '首次使用提示：按 1–4 切换浏览/选路/编辑/回放，「编辑」模式下可直接在地图上画路与移动节点。';

  const actions = document.createElement('div');
  actions.className = 'onboarding-tip__actions';

  const dismiss = (): void => {
    try {
      localStorage.setItem(ONBOARDING_KEY, '1');
    } catch {
      // 忽略存储写入失败
    }
    card.remove();
  };

  const guideBtn = document.createElement('button');
  guideBtn.type = 'button';
  guideBtn.className = 'ui-btn ui-btn--primary';
  guideBtn.textContent = '查看操作指南';
  guideBtn.addEventListener('click', () => {
    onOpenHelp();
    dismiss();
  });

  const okBtn = document.createElement('button');
  okBtn.type = 'button';
  okBtn.className = 'ui-btn';
  okBtn.textContent = '知道了';
  okBtn.addEventListener('click', dismiss);

  actions.append(guideBtn, okBtn);
  card.append(text, actions);
  document.body.appendChild(card);
}
