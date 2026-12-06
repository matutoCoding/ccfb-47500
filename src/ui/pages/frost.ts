// 页面五：结霜分析（霜厚-时间曲线、湿度响应、堵塞率、化霜）
import {
  blockageFromThickness, createFrostState, advanceFrost,
  DEFROST_TRIGGER_MM, frostGrowthRateMmPerHour,
} from '../../core/frost.ts';
import { activeScheme } from '../../state/store.ts';
import { button, h, lineChart, slider, statCard } from '../widgets.ts';

export function renderFrostPage(): HTMLElement {
  const scheme = activeScheme();
  const page = h('div', { class: 'page' });
  let rh = scheme.humidityRh;
  let hours = 0;
  let states = scheme.fans.map((f) => createFrostState(f.id));

  const stats = h('div', { class: 'stat-row' });
  const chartHost = h('div', { class: 'card' });
  const rateHost = h('div', { class: 'stat-row' });

  function currentRate(fanIndex: number): number {
    const fan = scheme.fans[fanIndex];
    const st = states[fanIndex];
    return frostGrowthRateMmPerHour({
      airTempC: scheme.setTemp,
      humidityRh: rh,
      surfaceTempC: fan.supplyTemp - 6,
      faceVelocity: 3 * (1 - 0.85 * st.blockage),
      dtHours: 1,
    });
  }

  function redraw() {
    // 霜厚曲线
    const series = states.map((st, i) => ({
      name: `风机${i + 1} 霜厚`,
      color: ['#4fc3f7', '#ffb74d', '#81c784', '#ba68c8'][i % 4],
      points: st.history.filter((_, k) => k % 2 === 0).map((p) => ({ x: p.hours, y: p.thicknessMm })),
    }));
    // 堵塞率曲线（首台风机）
    const blockSeries = [{
      name: '首台风机堵塞率',
      color: '#ef5350',
      points: states[0].history.filter((_, k) => k % 2 === 0).map((p) => ({ x: p.hours, y: p.blockage * 100 })),
    }];
    chartHost.replaceChildren(
      h('h3', {}, '霜层厚度增长曲线（mm）与堵塞率（%）'),
      lineChart(series, { xLabel: '运行小时 h', yLabel: 'mm' }),
      lineChart(blockSeries, { xLabel: '运行小时 h', yLabel: '%', height: 160 }),
    );

    const totalDefrost = states.reduce((a, s) => a + s.defrostCount, 0);
    const totalEnergy = states.reduce((a, s) => a + s.defrostEnergyKwh, 0);
    stats.replaceChildren(
      statCard('仿真运行', `${hours} h`),
      statCard('当前湿度', `${rh} %RH`),
      statCard('平均霜厚', `${(states.reduce((a, s) => a + s.thicknessMm, 0) / states.length).toFixed(2)} mm`,
        states.some((s) => s.thicknessMm > DEFROST_TRIGGER_MM * 0.8) ? 'warn' : 'normal'),
      statCard('平均堵塞率', `${(states.reduce((a, s) => a + s.blockage, 0) / states.length * 100).toFixed(0)} %`,
        states.some((s) => s.blockage > 0.6) ? 'warn' : 'normal'),
      statCard('累计化霜', `${totalDefrost} 次`),
      statCard('化霜电耗', `${totalEnergy.toFixed(0)} kWh`, totalDefrost > 5 ? 'warn' : 'normal'),
    );
    rateHost.replaceChildren(
      ...scheme.fans.map((_f, i) => statCard(
        `风机${i + 1} 瞬时霜速`,
        `${currentRate(i).toFixed(3)} mm/h`,
        currentRate(i) > 0.6 ? 'warn' : 'good',
      )),
    );
  }

  function tick(dt: number) {
    states = states.map((st, i) => {
      const fan = scheme.fans[i];
      return advanceFrost(st, {
        airTempC: scheme.setTemp,
        humidityRh: rh,
        surfaceTempC: fan.supplyTemp - 6,
        faceVelocity: 3 * (1 - 0.85 * st.blockage),
        dtHours: dt,
      }, 28).state;
    });
    hours += dt;
    redraw();
  }

  let timer: number | undefined;
  const stop = () => { if (timer) { clearInterval(timer); timer = undefined; } };

  page.append(
    h('h2', {}, '蒸发器结霜分析'),
    h('p', { class: 'sub' },
      '传质经验模型：Sh=0.35·Re^0.6·Sc^(1/3)，推动力为空气水汽密度与霜面冰面饱和水汽密度之差。湿度越高推动力越大，霜速严格单调上升；霜厚增加→堵塞率升高→风量下降→换热恶化。'),
    h('div', { class: 'card' },
      h('h3', {}, '湿度工况调节（核心变量）'),
      slider(rh, 45, 98, 1, ' %RH', (v) => { rh = v; redraw(); }),
      h('div', { class: 'hint' }, '拖动后观察各风机瞬时霜速：相对湿度每升 10%RH，霜速显著增大（单测保证方向严格单调）。'),
    ),
    stats,
    rateHost,
    chartHost,
    h('div', { class: 'actions' },
      button('▶ 连续运行（1h/0.2s）', () => { stop(); timer = window.setInterval(() => tick(1), 200); }, true),
      button('推进 24 小时', () => { stop(); tick(24); }),
      button('推进 7 天', () => { stop(); for (let i = 0; i < 168; i++) tick(1); }),
      button('立即化霜（电加热）', () => {
        states = states.map((s) => ({
          ...s,
          thicknessMm: 0.4, blockage: blockageFromThickness(0.4),
          defrostCount: s.defrostCount + 1, defrostEnergyKwh: s.defrostEnergyKwh + 28,
          history: [...s.history, { hours, thicknessMm: 0.4, blockage: blockageFromThickness(0.4), humidityRh: rh }],
        }));
        redraw();
      }),
      button('⏹ 停止 / 重置', () => {
        stop(); hours = 0; states = scheme.fans.map((f) => createFrostState(f.id)); redraw();
      }),
    ),
  );
  redraw();
  return page;
}
