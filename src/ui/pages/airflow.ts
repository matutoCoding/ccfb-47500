// 页面四：气流仿真（3D 风速矢量 + 温度切片 + 开门热侵入 + FPS）
import { initWebGPU } from '../../gpu/device.ts';
import { SceneRenderer, type RenderOptions } from '../../render/SceneRenderer.ts';
import { SimController } from '../../sim/SimController.ts';
import { activeScheme } from '../../state/store.ts';
import { button, h, select, slider, statCard } from '../widgets.ts';

export function renderAirflowPage(): HTMLElement {
  const scheme = activeScheme();
  const page = h('div', { class: 'page airflow' });

  const canvas = h('canvas', { class: 'sim-canvas' }) as HTMLCanvasElement;
  const toolbar = h('div', { class: 'toolbar' });
  const stats = h('div', { class: 'stat-row' });
  const log = h('div', { class: 'sim-log' });
  const say = (msg: string) => { log.textContent = msg; };

  page.append(
    h('h2', {}, '库内三维流场与温度场'),
    h('p', { class: 'sub' },
      'D3Q19 格子玻尔兹曼求解（WGSL compute），左键旋转 / 右键平移 / 滚轮缩放。渲染与求解解耦，旋转帧率不受仿真步影响。'),
    stats,
    h('div', { class: 'sim-layout' },
      canvas,
      h('div', { class: 'side-panel' }, toolbar),
    ),
    log,
  );

  const opts: RenderOptions = {
    showVectors: true, showSlice: true, sliceAxis: 'y', slicePos: 0.55, showRacks: true,
  };
  let sim: SimController | null = null;
  let renderer: SceneRenderer | null = null;
  let running = false;
  let cargoCount = 0;
  let fanCount = 0;
  let lineCount = 0;
  let arrowCount = 0;
  let sliceCount = 0;
  let readbackTimer = 0;
  let lastSnapshot: Awaited<ReturnType<SimController['snapshot']>> | null = null;

  function buildToolbar() {
    toolbar.replaceChildren(
      h('h3', {}, '仿真控制'),
      button('▶ 开始', () => { running = true; say('仿真运行中……'); }, true),
      button('⏸ 暂停', () => { running = false; }),
      button('单步 20 格子步', async () => {
        if (!sim) return;
        await sim.advance(20);
        await refreshSnapshot();
      }),
      h('hr'),
      h('h3', {}, '显示'),
      h('label', {}, h('input', {
        type: 'checkbox', checked: true,
        onChange: (e: Event) => { opts.showVectors = (e.target as HTMLInputElement).checked; },
      }), ' 风速矢量箭头'),
      h('label', {}, h('input', {
        type: 'checkbox', checked: true,
        onChange: (e: Event) => { opts.showSlice = (e.target as HTMLInputElement).checked; },
      }), ' 温度切片'),
      h('label', {}, '切片轴向 ',
        select(opts.sliceAxis, [['x', 'x 面'], ['y', 'y 面（水平）'], ['z', 'z 面']], (v) => {
          opts.sliceAxis = v as RenderOptions['sliceAxis'];
        })),
      h('label', {}, '切片位置',
        slider(opts.slicePos, 0.05, 0.95, 0.05, '', (v) => { opts.slicePos = v; })),
      h('hr'),
      h('h3', {}, '开门热侵入（叉车作业）'),
      button('开门（叉车进入）', () => {
        sim?.setDoor(true, 1);
        say('库门开启：环境热湿空气自门口侵入，观察温度切片与门口气流。');
      }),
      button('关门', () => {
        sim?.setDoor(false);
        say('库门关闭，库内流场逐步恢复。');
      }),
      h('div', { class: 'hint' }, '开门会同时抬升局部温度与等效湿度，结霜页可看到开门后的霜速增量。'),
      h('hr'),
      h('h3', {}, '网格'),
      h('div', { class: 'hint' },
        sim ? `${sim.geo.nx}×${sim.geo.ny}×${sim.geo.nz}（${(sim.geo.nx * sim.geo.ny * sim.geo.nz).toLocaleString()} 格），dx=${sim.geo.dx.toFixed(2)}m` : '初始化中…'),
    );
  }

  async function refreshSnapshot() {
    if (!sim || !renderer) return;
    lastSnapshot = await sim.snapshot(4);
    cargoCount = renderer.writeCargoInstances(lastSnapshot.cargo, scheme.cargoTempLimit);
    arrowCount = renderer.writeArrows(lastSnapshot.arrows);
    sliceCount = renderer.writeSlice(
      lastSnapshot.temperature, opts.sliceAxis, opts.slicePos,
      scheme.setTemp - 6, scheme.cargoTempLimit + 4,
    );
    const over = lastSnapshot.cargo.filter((c) => c.overLimit).length;
    const f0 = lastSnapshot.frost[0];
    stats.replaceChildren(
      statCard('渲染帧率', `${renderer.lastFps.toFixed(0)} FPS`, renderer.lastFps >= 40 ? 'good' : 'warn'),
      statCard('平均风速', `${lastSnapshot.stats.avgSpeed.toFixed(2)} m/s`),
      statCard('最大风速', `${lastSnapshot.stats.maxSpeed.toFixed(2)} m/s`),
      statCard('平均库温', `${lastSnapshot.stats.avgTemp.toFixed(1)} ℃`),
      statCard('超标货位', `${over}/${lastSnapshot.cargo.length}`, over > 0 ? 'warn' : 'good'),
      statCard('首机霜厚', f0 ? `${f0.thicknessMm.toFixed(2)} mm` : '—', f0 && f0.thicknessMm > 4 ? 'warn' : 'normal'),
    );
  }

  async function boot() {
    try {
      say('正在初始化 WebGPU 设备与 LBM 缓冲……');
      const gpu = await initWebGPU(canvas);
      sim = new SimController(gpu.device, scheme, 0.4);
      renderer = new SceneRenderer(gpu.device, gpu.context, gpu.format, canvas, sim.geo, scheme);
      fanCount = renderer.writeFanInstances();
      const lines = renderer.buildStaticLines();
      lineCount = renderer.writeLines(lines);
      buildToolbar();
      say('就绪。点“开始”推进仿真，或单步观察。');

      const loop = () => {
        requestAnimationFrame(loop);
        if (!renderer) return;
        renderer.render(canvas, cargoCount, fanCount, lineCount, arrowCount, sliceCount, opts);
      };
      loop();

      // 求解循环：每帧 2 个格子步，回读节流到 ~2Hz，保证旋转流畅（渲染独立 RAF）
      const simLoop = async () => {
        if (!running || !sim) return;
        await sim.advance(2);
        readbackTimer++;
        if (readbackTimer % 15 === 0) await refreshSnapshot();
        if (running) requestAnimationFrame(simLoop);
      };
      const simKick = () => { if (running) void simLoop(); };
      setInterval(simKick, 16);
      // 立即做一次初始回读
      await sim.advance(10);
      await refreshSnapshot();
    } catch (err) {
      say(`WebGPU 初始化失败：${(err as Error).message}。请使用 Chrome/Edge 113+ 并确认硬件加速已开启。`);
      toolbar.replaceChildren(h('div', { class: 'error' }, (err as Error).message));
    }
  }
  void boot();

  return page;
}
