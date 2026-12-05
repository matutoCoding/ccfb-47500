import { store } from '../../store';
import { clear, h, numField } from '../dom';
import { SimSession, type SimStats } from '../../sim/simController';
import { doorInfiltrationKW } from '../../sim/energyModel';
import type { Warehouse } from '../../types';

export function renderDoorPage(root: HTMLElement): void {
  const wh = store.current;
  clear(root);
  if (!wh) {
    root.append(h('div', { class: 'empty' }, '请先选择库房'));
    return;
  }

  let session: SimSession | null = null;
  let openSecondsPerDay = 40 * 60;
  const w: Warehouse = wh;
  const canvas = h('canvas', { class: 'webgpu' }) as HTMLCanvasElement;

  const chipDoor = h('span', { class: 'chip' }, '库门 ', h('b', { id: 'door-state', style: 'color:var(--ok)' }, '关闭'));
  const chipFPS = h('span', { class: 'chip' }, '帧率 ', h('b', {}, '—'));
  const chipTemp = h('span', { class: 'chip' }, '平均库温 ', h('b', {}, '—'));
  const hud = h('div', { class: 'hud' }, chipDoor, chipFPS, chipTemp);

  const btnDoor = h('button', { class: 'primary' }, '🚪 开启库门（叉车进入）');
  const btnSmoke = h('button', {}, '💨 注入示踪烟雾');
  const toolbar = h('div', { class: 'toolbar' }, btnDoor, btnSmoke);
  const wrap = h('div', { class: 'canvas-wrap' }, canvas, hud, toolbar);

  // 侧栏
  const calcCard = h('div', { class: 'card' });
  const side = h('div', { class: 'side' },
    h('h2', {}, '开门热空气侵入'),
    calcCard,
    h('div', { class: 'card', style: 'margin-top:12px' },
      h('h3', {}, '现象说明'),
      h('p', { style: 'color:var(--muted);font-size:12.5px;margin:6px 0;line-height:1.8' },
      '库外暖湿空气密度小，开门后从门洞上部涌入，库内冷空气从下部流出，形成浮力驱动的双向交换。涌入空气带来显热与潜热，潜热部分在蒸发器凝华成霜——这是库温回升与结霜加剧的主要来源之一。')
    )
  );

  function recalc(): void {
    const r = doorInfiltrationKW(w, openSecondsPerDay);
    clear(calcCard);
    calcCard.append(
      stat('门洞面积', `${(w.door.width * w.door.height).toFixed(1)}`, 'm²'),
      stat('交换风量', r.flowM3S.toFixed(2), 'm³/s'),
      stat('显热负荷', r.sensibleKW.toFixed(1), 'kW'),
      stat('潜热负荷', r.latentKW.toFixed(1), 'kW'),
      stat('日开门时长', `${(openSecondsPerDay / 60).toFixed(0)}`, 'min'),
      stat('日侵入电耗当量', r.dailyKWh.toFixed(1), 'kWh')
    );
  }
  function stat(k: string, v: string, suffix: string): HTMLElement {
    return h('div', { class: 'stat', style: 'margin-bottom:8px' },
      h('div', { class: 'k' }, k),
      h('div', { class: 'v', style: 'font-size:18px' }, v, h('small', {}, ' ' + suffix)));
  }

  side.append(h('div', { class: 'card', style: 'margin-top:12px' },
    h('h3', {}, '开门时长假设'),
    numField('每日开门（分钟）', openSecondsPerDay / 60, (v) => {
      openSecondsPerDay = v * 60;
      recalc();
    }, { min: 1, max: 300, step: 5 })
  ));

  recalc();

  const stage = h('div', { class: 'stage' }, wrap);
  root.append(side, stage);

  session = new SimSession(canvas, wh);
  session.onStats = (s: SimStats) => {
    chipFPS.querySelector('b')!.textContent = `${s.fps} FPS`;
    chipTemp.querySelector('b')!.textContent = s.avgTempC !== 0 ? `${s.avgTempC.toFixed(1)} ℃` : '—';
  };
  session.start().catch((e: Error) => {
    wrap.replaceChildren(h('div', { class: 'gpu-error' }, h('strong', {}, 'WebGPU 不可用：'), document.createTextNode(e.message)));
  });

  let doorOpen = false;
  btnDoor.addEventListener('click', () => {
    doorOpen = !doorOpen;
    session?.setDoor(doorOpen);
    const label = chipDoor.querySelector('#door-state') as HTMLElement;
    label.textContent = doorOpen ? '开启' : '关闭';
    label.style.color = doorOpen ? 'var(--danger)' : 'var(--ok)';
    btnDoor.textContent = doorOpen ? '🚪 关闭库门' : '🚪 开启库门（叉车进入）';
    btnDoor.classList.toggle('primary', !doorOpen);
    if (doorOpen) session?.injectSmoke();
  });
  btnSmoke.addEventListener('click', () => session?.injectSmoke());

  (root as unknown as { cleanup?: () => void }).cleanup = () => session?.stop();
}
