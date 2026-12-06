// 周度能耗模型：风机电耗 + 制冷电耗（保温传热 + 开门侵入）+ 化霜电耗
import type { FrostState, Storehouse } from '../types.ts';
import { airDensity, vaporDensity } from './saturation.ts';

const HOURS_PER_WEEK = 168;
/** 制冷系统平均 COP（含压缩机/冷凝侧） */
const DEFAULT_COP = 1.9;
/** 蒸发温度对应制冷折减：霜厚使蒸发温度下降，COP 降低 */
const FROST_COP_PENALTY = 0.12;

/** 通过保温层的稳态传热功率 W */
export function envelopeHeatLoad(s: Storehouse): number {
  const { x: L, y: H, z: W } = s.inner;
  const t = Math.max(s.insulationThickness, 0.05);
  const area = 2 * (L * W + L * H + W * H);
  const dT = Math.max(0, s.ambientTemp - s.setTemp);
  return (s.insulationLambda / t) * area * dT;
}

/** 开门热侵入（单次）kJ：显热 + 水汽潜热，按空气交换次数估计 */
export function doorInfiltrationEnergy(s: Storehouse, openSeconds: number, trips: number): number {
  const { width, height } = s.door;
  const doorArea = width * height;
  // 开口流量系数 0.65，内外温差驱动的浮力流速
  const dT = Math.max(1, s.ambientTemp - s.setTemp);
  const velocity = 0.65 * Math.sqrt(9.81 * height * dT / (s.ambientTemp + 273.15));
  const volume = doorArea * velocity * openSeconds * (1 + 0.35 * trips); // 叉车卷吸增量
  const rho = airDensity(s.ambientTemp);
  const cp = 1005;
  const sensible = volume * rho * cp * dT;
  // 潜热：进入空气与库内的含湿量差
  const dRhoV = Math.max(
    0,
    vaporDensity(s.ambientTemp, s.ambientRh) - vaporDensity(s.setTemp, s.humidityRh),
  );
  const latent = volume * dRhoV * 2.834e6; // 凝华潜热 J/kg
  return (sensible + latent) / 1000; // kJ
}

export interface WeeklyEnergyInput {
  scheme: Storehouse;
  frost: FrostState[];
  /** 每周开门总次数 */
  doorOpeningsPerWeek: number;
  /** 每次开门秒数 */
  doorSecondsEach: number;
  /** 每次叉车进出趟数 */
  tripsEach: number;
}

export interface WeeklyEnergy {
  fanWeekKwh: number;
  coolingWeekKwh: number;
  defrostWeekKwh: number;
  totalWeekKwh: number;
  defrostCount: number;
  avgFrostMm: number;
  /** 平均堵塞率 */
  avgBlockage: number;
}

export function weeklyEnergy(p: WeeklyEnergyInput): WeeklyEnergy {
  const s = p.scheme;
  const hours = HOURS_PER_WEEK;

  // 风机电耗：堵塞使风机工况点偏移，功耗随风量比略降但单位风量功耗上升，
  // 工程上按 1 + 0.5·堵塞 修正
  const avgBlockage = p.frost.length
    ? p.frost.reduce((a, f) => a + f.blockage, 0) / p.frost.length
    : 0;
  const fanPower = s.fans.reduce((a, f) => a + f.powerKw, 0);
  const fanWeekKwh = fanPower * hours * (1 + 0.5 * avgBlockage);

  // 制冷：保温传热（连续）+ 门侵入 + 风机自身发热
  const envelopeKw = envelopeHeatLoad(s) / 1000;
  const doorKj = p.doorOpeningsPerWeek *
    doorInfiltrationEnergy(s, p.doorSecondsEach, p.tripsEach);
  const doorKwAvg = doorKj / 1000 / 3600 / hours;
  const fanHeatKw = fanPower * 0.9; // 电机发热几乎全部留在库内
  const coolingLoadKw = envelopeKw + doorKwAvg + fanHeatKw;
  const cop = DEFAULT_COP * (1 - FROST_COP_PENALTY * avgBlockage);
  const coolingWeekKwh = (coolingLoadKw * hours) / Math.max(cop, 0.5);

  const defrostWeekKwh = p.frost.reduce((a, f) => a + f.defrostEnergyKwh, 0);
  const defrostCount = p.frost.reduce((a, f) => a + f.defrostCount, 0);
  const avgFrostMm = p.frost.length
    ? p.frost.reduce((a, f) => a + f.thicknessMm, 0) / p.frost.length
    : 0;

  return {
    fanWeekKwh,
    coolingWeekKwh,
    defrostWeekKwh,
    totalWeekKwh: fanWeekKwh + coolingWeekKwh + defrostWeekKwh,
    defrostCount,
    avgFrostMm,
    avgBlockage,
  };
}
