// 应用外壳：侧边导航 + 库房选择 + 页面路由
import type { PageId } from '../state/store.ts';
import { getState, setActive, setPage, subscribe } from '../state/store.ts';
import { h } from './widgets.ts';
import { renderWarehousePage } from './pages/warehouse.ts';
import { renderRackPage } from './pages/rack.ts';
import { renderFanPage } from './pages/fan.ts';
import { renderAirflowPage } from './pages/airflow.ts';
import { renderFrostPage } from './pages/frost.ts';
import { renderSchemePage } from './pages/scheme.ts';

const NAV: [PageId, string, string][] = [
  ['warehouse', '库房', '🏗'],
  ['rack', '货架', '🗄'],
  ['fan', '冷风机', '🌀'],
  ['airflow', '气流仿真', '🌬'],
  ['frost', '结霜分析', '❄'],
  ['scheme', '方案对比', '📊'],
];

export function mountApp(root: HTMLElement): () => void {
  const pageHost = h('div', { class: 'page-host' });
  const nav = h('nav', { class: 'side-nav' });
  const selector = h('select', { class: 'scheme-selector' }) as HTMLSelectElement;
  const gpuBadge = h('div', { class: 'gpu-badge' });

  const render = () => {
    const state = getState();
    // 导航
    nav.replaceChildren(
      h('div', { class: 'brand' }, h('strong', {}, '冷库气流结霜仿真'), h('small', {}, 'WebGPU · LBM · TS')),
      selector,
      ...NAV.map(([id, label, icon]) =>
        h('button', {
          class: state.page === id ? 'nav-item active' : 'nav-item',
          onClick: () => setPage(id),
        }, h('span', { class: 'nav-icon' }, icon), label)),
      gpuBadge,
    );
    // 库房下拉
    selector.replaceChildren(...state.schemes.map((s) =>
      h('option', { value: s.id, ...(s.id === state.activeId ? { selected: true } : {}) }, s.name)));
    gpuBadge.replaceChildren(state.gpuAvailable
      ? h('span', { class: 'badge ok' }, '● WebGPU 可用')
      : h('span', { class: 'badge bad' }, '● WebGPU 不可用'));

    // 页面（气流/结霜页保留状态成本高，切换即重建）
    const renderers: Record<PageId, () => HTMLElement> = {
      warehouse: renderWarehousePage,
      rack: renderRackPage,
      fan: renderFanPage,
      airflow: renderAirflowPage,
      frost: renderFrostPage,
      scheme: renderSchemePage,
    };
    pageHost.replaceChildren(renderers[state.page]());
  };

  selector.addEventListener('change', () => setActive(selector.value));
  const unsub = subscribe(render);
  root.append(h('div', { class: 'layout' }, nav, pageHost));
  return unsub;
}
