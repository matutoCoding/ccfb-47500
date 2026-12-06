// 页面二：货架（排数、层数、货位数、堆码方式、货位尺寸）
import { buildGeometry } from '../../core/geometry.ts';
import type { StackMode } from '../../types.ts';
import { activeScheme, saveScheme } from '../../state/store.ts';
import { button, field, h, select, slider, statCard } from '../widgets.ts';

export function renderRackPage(): HTMLElement {
  const s = activeScheme();
  const work = structuredClone(s);
  const stats = h('div', { class: 'stat-row' });

  const refresh = () => {
    const g = buildGeometry(work, 0.4);
    const slots = work.racks.rows * work.racks.levels * work.racks.baysPerRow;
    const solidCount = g.rackSolid.reduce((a, b) => a + b, 0);
    const footprint = work.racks.rows * work.racks.slotWidth *
      work.racks.baysPerRow * work.racks.slotDepth;
    stats.replaceChildren(
      statCard('货位总数', `${slots} 个`),
      statCard('货架占地', `${footprint.toFixed(1)} m²`),
      statCard('货架固体格', `${solidCount.toLocaleString()} 格`),
      statCard('堆码方式',
        work.racks.stackMode === 'bulk' ? '散装（少缝）' :
        work.racks.stackMode === 'pallet' ? '托盘（10cm 缝）' : '留槽（竖向风道）'),
    );
  };
  refresh();

  const r = work.racks;
  return h('div', { class: 'page' },
    h('h2', {}, '货架与堆码'),
    h('p', { class: 'sub' }, '货架几何直接生成 LBM 固体遮罩；留槽模式会跳过部分格子形成竖向通风槽，改善深处风速。'),
    h('div', { class: 'grid2' },
      h('section', { class: 'card' },
        h('h3', {}, '布局'),
        field('货架排数（x 向并排）', slider(r.rows, 1, 8, 1, ' 排', (v) => { r.rows = v; refresh(); })),
        field('层数（y 向）', slider(r.levels, 2, 7, 1, ' 层', (v) => { r.levels = v; refresh(); })),
        field('每排货位数（z 向）', slider(r.baysPerRow, 3, 14, 1, ' 位', (v) => { r.baysPerRow = v; refresh(); })),
      ),
      h('section', { class: 'card' },
        h('h3', {}, '货位尺寸（米）'),
        field('货位宽', slider(r.slotWidth, 1.2, 3.2, 0.1, ' m', (v) => { r.slotWidth = v; refresh(); })),
        field('层高', slider(r.slotHeight, 1.0, 2.4, 0.05, ' m', (v) => { r.slotHeight = v; refresh(); })),
        field('货位深', slider(r.slotDepth, 1.0, 2.4, 0.1, ' m', (v) => { r.slotDepth = v; refresh(); })),
      ),
      h('section', { class: 'card' },
        h('h3', {}, '货物堆码方式'),
        field('堆码', select<StackMode>(r.stackMode, [
          ['bulk', '散装：货位填满，仅 2cm 缝隙（最易出现死角）'],
          ['pallet', '托盘：标准托盘，留 10cm 操作缝'],
          ['slotted', '留槽：每 3 格留一条竖向通风槽'],
        ], (v) => { r.stackMode = v; refresh(); })),
        h('div', { class: 'hint' },
          '散装模式固体占比最高，冷风机射流难以穿透；切换到留槽可在气流页对比货架深处的风速变化。'),
      ),
    ),
    stats,
    h('div', { class: 'actions' },
      button('保存货架方案', () => saveScheme(work), true),
    ),
  );
}
