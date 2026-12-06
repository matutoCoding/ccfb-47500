// 页面一：库房（长宽高、保温层、温湿度设定）
import { buildGeometry } from '../../core/geometry.ts';
import type { Storehouse } from '../../types.ts';
import { activeScheme, saveScheme } from '../../state/store.ts';
import { button, field, h, numberInput, select, slider, statCard } from '../widgets.ts';

export function renderWarehousePage(): HTMLElement {
  const s = activeScheme();
  const work = structuredClone(s);

  const stats = h('div', { class: 'stat-row' });
  const refreshStats = () => {
    const g = buildGeometry(work, 0.4);
    const surface = 2 * (work.inner.x * work.inner.y + work.inner.x * work.inner.z + work.inner.y * work.inner.z);
    const u = work.insulationLambda / work.insulationThickness;
    stats.replaceChildren(
      statCard('仿真网格', `${g.nx}×${g.ny}×${g.nz} = ${(g.nx * g.ny * g.nz).toLocaleString()} 格`),
      statCard('库体外表面积', `${surface.toFixed(1)} m²`),
      statCard('综合传热系数 K', `${u.toFixed(3)} W/(m²·K)`),
      statCard('日稳态传热', `${(u * surface * (work.ambientTemp - work.setTemp) * 24 / 1000).toFixed(1)} kWh`),
    );
  };
  refreshStats();

  const persist = () => saveScheme(work);

  const dim = (label: string, key: 'x' | 'y' | 'z', min: number, max: number) =>
    field(label, slider(work.inner[key], min, max, 0.5, ' m', (v) => {
      work.inner[key] = v; refreshStats();
    }));

  return h('div', { class: 'page' },
    h('h2', {}, '库房参数'),
    h('p', { class: 'sub' }, '库内净尺寸与保温层决定网格规模和围护传热负荷，改动后自动保存到 IndexedDB。'),
    h('div', { class: 'grid2' },
      h('section', { class: 'card' },
        h('h3', {}, '净空尺寸'),
        dim('长度（x 向）', 'x', 8, 40),
        dim('高度（y 向）', 'y', 4, 12),
        dim('宽度（z 向）', 'z', 6, 30),
      ),
      h('section', { class: 'card' },
        h('h3', {}, '保温层'),
        field('保温层厚度', slider(work.insulationThickness, 0.05, 0.3, 0.01, ' m', (v) => {
          work.insulationThickness = v; refreshStats();
        })),
        field('导热系数 λ', select(String(work.insulationLambda), [
          ['0.022', '0.022 聚氨酯优质板'],
          ['0.024', '0.024 聚氨酯常规板'],
          ['0.028', '0.028 聚苯板/岩棉'],
          ['0.04', '0.040 老旧保温'],
        ], (v) => { work.insulationLambda = Number(v); refreshStats(); })),
      ),
      h('section', { class: 'card' },
        h('h3', {}, '温湿度设定'),
        field('库温设定', slider(work.setTemp, -30, 5, 1, ' ℃', (v) => { work.setTemp = v; })),
        field('库内相对湿度', slider(work.humidityRh, 40, 98, 1, ' %RH', (v) => { work.humidityRh = v; })),
        field('外界环境温度', slider(work.ambientTemp, 10, 42, 1, ' ℃', (v) => { work.ambientTemp = v; refreshStats(); })),
        field('外界相对湿度', slider(work.ambientRh, 30, 99, 1, ' %RH', (v) => { work.ambientRh = v; })),
        field('货位温度上限（超标标红）', numberInput(work.cargoTempLimit, 1, (v) => { work.cargoTempLimit = v; })),
      ),
      h('section', { class: 'card' },
        h('h3', {}, '库门'),
        field('开门墙面', select(work.door.side, [
          ['south', '南墙'], ['north', '北墙'], ['west', '西墙'], ['east', '东墙'],
        ], (v) => { work.door.side = v as Storehouse['door']['side']; })),
        field('门中心沿墙坐标', numberInput(work.door.centerAlong, 0.1, (v) => { work.door.centerAlong = v; })),
        field('门宽', slider(work.door.width, 1.5, 4.5, 0.1, ' m', (v) => { work.door.width = v; })),
        field('门高', slider(work.door.height, 2.4, 4.5, 0.1, ' m', (v) => { work.door.height = v; })),
      ),
    ),
    stats,
    h('div', { class: 'actions' },
      button('保存方案', () => persist(), true),
      h('span', { class: 'hint' }, '滑块调整后点保存；几何修改将在气流页重建仿真网格。'),
    ),
  );
}
