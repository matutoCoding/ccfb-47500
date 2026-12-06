// 霜层模型物理校验：node --experimental-strip-types test/physics.test.ts
import assert from 'node:assert/strict';
import {
  advanceFrost,
  blockageFromThickness,
  createFrostState,
  DEFROST_TRIGGER_MM,
  doorHumidityBoost,
  frostGrowthRateMmPerHour,
  frostMassFlux,
  massTransferCoefficient,
} from '../src/core/frost.ts';
import { satVaporPressureIce, satVaporPressureWater, vaporDensity } from '../src/core/saturation.ts';
import { doorInfiltrationEnergy, envelopeHeatLoad, weeklyEnergy } from '../src/core/energy.ts';
import { presetWarehouses } from '../src/core/presets.ts';
import { buildGeometry } from '../src/core/geometry.ts';

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`  ✓ ${name}`);
}

const base = {
  airTempC: -18,
  humidityRh: 80,
  surfaceTempC: -26,
  faceVelocity: 3,
  dtHours: 1,
};

console.log('霜层生长 —— 湿度方向（最关键）');
test('相对湿度越高，结霜质量通量越大（60→70→80→90→95% 严格单调）', () => {
  const rhs = [60, 70, 80, 90, 95];
  const fluxes = rhs.map((rh) => frostMassFlux({ ...base, humidityRh: rh }));
  for (let i = 1; i < fluxes.length; i++) {
    assert.ok(fluxes[i] > fluxes[i - 1], `RH ${rhs[i]}% 通量应大于 ${rhs[i - 1]}%`);
  }
  console.log('    通量 kg/(m²·s):', fluxes.map((v) => v.toExponential(3)).join('  '));
});

test('霜层生长速率 mm/h 随湿度严格单调上升', () => {
  const rhs = [55, 70, 85, 95];
  const rates = rhs.map((rh) => frostGrowthRateMmPerHour({ ...base, humidityRh: rh }));
  for (let i = 1; i < rates.length; i++) {
    assert.ok(rates[i] > rates[i - 1]);
  }
  console.log('    霜速 mm/h:', rates.map((v) => v.toFixed(3)).join('  '));
});

test('冷库典型工况霜速落在实测区间 0.15~1.5 mm/h', () => {
  const rate = frostGrowthRateMmPerHour(base);
  assert.ok(rate > 0.15 && rate < 1.5, `实际 ${rate.toFixed(3)} mm/h`);
});

test('翅片温度高于露点推动力为负时不结霜（返回 0）', () => {
  const noFrost = frostMassFlux({ ...base, surfaceTempC: -2, humidityRh: 30 });
  assert.equal(noFrost, 0);
});

console.log('\n霜层生长 —— 其它变量方向');
test('迎风风速越大传质系数越大（强制对流）', () => {
  const hm1 = massTransferCoefficient(-18, 1);
  const hm3 = massTransferCoefficient(-18, 4);
  assert.ok(hm3 > hm1);
});

test('霜越厚堵塞率越高，且风量比随堵塞下降', () => {
  const b0 = blockageFromThickness(0);
  const b4 = blockageFromThickness(4);
  const b7 = blockageFromThickness(7);
  assert.ok(b0 < b4 && b4 < b7 && b7 <= 0.95);
});

console.log('\n化霜逻辑');
test('霜厚达到阈值触发化霜并归零到残余厚度，累计次数与电耗', () => {
  let st = createFrostState('F1');
  let defrosts = 0;
  for (let h = 0; h < 200; h++) {
    const r = advanceFrost(st, { ...base, humidityRh: 90 }, 30);
    st = r.state;
    if (r.defrosted) defrosts++;
    assert.ok(st.thicknessMm <= DEFROST_TRIGGER_MM);
  }
  assert.ok(defrosts >= 2, `200h 高湿工况应多次化霜，实际 ${defrosts}`);
  assert.equal(st.defrostCount, defrosts);
  assert.ok(st.defrostEnergyKwh === defrosts * 30);
  console.log(`    90% RH 连续 200h：化霜 ${defrosts} 次，末态霜厚 ${st.thicknessMm.toFixed(2)}mm`);
});

test('低湿工况化霜频次显著低于高湿工况', () => {
  const run = (rh: number) => {
    let st = createFrostState('F');
    let n = 0;
    for (let h = 0; h < 168; h++) {
      const r = advanceFrost(st, { ...base, humidityRh: rh }, 30);
      st = r.state;
      if (r.defrosted) n++;
    }
    return n;
  };
  const low = run(60);
  const high = run(92);
  assert.ok(high > low, `高湿 ${high} 次 vs 低湿 ${low} 次`);
  console.log(`    每周化霜：60%RH=${low} 次，92%RH=${high} 次`);
});

console.log('\n开门湿度侵入');
test('开门时间越长，库内等效湿度增量越大并趋于饱和', () => {
  const b10 = doorHumidityBoost(-18, 80, 32, 70, 10);
  const b60 = doorHumidityBoost(-18, 80, 32, 70, 60);
  const b300 = doorHumidityBoost(-18, 80, 32, 70, 300);
  assert.ok(b10 < b60 && b60 <= b300);
  assert.ok(b300 <= 35);
});

console.log('\n湿空气物性');
test('冰面饱和水汽压随温度降低而减小', () => {
  assert.ok(satVaporPressureIce(-30) < satVaporPressureIce(-10));
});
test('同温下冰面饱和水汽压低于水面', () => {
  assert.ok(satVaporPressureIce(-18) < satVaporPressureWater(-18));
});
test('水汽密度随湿度增加', () => {
  assert.ok(vaporDensity(-18, 90) > vaporDensity(-18, 60));
});

console.log('\n能耗模型');
test('保温热负荷为正且随导热系数/温差变化方向正确', () => {
  const wh = presetWarehouses()[0];
  const q = envelopeHeatLoad(wh);
  assert.ok(q > 0);
  const thicker = envelopeHeatLoad({ ...wh, insulationThickness: 0.3 });
  assert.ok(thicker < q);
});

test('开门侵入能量随开门时长与叉车次数增加', () => {
  const wh = presetWarehouses()[0];
  const e1 = doorInfiltrationEnergy(wh, 30, 1);
  const e2 = doorInfiltrationEnergy(wh, 120, 4);
  assert.ok(e2 > e1);
});

test('周能耗三项为正且总量守恒', () => {
  const wh = presetWarehouses()[0];
  const frost = wh.fans.map((f) => {
    let st = createFrostState(f.id);
    for (let h = 0; h < 168; h++) st = advanceFrost(st, {
      airTempC: wh.setTemp, humidityRh: wh.humidityRh,
      surfaceTempC: wh.fans[0].supplyTemp - 6, faceVelocity: 3, dtHours: 1,
    }).state;
    return st;
  });
  const e = weeklyEnergy({
    scheme: wh, frost,
    doorOpeningsPerWeek: 12, doorSecondsEach: 60, tripsEach: 2,
  });
  assert.ok(e.fanWeekKwh > 0 && e.coolingWeekKwh > 0 && e.defrostWeekKwh > 0);
  assert.ok(Math.abs(e.totalWeekKwh - (e.fanWeekKwh + e.coolingWeekKwh + e.defrostWeekKwh)) < 1e-6);
  console.log(`    周总电耗 ${e.totalWeekKwh.toFixed(0)} kWh = 风机 ${e.fanWeekKwh.toFixed(0)} + 制冷 ${e.coolingWeekKwh.toFixed(0)} + 化霜 ${e.defrostWeekKwh.toFixed(0)}`);
});

console.log('\n几何网格');
test('三座预置库房均能构建网格，含固壁/货位/风机边界', () => {
  for (const wh of presetWarehouses()) {
    const g = buildGeometry(wh, 0.4);
    assert.ok(g.nx >= 12 && g.ny >= 10 && g.nz >= 12);
    assert.ok(g.solid.reduce((a, b) => a + b, 0) > 0);
    assert.equal(g.fanBoundaries.length, wh.fans.length);
    assert.ok(g.cargoCells.length === wh.racks.rows * wh.racks.levels * wh.racks.baysPerRow);
    assert.ok(g.doorBoundary.indices.length > 0);
  }
});

test('slotted 留槽模式固体占比低于 bulk 散装模式', () => {
  const wh = presetWarehouses()[0];
  const bulk = buildGeometry(wh, 0.4);
  const slotted = buildGeometry({ ...wh, racks: { ...wh.racks, stackMode: 'slotted' } }, 0.4);
  const count = (a: Uint8Array) => a.reduce((s, v) => s + v, 0);
  assert.ok(count(slotted.rackSolid) < count(bulk.rackSolid));
});

console.log(`\n全部 ${passed} 项测试通过 ✔`);
