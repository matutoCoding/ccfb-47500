// 页面三：冷风机（风量、出风温度、安装位置与方向，可增删）
import type { FanSpec, Vec3 } from '../../types.ts';
import { activeScheme, saveScheme } from '../../state/store.ts';
import { button, field, h, numberInput, select, slider, statCard } from '../widgets.ts';

function norm(v: Vec3): Vec3 {
  const l = Math.hypot(v.x, v.y, v.z) || 1;
  return { x: v.x / l, y: v.y / l, z: v.z / l };
}

export function renderFanPage(): HTMLElement {
  const s = activeScheme();
  const work = structuredClone(s);
  const wrap = h('div', { class: 'page' });
  const stats = h('div', { class: 'stat-row' });

  const refreshStats = () => {
    const totalAir = work.fans.reduce((a, f) => a + f.airflow, 0);
    const totalPower = work.fans.reduce((a, f) => a + f.powerKw, 0);
    const volume = work.inner.x * work.inner.y * work.inner.z;
    const ach = totalAir / volume;
    stats.replaceChildren(
      statCard('风机数量', `${work.fans.length} 台`),
      statCard('总风量', `${totalAir.toLocaleString()} m³/h`),
      statCard('换气次数', `${ach.toFixed(1)} 次/h`, ach < 30 ? 'warn' : 'good'),
      statCard('风机总功率', `${totalPower.toFixed(1)} kW`),
    );
  };

  const fanCard = (fan: FanSpec, index: number): HTMLElement => {
    const speed = (fan.airflow / 3600) / fan.outletArea;
    const card = h('section', { class: 'card fan-card' },
      h('h3', {}, `风机 ${index + 1} · ${fan.id}`),
      field('风量', slider(fan.airflow, 2000, 16000, 100, ' m³/h', (v) => {
        fan.airflow = v; refreshStats(); speedOut.textContent = `出风口风速 ${((v / 3600) / fan.outletArea).toFixed(2)} m/s`;
      })),
      field('出风温度', slider(fan.supplyTemp, -32, 2, 1, ' ℃', (v) => { fan.supplyTemp = v; })),
      field('出风口有效面积', slider(fan.outletArea, 0.1, 0.8, 0.02, ' m²', (v) => {
        fan.outletArea = v; speedOut.textContent = `出风口风速 ${((fan.airflow / 3600) / v).toFixed(2)} m/s`;
      })),
      field('制冷量 / 输入功率', h('div', { class: 'inline' },
        numberInput(fan.coolingKw, 0.5, (v) => { fan.coolingKw = v; }),
        h('span', {}, ' / '),
        numberInput(fan.powerKw, 0.1, (v) => { fan.powerKw = v; refreshStats(); }),
        h('span', { class: 'hint' }, 'kW')),
      ),
      h('h4', {}, '安装位置（米）'),
      h('div', { class: 'inline3' },
        field('x', numberInput(fan.position.x, 0.1, (v) => { fan.position.x = v; })),
        field('y', numberInput(fan.position.y, 0.1, (v) => { fan.position.y = v; })),
        field('z', numberInput(fan.position.z, 0.1, (v) => { fan.position.z = v; })),
      ),
      field('出风方向预设', select(
        `${Math.sign(fan.direction.x)}|${Math.sign(fan.direction.y)}|${Math.sign(fan.direction.z)}`,
        [
          ['1|0|0', '沿 +x 水平送风'],
          ['-1|0|0', '沿 -x 水平送风'],
          ['0|0|1', '沿 +z 水平送风'],
          ['0|0|-1', '沿 -z 水平送风'],
          ['0|-1|0', '垂直向下（顶置）'],
          ['1|-1|0', '+x 带 8% 下倾'],
        ],
        (v) => {
          const [x, y, z] = v.split('|').map(Number);
          fan.direction = norm({ x, y: y === -1 && x !== 0 ? -0.08 : y, z });
        })),
      h('div', { class: 'inline3' },
        field('dir x', numberInput(fan.direction.x, 0.1, (v) => { fan.direction = norm({ ...fan.direction, x: v }); })),
        field('dir y', numberInput(fan.direction.y, 0.1, (v) => { fan.direction = norm({ ...fan.direction, y: v }); })),
        field('dir z', numberInput(fan.direction.z, 0.1, (v) => { fan.direction = norm({ ...fan.direction, z: v }); })),
      ),
    );
    const speedOut = h('div', { class: 'hint' }, `出风口风速 ${speed.toFixed(2)} m/s`);
    card.append(speedOut);
    if (work.fans.length > 1) {
      card.append(button('删除该风机', () => {
        work.fans = work.fans.filter((f) => f.id !== fan.id);
        rebuild();
      }));
    }
    return card;
  };

  const rebuild = () => {
    refreshStats();
    wrap.replaceChildren(
      h('h2', {}, '冷风机配置'),
      h('p', { class: 'sub' }, '风量除以出风口面积得到射流速度，作为 LBM 速度边界；出风温度同时驱动温度场和霜层表面温差。'),
      stats,
      h('div', { class: 'grid2' }, ...work.fans.map((f, i) => fanCard(f, i))),
      h('div', { class: 'actions' },
        button('＋ 新增风机', () => {
          work.fans.push({
            id: `F${Date.now().toString(36)}`,
            airflow: 8000, supplyTemp: work.setTemp - 4,
            position: { x: work.inner.x / 2, y: work.inner.y - 1, z: work.inner.z / 2 },
            direction: { x: 0, y: -1, z: 0 },
            outletArea: 0.36, coolingKw: 18, powerKw: 2.2,
          });
          rebuild();
        }),
        button('保存全部风机参数', () => saveScheme(work), true),
      ),
    );
  };
  rebuild();
  return wrap;
}
