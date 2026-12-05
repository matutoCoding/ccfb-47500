import type { SchemeEnergyRow, Warehouse } from '../types';
import { CP_AIR, RHO_AIR, humidityRatio } from './physics';
import { defaultFrostParams, humiditySweep } from './frostModel';

/** 围护结构传热面积（六面） */
function envelopeArea(wh: Warehouse): number {
  return 2 * (wh.length * wh.width + wh.length * wh.height + wh.width * wh.height);
}

/** 围护结构漏热负荷 kW */
export function envelopeLeakKW(wh: Warehouse, outsideTempC = 30): number {
  const area = envelopeArea(wh);
  const u = wh.insulationK / Math.max(wh.insulationThickness, 0.01);
  return (u * area * (outsideTempC - wh.setTempC)) / 1000;
}

/**
 * 开门热空气侵入：浮力驱动交换流量（Gosney 公式）
 * Qv = 0.68 · A · sqrt(g·h·(1−ρo/ρr))  m3/s
 */
export function doorInfiltrationKW(wh: Warehouse, openSecondsPerDay: number): {
  flowM3S: number;
  sensibleKW: number;
  latentKW: number;
  dailyKWh: number;
} {
  const d = wh.door;
  const area = d.width * d.height;
  const tAbsR = wh.setTempC + 273.15;
  const tAbsO = d.outsideTempC + 273.15;
  const rhoRatio = tAbsR / tAbsO; // 等压密度反比于温度
  const flow = 0.68 * area * Math.sqrt(9.81 * d.height * Math.max(0, 1 - rhoRatio));

  // 显热：空气焓差
  const sensibleW = RHO_AIR * flow * CP_AIR * (d.outsideTempC - wh.setTempC);
  // 潜热：含湿量差 × 凝华潜热
  const wIn = humidityRatio(d.outsideTempC, d.outsideRH);
  const wRoom = humidityRatio(wh.setTempC, wh.humidityRH);
  const latentW = RHO_AIR * flow * Math.max(0, wIn - wRoom) * 2.834e6;

  const duty = (sensibleW + latentW) / 1000; // kW
  const dailyKWh = duty * (openSecondsPerDay / 3600);
  return {
    flowM3S: flow,
    sensibleKW: sensibleW / 1000,
    latentKW: latentW / 1000,
    dailyKWh
  };
}

/** 货物热负荷（呼吸热 + 温差降温摊薄），kW */
function cargoLoadKW(wh: Warehouse): number {
  // 估算库内吨位：体积 × 货架利用率 × 单位库容 0.35 t/m3
  const volume = wh.length * wh.width * wh.height * 0.35 * wh.rack.fillRate;
  return (volume * wh.rack.cargoHeatWPerTon) / 1000;
}

/** 单座库房综合能耗行 */
export function evaluateScheme(wh: Warehouse, doorOpenMinPerDay = 40): SchemeEnergyRow {
  const fanPower = wh.fans.reduce((s, f) => s + f.powerKW, 0);
  const totalFlow = wh.fans.reduce((s, f) => s + f.flowRateM3H, 0);
  const env = envelopeLeakKW(wh, wh.door.outsideTempC);
  const cargo = cargoLoadKW(wh);
  const door = doorInfiltrationKW(wh, doorOpenMinPerDay * 60);

  // 结霜：按该库湿度推化霜周期与化霜前最差换热衰减
  const faceV = totalFlow / 3600 / (wh.fans.length * 1.6); // 假定每台迎风面积 1.6m2
  const fp = defaultFrostParams(Math.max(faceV, 1.5), wh.fans[0]?.supplyTempC ?? wh.setTempC - 4);
  const point = humiditySweep(wh.setTempC, fp, [wh.humidityRH])[0];
  const hoursToThreshold = point.rateMmPerH > 1e-6
    ? fp.defrostThresholdMm / point.rateMmPerH
    : Infinity;
  const weeklyDefrosts = Number.isFinite(hoursToThreshold)
    ? Math.max(1, Math.ceil(168 / hoursToThreshold))
    : 0;
  // 化霜前霜层达到阈值时的换热衰减（阻塞 + 热阻）
  const blockage = Math.min(0.85, fp.defrostThresholdMm / (fp.finPitchMm / 2));
  const worstCapacity = Math.max(
    0.35,
    (1 - blockage * 0.55) * Math.exp(-fp.defrostThresholdMm / 12)
  );

  // 制冷负荷（含开门日均摊）
  const doorAvgKW = door.dailyKWh / 24;
  const coolingLoad = env + cargo + doorAvgKW;
  const cop = wh.fans[0]?.cop ?? 2;
  // 结霜使蒸发效率下降，压缩机功耗上升
  const compressor = coolingLoad / Math.max(cop * worstCapacity, 0.6);

  const dailyKWh = (compressor + fanPower) * 24 +
    weeklyDefrosts * fp.defrostEnergyKWh / 7 +
    door.dailyKWh / Math.max(cop, 1);

  return {
    warehouseId: wh.id,
    warehouseName: wh.name,
    fanCount: wh.fans.length,
    totalFlowM3H: totalFlow,
    fanPowerKW: round(fanPower),
    envelopeLeakKW: round(env),
    cargoLoadKW: round(cargo),
    coolingLoadKW: round(coolingLoad),
    compressorKW: round(compressor),
    dailyKWh: round(dailyKWh),
    worstCapacityFactor: round(worstCapacity),
    weeklyDefrosts
  };
}

function round(x: number): number {
  return Math.round(x * 100) / 100;
}
