import type { FrostParams, Warehouse } from '../../types';
import { store } from '../../store';
import { barChart, clear, h, lineChart, numField, selectField, toast } from '../dom';
import {
  defaultFrostParams,
  humiditySweep,
  simulateFrost
} from '../../sim/frostModel';
import { saturationVaporDensity, vaporDensity } from '../../sim/physics';

export function renderFrostPage(root: HTMLElement): void {
  const wh = store.current;
  clear(root);
  if (!wh) {
    root.append(h('div', { class: 'empty' }, '请先选择库房'));
    return;
  }

  const w: Warehouse = wh;
  const params: FrostParams = defaultFrostParams(
    w.fans.reduce((s, f) => s + f.flowRateM3H, 0) / 3600 / (w.fans.length * 1.6),
    w.fans[0]?.supplyTempC ?? w.setTempC - 4
  );
  let humidity = w.humidityRH;
  let runHours = 72;

  const side = h('div', { class: 'side' });
  const timeCard = h('div', { class: 'card' });
  const sweepCard = h('div', { class: 'card' });
  const driverCard = h('div', { class: 'card' });
  const stage = h('div', { class: 'stage' }, driverCard, timeCard, sweepCard);

  // ---------- 驱动力说明卡 ----------
  function renderDriver(): void {
    const rhoAir = vaporDensity(w.setTempC, humidity);
    const rhoSurf = saturationVaporDensity(params.evapTempC);
    const delta = Math.max(0, rhoAir - rhoSurf);
    clear(driverCard);
    driverCard.append(
      h('h2', {}, '结霜驱动力（传质模型）'),
      h('div', { class: 'stats-grid' },
        stat('主流含水浓度', rhoAir.toFixed(4), 'kg/m³'),
        stat('翅片表面饱和浓度', rhoSurf.toFixed(4), 'kg/m³'),
        stat('浓度差 Δρ', delta.toFixed(4), 'kg/m³', delta > 0 ? '' : 'alarm'),
        stat('当前库内湿度', `${humidity}`, '%RH')
      ),
      h('p', { style: 'color:var(--muted);font-size:12.5px;margin:10px 0 0;line-height:1.8' },
        '质量通量 m″ = hm·Δρ，霜厚 dδ/dt = m″/ρfrost。湿度升高 → 主流含水浓度升高 → Δρ 增大 → 结霜加速，方向严格单调；Δρ≤0 时（极干工况）结霜速率为 0。')
    );
  }
  function stat(k: string, v: string, suffix: string, cls = ''): HTMLElement {
    return h('div', { class: `stat ${cls}` }, h('div', { class: 'k' }, k),
      h('div', { class: 'v', style: 'font-size:19px' }, v, h('small', {}, ' ' + suffix)));
  }

  // ---------- 时间序列 ----------
  function renderTimeSeries(): void {
    const result = simulateFrost({
      roomTempC: w.setTempC,
      humidityRH: humidity,
      totalHours: runHours,
      params,
      autoDefrost: true,
      sampleIntervalHours: Math.max(0.5, runHours / 120)
    });
    clear(timeCard);
    const canvas = h('canvas', { class: 'chart' }) as HTMLCanvasElement;
    const canvas2 = h('canvas', { class: 'chart', style: 'margin-top:12px' }) as HTMLCanvasElement;
    const defrostPoints = result.samples.filter((s, i, arr) =>
      i > 0 && s.defrostCount > arr[i - 1].defrostCount).map((s) => s.tHours);

    timeCard.append(
      h('h2', {}, `霜层生长时间曲线（${humidity}%RH，${runHours}h）`),
      h('div', { class: 'stats-grid', style: 'margin-bottom:12px' },
        stat('平均结霜速率', result.growthRateMmPerH.toFixed(4), 'mm/h'),
        stat('化霜次数', String(result.totalDefrosts), '次', result.totalDefrosts >= 3 ? 'alarm' : ''),
        stat('化霜总电耗', result.defrostEnergyKWh.toFixed(1), 'kWh', result.defrostEnergyKWh > 50 ? 'alarm' : ''),
        stat('末端霜厚', result.samples.at(-1)?.frostMm.toFixed(2) ?? '0', 'mm')
      ),
      canvas,
      h('div', { style: 'color:var(--muted);font-size:12px;margin-top:6px' },
        defrostPoints.length ? `化霜事件发生在：${defrostPoints.map((t) => `${t.toFixed(1)}h`).join('、')}（霜厚达 ${params.defrostThresholdMm}mm 触发电热融霜）` : '该时段内未触发化霜'),
      h('h3', { style: 'margin-top:16px' }, '换热衰减与空气侧压差'),
      canvas2
    );
    requestAnimationFrame(() => {
      lineChart(canvas, [
        { points: result.samples.map((s) => ({ x: s.tHours, y: s.frostMm })), color: '#4da3ff', label: '霜层厚度 mm' }
      ], { xLabel: '运行时间 h', yLabel: 'mm' });
      lineChart(canvas2, [
        { points: result.samples.map((s) => ({ x: s.tHours, y: s.capacityFactor })), color: '#36d1c4', label: '换热能力系数' },
        { points: result.samples.map((s) => ({ x: s.tHours, y: s.pressureDropPa / 100 })), color: '#ffb020', label: '压差/100 (Pa)' }
      ], { xLabel: '运行时间 h' });
    });
  }

  // ---------- 湿度扫描（核心验证） ----------
  function renderSweep(): void {
    const levels = [50, 60, 70, 75, 80, 85, 90, 95];
    const rows = humiditySweep(w.setTempC, params, levels);
    clear(sweepCard);
    const canvas = h('canvas', { class: 'chart' }) as HTMLCanvasElement;

    // 单调性自检
    const rates = rows.map((r) => r.rateMmPerH);
    let monotonic = true;
    for (let i = 1; i < rates.length; i++) {
      if (rates[i] < rates[i - 1] - 1e-9) { monotonic = false; break; }
    }

    sweepCard.append(
      h('h2', {}, '湿度扫描：结霜速率随湿度变化方向验证'),
      h('p', {},
        h('span', { class: `badge ${monotonic ? 'ok' : 'danger'}` },
          monotonic ? '✓ 单调递增校验通过：湿度越高结霜越快' : '✗ 单调性异常')),
      canvas,
      h('table', { style: 'margin-top:14px' },
        h('thead', {}, h('tr', {},
          h('th', {}, '相对湿度 %RH'),
          h('th', { class: 'num' }, '结霜速率 mm/h'),
          h('th', { class: 'num' }, '首次化霜时间 h'),
          h('th', { class: 'num' }, '一周化霜次数'),
          h('th', {}, '趋势')
        )),
        h('tbody', {}, ...rows.map((r, i) => h('tr', {},
          h('td', {}, `${r.humidity}%`),
          h('td', { class: 'num' }, r.rateMmPerH.toFixed(4)),
          h('td', { class: 'num' }, Number.isFinite(r.firstDefrostH) ? r.firstDefrostH.toFixed(1) : '不化霜'),
          h('td', { class: 'num' }, Number.isFinite(r.firstDefrostH) ? String(Math.ceil(168 / r.firstDefrostH)) : '0'),
          h('td', {}, i === 0 ? '—' : h('span', { class: 'badge warn' }, `↑ ${((r.rateMmPerH / Math.max(1e-9, rows[i - 1].rateMmPerH) - 1) * 100).toFixed(0)}%`))
        )))
      )
    );
    requestAnimationFrame(() => {
      barChart(canvas, rows.map((r) => ({
        label: `${r.humidity}%`,
        value: r.rateMmPerH,
        color: r.humidity === humidity ? '#ff5560' : '#4da3ff'
      })), { yLabel: 'mm/h' });
    });
  }

  // ---------- 侧栏参数 ----------
  side.append(h('h2', {}, '分析参数'));
  const humidityRange = h('input', { type: 'range', min: '40', max: '98', step: '1', value: String(humidity) }) as HTMLInputElement;
  const humidityLabel = h('b', {}, `${humidity}%RH`);
  humidityRange.addEventListener('input', () => {
    humidity = parseInt(humidityRange.value, 10);
    humidityLabel.textContent = `${humidity}%RH`;
    renderAll();
  });
  side.append(h('div', { class: 'field' }, h('label', {}, '库内湿度'), h('div', { style: 'display:flex;gap:8px;align-items:center' }, humidityRange, humidityLabel)));

  side.append(numField('模拟时长（h）', runHours, (v) => { runHours = Math.round(v); renderTimeSeries(); }, { min: 12, max: 336, step: 12 }));
  side.append(h('h3', {}, '蒸发器翅片'));
  side.append(numField('蒸发温度（℃）', params.evapTempC, (v) => { params.evapTempC = v; renderAll(); }, { min: -40, max: -5 }));
  side.append(numField('迎面风速（m/s）', params.faceVelocity, (v) => { params.faceVelocity = v; renderAll(); }, { min: 0.5, max: 6, step: 0.1 }));
  side.append(numField('翅片间距（mm）', params.finPitchMm, (v) => { params.finPitchMm = v; renderAll(); }, { min: 4, max: 14, step: 0.5 }));
  side.append(numField('换热面积（m²）', params.finAreaM2, (v) => { params.finAreaM2 = v; renderAll(); }, { min: 40, max: 400 }));
  side.append(numField('化霜阈值（mm）', params.defrostThresholdMm, (v) => { params.defrostThresholdMm = v; renderAll(); }, { min: 1, max: 8, step: 0.5 }));
  side.append(numField('单次化霜电耗', params.defrostEnergyKWh, (v) => { params.defrostEnergyKWh = v; renderAll(); }, { min: 4, max: 60, step: 1, suffix: 'kWh' }));

  side.append(selectField('化霜模式', 'auto',
    [['auto', '自动（达阈值即化）'], ['manual', '手动（仅观察累积）']],
    (mode) => {
      toast(mode === 'auto' ? '当前为自动化霜模式' : '手动模式请把阈值调到很大以观察持续累积');
    }));

  side.append(h('div', { class: 'card', style: 'margin-top:14px' },
    h('h3', {}, '模型方程'),
    h('p', { style: 'color:var(--muted);font-size:12px;margin:6px 0;line-height:1.9' },
      'Sh = 0.664·Re^0.5·Sc^⅓；hm = Sh·D/L；m″ = hm·(ρv,air − ρv,sat,ice)；dδ/dt = m″/ρfrost。霜层阻塞使有效风速下降，形成负反馈。')
  ));

  function renderAll(): void {
    renderDriver();
    renderTimeSeries();
    renderSweep();
  }
  renderAll();
  root.append(side, stage);
  (root as unknown as { cleanup?: () => void }).cleanup = () => undefined;
}
