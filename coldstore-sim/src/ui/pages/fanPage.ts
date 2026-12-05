import type { FanSpec, Vec3, Warehouse } from '../../types';
import { store } from '../../store';
import { clear, h, numField, selectField, toast } from '../dom';
import { SimSession } from '../../sim/simController';

const DIRS: [Vec3, string][] = [
  [{ x: 1, y: 0, z: 0 }, '+X 方向'],
  [{ x: -1, y: 0, z: 0 }, '−X 方向'],
  [{ x: 0, y: 0, z: 1 }, '+Z 方向'],
  [{ x: 0, y: 0, z: -1 }, '−Z 方向'],
  [{ x: 0, y: -1, z: 0 }, '垂直向下']
];

export function renderFanPage(root: HTMLElement): void {
  const wh = store.current;
  clear(root);
  if (!wh) {
    root.append(h('div', { class: 'empty' }, '请先选择库房'));
    return;
  }

  const draft: Warehouse = structuredClone(wh);
  let session: SimSession | null = null;
  const side = h('div', { class: 'side wide' });
  const canvas = h('canvas', { class: 'webgpu' }) as HTMLCanvasElement;
  const wrap = h('div', { class: 'canvas-wrap' }, canvas);
  const stage = h('div', { class: 'stage' },
    summaryCard(draft),
    wrap
  );

  function summaryCard(w: Warehouse): HTMLElement {
    const totalFlow = w.fans.reduce((s, f) => s + f.flowRateM3H, 0);
    const totalPower = w.fans.reduce((s, f) => s + f.powerKW, 0);
    const turnover = totalFlow / (w.length * w.width * w.height);
    return h('div', { class: 'card' }, h('div', { class: 'stats-grid' },
      stat('风机数量', String(w.fans.length), '台'),
      stat('总风量', totalFlow.toFixed(0), 'm³/h'),
      stat('总装机功率', totalPower.toFixed(1), 'kW'),
      stat('换气次数', turnover.toFixed(1), '次/h')
    ));
  }
  function stat(k: string, v: string, suffix: string): HTMLElement {
    return h('div', { class: 'stat' }, h('div', { class: 'k' }, k), h('div', { class: 'v' }, v, h('small', {}, ' ' + suffix)));
  }

  const fanList = h('div', {});

  function renderFanBlock(fan: FanSpec): void {
    const block = h('div', { class: 'fan-block' });
    block.append(h('div', { class: 'fan-head' },
      h('strong', {}, fan.name),
      h('button', {
        class: 'danger',
        onclick: () => {
          if (draft.fans.length <= 1) return toast('至少保留一台风机');
          draft.fans = draft.fans.filter((f) => f.id !== fan.id);
          rebuild();
        }
      }, '删除')
    ));
    block.append(numField('风量（m³/h）', fan.flowRateM3H, (v) => { fan.flowRateM3H = v; refreshSummary(); }, { min: 1000, max: 60000, step: 500 }));
    block.append(numField('出风温度（℃）', fan.supplyTempC, (v) => { fan.supplyTempC = v; }, { min: -40, max: 0 }));
    block.append(numField('位置 X（m）', fan.position.x, (v) => { fan.position.x = v; }, { min: 0.5, max: draft.length - 0.5 }));
    block.append(numField('位置 Y（m）', fan.position.y, (v) => { fan.position.y = v; }, { min: 1, max: draft.height - 0.5 }));
    block.append(numField('位置 Z（m）', fan.position.z, (v) => { fan.position.z = v; }, { min: 0.5, max: draft.width - 0.5 }));
    const dirLabel = DIRS.find(([d]) => d.x === fan.direction.x && d.y === fan.direction.y && d.z === fan.direction.z)?.[1] ?? DIRS[3][1];
    block.append(selectField('出风朝向', dirLabel,
      DIRS.map(([, label]) => [label, label] as [string, string]),
      (label) => {
        const found = DIRS.find(([, t]) => t === label);
        if (found) fan.direction = { ...found[0] };
      }));
    block.append(numField('风口边长（m）', fan.outletSize, (v) => { fan.outletSize = v; }, { min: 0.3, max: 1.5, step: 0.05 }));
    block.append(numField('风机功率（kW）', fan.powerKW, (v) => { fan.powerKW = v; }, { min: 0.5, max: 15, step: 0.1 }));
    block.append(numField('制冷 COP', fan.cop, (v) => { fan.cop = v; }, { min: 1, max: 4, step: 0.1 }));
    fanList.append(block);
  }

  function rebuild(): void {
    clear(fanList);
    draft.fans.forEach(renderFanBlock);
    refreshSummary();
  }
  function refreshSummary(): void {
    stage.querySelector('.card')?.replaceWith(summaryCard(draft));
  }

  side.append(h('h2', {}, '冷风机配置'));
  side.append(fanList);
  side.append(h('div', { class: 'btn-row' },
    h('button', {
      onclick: () => {
        const n = draft.fans.length + 1;
        draft.fans.push({
          id: `fan-${Date.now().toString(36)}`,
          name: `${n}#风机`,
          flowRateM3H: 12000,
          supplyTempC: draft.setTempC - 4,
          position: { x: draft.length / 2, y: draft.height - 0.8, z: draft.width / 2 },
          direction: { x: 0, y: 0, z: -1 },
          outletSize: 0.75,
          powerKW: 2.5,
          cop: 2
        });
        rebuild();
      }
    }, '＋ 添加风机'),
    h('button', {
      class: 'primary',
      onclick: () => {
        for (const f of draft.fans) {
          if (f.position.x > draft.length || f.position.y > draft.height || f.position.z > draft.width) {
            return toast('存在风机位置超出库房边界');
          }
        }
        draft.updatedAt = Date.now();
        void store.save(draft).then(() => toast('风机配置已保存'));
      }
    }, '保存配置'),
    h('button', {
      onclick: () => {
        session?.stop();
        session = new SimSession(canvas, draft);
        void session.start();
      }
    }, '重启仿真预览')
  ));

  root.append(side, stage);
  rebuild();
  session = new SimSession(canvas, draft);
  session.start().catch((e: Error) => {
    wrap.replaceChildren(h('div', { class: 'gpu-error' }, h('strong', {}, 'WebGPU 不可用：'), document.createTextNode(e.message)));
  });
  (root as unknown as { cleanup?: () => void }).cleanup = () => session?.stop();
}
