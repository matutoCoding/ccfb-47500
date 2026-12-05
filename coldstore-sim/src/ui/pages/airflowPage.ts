import { store } from '../../store';
import { clear, h } from '../dom';
import { SimSession, type SimStats } from '../../sim/simController';
import type { Warehouse } from '../../types';

export function renderAirflowPage(root: HTMLElement): void {
  const wh = store.current;
  clear(root);
  if (!wh) {
    root.append(h('div', { class: 'empty' }, '请先选择库房'));
    return;
  }

  let session: SimSession | null = null;
  const w: Warehouse = wh;
  const canvas = h('canvas', { class: 'webgpu' }) as HTMLCanvasElement;

  // HUD
  const chipFPS = h('span', { class: 'chip' }, '帧率 ', h('b', { id: 'hud-fps' }, '—'));
  const chipTime = h('span', { class: 'chip' }, '仿真时间 ', h('b', { id: 'hud-time' }, '0s'));
  const chipSpeed = h('span', { class: 'chip' }, '最大风速 ', h('b', { id: 'hud-speed' }, '—'));
  const chipTemp = h('span', { class: 'chip' }, '平均库温 ', h('b', { id: 'hud-temp' }, '—'));
  const chipHot = h('span', { class: 'chip' }, '超标货位 ', h('b', { id: 'hud-hot', style: 'color:var(--danger)' }, '0'));

  const hud = h('div', { class: 'hud' }, chipFPS, chipTime, chipSpeed, chipTemp, chipHot);

  // 工具栏
  const btnPlay = h('button', { class: 'on' }, '⏸ 暂停');
  const btnVectors = h('button', { class: 'on' }, '风速矢量');
  const btnSlice = h('button', { class: 'on' }, '温度切片');
  const btnRacks = h('button', { class: 'on' }, '货架');
  const sliceAxisSel = h('select', {},
    h('option', { value: '0' }, 'X 切片'),
    h('option', { value: '1', selected: true }, 'Y 水平切片'),
    h('option', { value: '2' }, 'Z 切片')
  ) as HTMLSelectElement;
  const sliceRange = h('input', { type: 'range', min: '1', max: '20', value: '10', style: 'width:140px' }) as HTMLInputElement;

  const toolbar = h('div', { class: 'toolbar' },
    btnPlay, btnVectors, btnSlice, btnRacks,
    h('span', { style: 'align-self:center;color:var(--muted);font-size:12px' }, '切片:'),
    sliceAxisSel, sliceRange
  );

  const legend = h('div', { class: 'legend' },
    h('div', {}, '温度场（℃）'),
    h('div', { class: 'bar' }),
    h('div', { class: 'ends' }, h('span', { id: 'lg-min' }, '冷'), h('span', { id: 'lg-max' }, '热'))
  );

  const wrap = h('div', { class: 'canvas-wrap' }, canvas, hud, toolbar, legend);

  // 侧栏统计
  const statsBox = h('div', { class: 'card' });
  const side = h('div', { class: 'side' },
    h('h2', {}, '流场监测'),
    statsBox,
    h('div', { class: 'card', style: 'margin-top:12px' },
      h('h3', {}, '操作说明'),
      h('ul', { style: 'color:var(--muted);font-size:12.5px;padding-left:18px;margin:6px 0;line-height:1.9' },
        h('li', {}, '鼠标左键拖动：旋转视角'),
        h('li', {}, '滚轮：缩放'),
        h('li', {}, '箭头颜色：蓝→橙表示风速增大'),
        h('li', {}, '红色立方体：货位温度超过报警阈值'),
        h('li', {}, '半透明面：温度切片，可切换轴向与位置')
      )
    ),
    h('div', { class: 'card', style: 'margin-top:12px' },
      h('h3', {}, '求解器'),
      h('p', { style: 'color:var(--muted);font-size:12.5px;margin:6px 0' },
        'WebGPU compute：半拉格朗日平流 + 12 次雅可比压力投影，Boussinesq 热浮力，货架孔隙阻力，风机出/回风口边界。')
    )
  );

  function renderStats(s: SimStats): void {
    (hud.querySelector('#hud-fps') as HTMLElement).textContent = `${s.fps} FPS`;
    (hud.querySelector('#hud-time') as HTMLElement).textContent = `${s.simTimeS.toFixed(1)}s`;
    (hud.querySelector('#hud-speed') as HTMLElement).textContent = s.maxSpeed > 0 ? `${s.maxSpeed.toFixed(2)} m/s` : '—';
    (hud.querySelector('#hud-temp') as HTMLElement).textContent = s.avgTempC !== 0 ? `${s.avgTempC.toFixed(1)} ℃` : '—';
    (hud.querySelector('#hud-hot') as HTMLElement).textContent = String(s.hotCount);
    chipFPS.querySelector('b')!.setAttribute('style', s.fps >= 40 ? 'color:var(--ok)' : 'color:var(--warn)');

    clear(statsBox);
    statsBox.append(
      statRow('实时帧率', `${s.fps}`, 'FPS', s.fps >= 40 ? 'ok' : 'alarm'),
      statRow('仿真物理时间', s.simTimeS.toFixed(1), 's'),
      statRow('最大风速', s.maxSpeed.toFixed(2), 'm/s'),
      statRow('全场平均温度', s.avgTempC.toFixed(2), '℃'),
      statRow('最高单元温度', s.hottest.toFixed(2), '℃', s.hottest > w.alarmTempC ? 'alarm' : ''),
      statRow('最低单元温度', s.coldest.toFixed(2), '℃'),
      statRow('超标货位数', String(s.hotCount), '格', s.hotCount > 0 ? 'alarm' : 'ok')
    );
  }

  function statRow(k: string, v: string, unit: string, cls = ''): HTMLElement {
    return h('div', { class: `stat ${cls}`, style: 'margin-bottom:8px' },
      h('div', { class: 'k' }, k),
      h('div', { class: 'v', style: 'font-size:18px' }, v, h('small', {}, ' ' + unit))
    );
  }

  const stage = h('div', { class: 'stage' }, wrap);
  root.append(side, stage);

  session = new SimSession(canvas, wh);
  session.subSteps = 2;
  session.onStats = renderStats;
  session.start().catch((e: Error) => {
    wrap.replaceChildren(h('div', { class: 'gpu-error' },
      h('strong', {}, 'WebGPU 初始化失败：'),
      h('p', {}, e.message),
      h('p', {}, '请使用 Chrome/Edge 113 以上版本，并在浏览器设置中启用 WebGPU（edge://flags/#enable-unsafe-webgpu）。')
    ));
  });

  // 控件交互
  let paused = false;
  btnPlay.addEventListener('click', () => {
    paused = !paused;
    if (!session) return;
    if (paused) {
      // 停止子步推进但保留渲染：通过 subSteps=0 实现
      session.subSteps = 0;
      btnPlay.textContent = '▶ 继续';
      btnPlay.classList.remove('on');
    } else {
      session.subSteps = 2;
      btnPlay.textContent = '⏸ 暂停';
      btnPlay.classList.add('on');
    }
  });
  btnVectors.addEventListener('click', () => {
    const on = btnVectors.classList.toggle('on');
    session?.toggleVectors(on);
  });
  btnSlice.addEventListener('click', () => {
    const on = btnSlice.classList.toggle('on');
    session?.toggleSlice(on);
  });
  btnRacks.addEventListener('click', () => {
    const on = btnRacks.classList.toggle('on');
    session?.toggleRacks(on);
  });
  sliceAxisSel.addEventListener('change', () => {
    const axis = Number(sliceAxisSel.value) as 0 | 1 | 2;
    const g = session?.solver?.scene.grid;
    if (g) {
      const dimMax = axis === 0 ? g.nx - 2 : axis === 1 ? g.ny - 2 : g.nz - 2;
      sliceRange.max = String(dimMax);
      sliceRange.value = String(Math.floor(dimMax / 2));
      session?.setSlice(axis, Math.floor(dimMax / 2));
    }
  });
  sliceRange.addEventListener('input', () => {
    const axis = Number(sliceAxisSel.value) as 0 | 1 | 2;
    session?.setSlice(axis, parseInt(sliceRange.value, 10));
  });

  (root as unknown as { cleanup?: () => void }).cleanup = () => session?.stop();
}
