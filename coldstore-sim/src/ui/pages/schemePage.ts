import { store } from '../../store';
import { barChart, clear, h, lineChart } from '../dom';
import { evaluateScheme } from '../../sim/energyModel';
import { humiditySweep, defaultFrostParams } from '../../sim/frostModel';
import type { Warehouse } from '../../types';

export function renderSchemePage(root: HTMLElement): void {
  clear(root);
  if (store.warehouses.length === 0) {
    root.append(h('div', { class: 'empty' }, '暂无库房方案'));
    return;
  }

  const rows = store.warehouses.map((w) => evaluateScheme(w));
  const colors = ['#4da3ff', '#36d1c4', '#ffb020', '#ff5560', '#a78bfa'];

  const wrap = h('div', { style: 'flex:1;overflow-y:auto;padding:4px 2px' });

  // ---- 汇总表 ----
  wrap.append(h('div', { class: 'card' },
    h('h2', {}, '风机布置方案能耗对比'),
    h('table', {},
      h('thead', {}, h('tr', {},
        h('th', {}, '库房 / 方案'),
        h('th', { class: 'num' }, '风机数'),
        h('th', { class: 'num' }, '总风量 m³/h'),
        h('th', { class: 'num' }, '风机功率 kW'),
        h('th', { class: 'num' }, '围护漏热 kW'),
        h('th', { class: 'num' }, '货物热 kW'),
        h('th', { class: 'num' }, '制冷负荷 kW'),
        h('th', { class: 'num' }, '压缩机 kW'),
        h('th', { class: 'num' }, '周化霜次数'),
        h('th', { class: 'num' }, '最差换热系数'),
        h('th', { class: 'num' }, '日电耗 kWh')
      )),
      h('tbody', {}, ...rows.map((r, idx) => h('tr', {},
        h('td', {}, h('span', { style: `display:inline-block;width:9px;height:9px;border-radius:50%;background:${colors[idx]};margin-right:7px` }), r.warehouseName),
        h('td', { class: 'num' }, String(r.fanCount)),
        h('td', { class: 'num' }, r.totalFlowM3H.toLocaleString()),
        h('td', { class: 'num' }, r.fanPowerKW.toFixed(1)),
        h('td', { class: 'num' }, r.envelopeLeakKW.toFixed(2)),
        h('td', { class: 'num' }, r.cargoLoadKW.toFixed(2)),
        h('td', { class: 'num' }, r.coolingLoadKW.toFixed(2)),
        h('td', { class: 'num' }, r.compressorKW.toFixed(2)),
        h('td', { class: 'num' }, h('span', { class: `badge ${r.weeklyDefrosts >= 15 ? 'danger' : r.weeklyDefrosts >= 8 ? 'warn' : 'ok'}` }, String(r.weeklyDefrosts))),
        h('td', { class: 'num' }, r.worstCapacityFactor.toFixed(2)),
        h('td', { class: 'num' }, h('strong', { style: 'color:var(--accent-2)' }, r.dailyKWh.toFixed(1)))
      )))
    )
  ));

  // ---- 图表 ----
  const chart1 = h('canvas', { class: 'chart' }) as HTMLCanvasElement;
  const chart2 = h('canvas', { class: 'chart' }) as HTMLCanvasElement;
  const chart3 = h('canvas', { class: 'chart' }) as HTMLCanvasElement;
  wrap.append(
    h('div', { class: 'card', style: 'margin-top:14px' },
      h('h2', {}, '日均电耗对比（kWh/天）'), chart1),
    h('div', { class: 'card', style: 'margin-top:14px' },
      h('h2', {}, '各方案单位库容电耗（kWh/m³·天，越低越优）'), chart2),
    h('div', { class: 'card', style: 'margin-top:14px' },
      h('h2', {}, '湿度—结霜速率曲线对比（验证布置方案对结霜的影响）'), chart3)
  );

  requestAnimationFrame(() => {
    barChart(chart1, rows.map((r, i) => ({
      label: r.warehouseName.split('·')[0] + '库',
      value: r.dailyKWh,
      color: colors[i]
    })), { yLabel: 'kWh/天' });

    barChart(chart2, rows.map((r, i) => {
      const wh = store.warehouses.find((w) => w.id === r.warehouseId)!;
      const vol = wh.length * wh.width * wh.height;
      return {
        label: r.warehouseName.split('·')[0] + '库',
        value: r.dailyKWh / vol,
        color: colors[i]
      };
    }), { yLabel: 'kWh/m³' });

    // 各库在自身湿度工况下的结霜速率曲线
    const series = store.warehouses.map((wh: Warehouse, i: number) => {
      const fp = defaultFrostParams(
        wh.fans.reduce((s, f) => s + f.flowRateM3H, 0) / 3600 / (wh.fans.length * 1.6),
        wh.fans[0]?.supplyTempC ?? wh.setTempC - 4
      );
      const sweep = humiditySweep(wh.setTempC, fp, [50, 60, 70, 75, 80, 85, 90, 95]);
      return {
        points: sweep.map((s) => ({ x: s.humidity, y: s.rateMmPerH })),
        color: colors[i],
        label: `${wh.name.split('·')[0]}库 (${wh.setTempC}℃)`
      };
    });
    lineChart(chart3, series, { xLabel: '相对湿度 %RH', yLabel: '结霜速率 mm/h' });
  });

  // ---- 结论卡 ----
  const best = [...rows].sort((a, b) => a.dailyKWh / volumeOf(a.warehouseId) - b.dailyKWh / volumeOf(b.warehouseId))[0];
  const worstDefrost = [...rows].sort((a, b) => b.weeklyDefrosts - a.weeklyDefrosts)[0];
  wrap.append(h('div', { class: 'card', style: 'margin-top:14px' },
    h('h2', {}, '分析结论'),
    h('ul', { style: 'line-height:2;color:var(--muted);padding-left:20px;margin:8px 0' },
      h('li', {}, `单位库容电耗最优：`, h('strong', { style: 'color:var(--ok)' }, best.warehouseName),
        `（${(best.dailyKWh / volumeOf(best.warehouseId)).toFixed(3)} kWh/m³·天）`),
      h('li', {}, `化霜最频繁：`, h('strong', { style: 'color:var(--danger)' }, worstDefrost.warehouseName),
        `（每周 ${worstDefrost.weeklyDefrosts} 次），高湿度 + 低蒸发温度使结霜驱动力 Δρ 增大，应优先考虑除湿或加大翅片间距`),
      h('li', {}, `分布式风机缩短送风距离，货架深处风速更均匀，可减少通风死角导致的货位超标，但装机功率上升需要权衡`),
      h('li', {}, `所有方案的结霜速率均随湿度单调上升，降低库内湿度 10%RH 通常可将化霜频次减少 30%~50%`)
    )
  ));

  function volumeOf(id: string): number {
    const wh = store.warehouses.find((w) => w.id === id)!;
    return wh.length * wh.width * wh.height;
  }

  root.append(wrap);
  (root as unknown as { cleanup?: () => void }).cleanup = () => undefined;
}
