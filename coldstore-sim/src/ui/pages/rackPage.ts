import { STACK_LABELS, type StackMode, type Warehouse } from '../../types';
import { store } from '../../store';
import { clear, h, numField, selectField, toast } from '../dom';
import { SimSession } from '../../sim/simController';

export function renderRackPage(root: HTMLElement): void {
  const wh = store.current;
  clear(root);
  if (!wh) {
    root.append(h('div', { class: 'empty' }, '请先选择库房'));
    return;
  }

  const draft: Warehouse = structuredClone(wh);
  let session: SimSession | null = null;

  const side = h('div', { class: 'side' });
  const canvas = h('canvas', { class: 'webgpu' }) as HTMLCanvasElement;
  const wrap = h('div', { class: 'canvas-wrap' }, canvas,
    h('div', { class: 'hud' },
      h('span', { class: 'chip' }, '货架排布（巷道沿 X 方向贯通）')
    )
  );
  const stage = h('div', { class: 'stage' },
    h('div', { class: 'card' }, rackSummary(draft)),
    wrap
  );

  function rackSummary(w: Warehouse): HTMLElement {
    const r = w.rack;
    const cells = r.rows * r.levels * r.columns;
    return h('div', { class: 'stats-grid' },
      stat('总货位数', String(cells), '格'),
      stat('货架排数', String(r.rows), '排'),
      stat('层数', String(r.levels), '层'),
      stat('每排列数', String(r.columns), '列'),
      stat('堆码方式', STACK_LABELS[r.stackMode], ''),
      stat('利用率', `${Math.round(r.fillRate * 100)}`, '%')
    );
  }
  function stat(k: string, v: string, suffix: string): HTMLElement {
    return h('div', { class: 'stat' }, h('div', { class: 'k' }, k), h('div', { class: 'v' }, v, h('small', {}, ' ' + suffix)));
  }

  const refresh = (): void => {
    stage.querySelector('.card')?.replaceWith(rackSummary(draft));
  };

  side.append(h('h2', {}, '货架参数'));
  side.append(numField('货架排数', draft.rack.rows, (v) => { draft.rack.rows = Math.round(v); refresh(); }, { min: 2, max: 12, step: 1 }));
  side.append(numField('层数', draft.rack.levels, (v) => { draft.rack.levels = Math.round(v); refresh(); }, { min: 2, max: 8, step: 1 }));
  side.append(numField('每排货位列数', draft.rack.columns, (v) => { draft.rack.columns = Math.round(v); refresh(); }, { min: 3, max: 20, step: 1 }));
  side.append(selectField<StackMode>('货物堆码方式', draft.rack.stackMode,
    [['bulk', STACK_LABELS.bulk], ['pallet', STACK_LABELS.pallet], ['carton', STACK_LABELS.carton]],
    (v) => { draft.rack.stackMode = v; refresh(); }));

  const fillRange = h('input', { type: 'range', min: '0.3', max: '1', step: '0.05', value: String(draft.rack.fillRate) }) as HTMLInputElement;
  const fillVal = h('span', {}, `${Math.round(draft.rack.fillRate * 100)}%`);
  fillRange.addEventListener('input', () => {
    draft.rack.fillRate = parseFloat(fillRange.value);
    fillVal.textContent = `${Math.round(draft.rack.fillRate * 100)}%`;
    refresh();
  });
  side.append(h('div', { class: 'field' }, h('label', {}, '货位利用率'), h('div', { style: 'display:flex;gap:8px;align-items:center' }, fillRange, fillVal)));

  side.append(numField('货物温度（℃）', draft.rack.cargoTempC, (v) => { draft.rack.cargoTempC = v; refresh(); }, { min: -30, max: 0 }));
  side.append(numField('货物热功率', draft.rack.cargoHeatWPerTon, (v) => { draft.rack.cargoHeatWPerTon = v; refresh(); }, { min: 1, max: 30, suffix: 'W/吨' }));

  side.append(h('div', { class: 'btn-row' },
    h('button', {
      class: 'primary',
      onclick: () => {
        draft.updatedAt = Date.now();
        void store.save(draft).then(() => toast('货架配置已保存'));
      }
    }, '保存配置'),
    h('button', {
      onclick: () => {
        session?.stop();
        session = new SimSession(canvas, draft);
        session.subSteps = 1;
        session.toggleVectors(false);
        void session.start();
      }
    }, '刷新三维预览')
  ));

  side.append(h('div', { class: 'card', style: 'margin-top:14px' },
    h('h3', {}, '堆码方式对气流的影响'),
    h('p', { style: 'color:var(--muted);font-size:12.5px;margin:6px 0' },
      '散堆孔隙率最低，气流阻力最大，货架深处最容易出现通风死角；纸箱码放孔隙多，穿透性好。该阻力系数直接进入 GPU 求解器的动量方程。')
  ));

  root.append(side, stage);
  session = new SimSession(canvas, draft);
  session.subSteps = 1;
  session.toggleVectors(false);
  session.start().catch((e: Error) => {
    wrap.replaceChildren(h('div', { class: 'gpu-error' }, h('strong', {}, 'WebGPU 不可用：'), document.createTextNode(e.message)));
  });
  (root as unknown as { cleanup?: () => void }).cleanup = () => session?.stop();
}
