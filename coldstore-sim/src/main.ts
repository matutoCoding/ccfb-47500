import './styles.css';
import { store } from './store';
import { dispatchRoute, navigate, routerInit } from './router';
import { h, clear } from './ui/dom';
import { createBlankWarehouse } from './data/seedWarehouses';
import { renderWarehousePage } from './ui/pages/warehousePage';
import { renderRackPage } from './ui/pages/rackPage';
import { renderFanPage } from './ui/pages/fanPage';
import { renderAirflowPage } from './ui/pages/airflowPage';
import { renderDoorPage } from './ui/pages/doorPage';
import { renderFrostPage } from './ui/pages/frostPage';
import { renderSchemePage } from './ui/pages/schemePage';

const NAV: [string, string, string][] = [
  ['/warehouse', '库房', '🏠'],
  ['/rack', '货架', '🗄️'],
  ['/fan', '冷风机', '🌀'],
  ['/airflow', '气流仿真', '🌬️'],
  ['/door', '开门侵入', '🚪'],
  ['/frost', '结霜分析', '❄️'],
  ['/scheme', '方案对比', '📊']
];

let pageRoot: HTMLElement;
let currentCleanup: (() => void) | null = null;

function renderShell(): void {
  const app = document.querySelector<HTMLElement>('#app')!;
  clear(app);

  const whSelect = h('select', {
    onchange: (e: Event) => store.select((e.target as HTMLSelectElement).value)
  }, ...store.warehouses.map((w) =>
    h('option', { value: w.id, ...(w.id === store.currentId ? { selected: true } : {}) }, w.name)
  )) as HTMLSelectElement;

  const nav = h('nav', { class: 'nav' },
    ...NAV.map(([path, label, icon]) =>
      h('a', {
        href: `#${path}`,
        class: location.hash.startsWith(path) ? 'active' : ''
      }, `${icon} ${label}`)
    )
  );

  const header = h('header', { class: 'app-header' },
    h('h1', {}, h('span', { class: 'snow' }, '❄'), ' 立体冷库气流与结霜仿真'),
    nav,
    h('div', { class: 'wh-selector' },
      h('span', { style: 'color:var(--muted);font-size:12.5px' }, '当前库房'),
      whSelect,
      h('button', {
        onclick: () => {
          const blank = createBlankWarehouse();
          void store.save(blank).then(() => {
            navigate('/warehouse');
            renderShell();
          });
        }
      }, '＋ 新建'),
      h('button', {
        onclick: () => {
          const cur = store.current;
          if (!cur) return;
          void store.duplicate(cur.id).then(() => renderShell());
        }
      }, '复制')
    )
  );

  pageRoot = h('main', {});
  app.append(header, pageRoot);

  store.subscribe(() => {
    // 库房切换时刷新选择框并重建当前页
    whSelect.replaceChildren(...store.warehouses.map((w) =>
      h('option', { value: w.id, ...(w.id === store.currentId ? { selected: true } : {}) }, w.name)
    ));
    mountCurrent();
  });
}

const RENDERERS: Record<string, (root: HTMLElement) => void> = {
  '/warehouse': renderWarehousePage,
  '/rack': renderRackPage,
  '/fan': renderFanPage,
  '/airflow': renderAirflowPage,
  '/door': renderDoorPage,
  '/frost': renderFrostPage,
  '/scheme': renderSchemePage
};

function mountCurrent(): void {
  currentCleanup?.();
  currentCleanup = null;
  const { path } = dispatchRoute();
  clear(pageRoot);
  const renderer = RENDERERS[path] ?? renderWarehousePage;
  renderer(pageRoot);
  currentCleanup = (pageRoot as unknown as { cleanup?: () => void }).cleanup ?? null;

  document.querySelectorAll('.nav a').forEach((a) => {
    a.classList.toggle('active', (a as HTMLAnchorElement).hash === `#${path}`);
  });
}

async function bootstrap(): Promise<void> {
  await store.load();
  routerInit(() => mountCurrent());
  renderShell();
  if (!location.hash) location.hash = '/warehouse';
  mountCurrent();
}

void bootstrap();
