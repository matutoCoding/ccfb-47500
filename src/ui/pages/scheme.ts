// 页面六：方案对比（不同风机布置的周能耗、化霜次数、超标货位占比）
import { buildGeometry } from '../../core/geometry.ts';
import { advanceFrost, createFrostState } from '../../core/frost.ts';
import { weeklyEnergy, type WeeklyEnergy } from '../../core/energy.ts';
import { evaluateCargo } from '../../core/geometry.ts';
import type { SchemeEnergyRow, Storehouse } from '../../types.ts';
import { getState, saveScheme } from '../../state/store.ts';
import { button, h, lineChart, statCard } from '../widgets.ts';

/** 不依赖 GPU 的快速评估：用一维射流衰减估计货位温度，供方案页批量对比 */
function estimateOverLimit(scheme: Storehouse): number {
  const g = buildGeometry(scheme, 0.5);
  const temp = new Float32Array(g.nx * g.ny * g.nz).fill(scheme.setTemp);
  // 每个风机沿出风方向做射流温度/速度衰减（经验：风速 ∝ 1/(1+0.12·x/d)）
  for (const fan of scheme.fans) {
    const ci = Math.round(fan.position.x / (scheme.inner.x / g.nx));
    const cj = Math.round(fan.position.y / (scheme.inner.y / g.ny));
    const ck = Math.round(fan.position.z / (scheme.inner.z / g.nz));
    const l = Math.hypot(fan.direction.x, fan.direction.y, fan.direction.z) || 1;
    const dxn = fan.direction.x / l;
    const dyn = fan.direction.y / l;
    const dzn = fan.direction.z / l;
    for (let step = 1; step < 40; step++) {
      const i = ci + Math.round(dxn * step);
      const j = Math.max(1, Math.min(g.ny - 2, cj + Math.round(dyn * step)));
      const k = ck + Math.round(dzn * step);
      if (i <= 0 || k <= 0 || i >= g.nx - 1 || k >= g.nz - 1) break;
      const decay = 1 / (1 + 0.12 * step);
      const c = i + g.nx * (k + g.nz * j);
      // 射流覆盖区温度趋近供风温度，死角趋近环境渗透温升
      const target = fan.supplyTemp + (scheme.setTemp - fan.supplyTemp) * (1 - decay);
      temp[c] = Math.min(temp[c], target);
      // 横向扩散一层
      for (const off of [-1, 1]) {
        const c2 = c + off;
        if (c2 >= 0 && c2 < temp.length) temp[c2] = (temp[c2] + target) / 2;
      }
    }
  }
  // 未被射流覆盖的流体格按保温渗透回温
  for (let c = 0; c < temp.length; c++) {
    if (g.solid[c]) continue;
    if (temp[c] === scheme.setTemp) temp[c] = scheme.setTemp + 2.5;
  }
  const cargo = evaluateCargo(g, temp, scheme.cargoTempLimit);
  const over = cargo.filter((c) => c.overLimit).length;
  return (over / Math.max(1, cargo.length)) * 100;
}

function evaluateScheme(scheme: Storehouse): { row: SchemeEnergyRow; weekly: WeeklyEnergy } {
  // 跑一周 168h 霜层
  const frost = scheme.fans.map((f) => {
    let st = createFrostState(f.id);
    for (let hour = 0; hour < 168; hour++) {
      st = advanceFrost(st, {
        airTempC: scheme.setTemp,
        humidityRh: scheme.humidityRh,
        surfaceTempC: f.supplyTemp - 6,
        faceVelocity: 3,
        dtHours: 1,
      }, 28).state;
    }
    return st;
  });
  const weekly = weeklyEnergy({
    scheme, frost,
    doorOpeningsPerWeek: 14, doorSecondsEach: 45, tripsEach: 2,
  });
  const overLimitPct = estimateOverLimit(scheme);
  return {
    weekly,
    row: {
      schemeId: scheme.id,
      schemeName: scheme.name,
      fanCount: scheme.fans.length,
      fanWeekKwh: weekly.fanWeekKwh,
      coolingWeekKwh: weekly.coolingWeekKwh,
      defrostWeekKwh: weekly.defrostWeekKwh,
      totalWeekKwh: weekly.totalWeekKwh,
      defrostCount: weekly.defrostCount,
      avgFrostMm: weekly.avgFrostMm,
      overLimitPct,
    },
  };
}

export function renderSchemePage(): HTMLElement {
  const state = getState();
  const page = h('div', { class: 'page' });
  const results = state.schemes.map(evaluateScheme);
  const best = results.reduce((a, b) => a.row.totalWeekKwh <= b.row.totalWeekKwh ? a : b);

  const table = h('table', { class: 'scheme-table' });
  const head = h('thead', {}, h('tr', {},
    ...['方案', '风机', '风机电耗', '制冷电耗', '化霜电耗', '周总电耗', '化霜次数', '平均霜厚', '超标货位'].map((t) => h('th', {}, t)),
  ));
  const body = h('tbody');
  for (const { row } of results) {
    const isBest = row.schemeId === best.row.schemeId;
    body.append(h('tr', { class: isBest ? 'best' : '' },
      h('td', {}, row.schemeName + (isBest ? ' 🏆' : '')),
      h('td', {}, `${row.fanCount} 台`),
      h('td', {}, `${row.fanWeekKwh.toFixed(0)}`),
      h('td', {}, `${row.coolingWeekKwh.toFixed(0)}`),
      h('td', { class: row.defrostWeekKwh > 300 ? 'warn-text' : '' }, `${row.defrostWeekKwh.toFixed(0)}`),
      h('td', { class: 'strong' }, `${row.totalWeekKwh.toFixed(0)} kWh`),
      h('td', { class: row.defrostCount > 8 ? 'warn-text' : '' }, `${row.defrostCount}`),
      h('td', {}, `${row.avgFrostMm.toFixed(2)} mm`),
      h('td', { class: row.overLimitPct > 15 ? 'warn-text' : 'good-text' }, `${row.overLimitPct.toFixed(1)}%`),
    ));
  }
  table.append(head, body);

  const costSeries = [
    {
      name: '风机', color: '#4fc3f7',
      points: results.map((r, i) => ({ x: i + 1, y: r.row.fanWeekKwh })),
    },
    {
      name: '制冷', color: '#81c784',
      points: results.map((r, i) => ({ x: i + 1, y: r.row.coolingWeekKwh })),
    },
    {
      name: '化霜', color: '#ef5350',
      points: results.map((r, i) => ({ x: i + 1, y: r.row.defrostWeekKwh })),
    },
  ];

  const saving = results.length > 1
    ? Math.max(...results.map((r) => r.row.totalWeekKwh)) - Math.min(...results.map((r) => r.row.totalWeekKwh))
    : 0;

  page.append(
    h('h2', {}, '风机布置方案对比'),
    h('p', { class: 'sub' },
      '所有方案按统一边界评估：每周 168h 连续运行、开门 14 次×45s、叉车 2 趟/次。霜层模型逐小时积分，化霜阈值 6mm。'),
    h('div', { class: 'stat-row' },
      statCard('参评方案', `${results.length} 座`),
      statCard('最优周电耗', `${best.row.totalWeekKwh.toFixed(0)} kWh`, 'good'),
      statCard('方案间节电空间', `${saving.toFixed(0)} kWh/周`, saving > 0 ? 'warn' : 'normal'),
      statCard('预计年节电', `${(saving * 52).toFixed(0)} kWh/年`),
    ),
    h('section', { class: 'card' }, table),
    h('section', { class: 'card' },
      h('h3', {}, '周电耗构成对比（kWh）'),
      lineChart(costSeries, { xLabel: '方案编号', yLabel: 'kWh' }),
    ),
    h('section', { class: 'card' },
      h('h3', {}, '结霜与温度风险'),
      lineChart([{
        name: '平均霜厚 mm', color: '#ffb74d',
        points: results.map((r, i) => ({ x: i + 1, y: r.row.avgFrostMm })),
      }, {
        name: '超标货位 %', color: '#ef5350',
        points: results.map((r, i) => ({ x: i + 1, y: r.row.overLimitPct })),
      }], { xLabel: '方案编号', yLabel: '值' }),
    ),
    h('div', { class: 'actions' },
      button('把最优方案另存为基线', async () => {
        const bestScheme = state.schemes.find((s) => s.id === best.row.schemeId);
        if (bestScheme) {
          const copy = structuredClone(bestScheme);
          copy.id = `wh-baseline-${Date.now().toString(36)}`;
          copy.name = `${bestScheme.name}（能耗基线）`;
          await saveScheme(copy);
        }
      }, true),
    ),
  );
  return page;
}
