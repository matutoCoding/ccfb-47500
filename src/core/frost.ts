// 蒸发器翅片霜层生长模型（传质经验模型，单位制：m / s / kg / K / W）
//
// 物理路径：
//   主流空气水汽密度 ρv 与霜面（冰面）饱和水汽密度 ρvs 之差 → 传质推动力
//   对翅片管的强制对流传质 Sh = C·Re^m·Sc^(1/3) → hm
//   质量通量 m'' = hm·(ρv − ρvs)，结霜时取正
//   霜厚增长 dx/dt = m'' / ρ_frost
//   霜密度随表面温度与时间增大（早期疏松、后期密实）
//
// 标定系数 MASS_FLUX_CALIBRATION 把关联式的量级压到冷库实测
// 霜速区间（约 0.3~1.2 mm/h），不改变任何变量的作用方向。

import {
  airDensity,
  airKineticViscosity,
  satVaporDensityIce,
  vaporDensity,
  vaporDiffusivity,
} from './saturation.ts';
import type { FrostState } from '../types.ts';

/** 传质量级标定系数（关联式对紧凑翅片管的经验修正） */
export const MASS_FLUX_CALIBRATION = 0.085;
const SH_C = 0.35;
const SH_M = 0.6;
/** 特征长度：翅片管水力直径 m */
const HYDRAULIC_DIAMETER = 0.012;
/** 化霜触发霜厚 mm */
export const DEFROST_TRIGGER_MM = 6;
/** 化霜后残余霜厚 mm */
export const DEFROST_RESIDUAL_MM = 0.4;
/** 单次化霜电耗 kWh（按风机功率与化霜时长折算的默认值，可被参数覆盖） */
const DEFAULT_DEFROST_KWH_PER_CYCLE = 28;
/** 霜层堵塞通道的特征厚度 mm（达到该厚度时堵塞率趋近 1） */
const BLOCKAGE_CHAR_MM = 8;

export interface FrostStepInput {
  /** 库温 ℃ */
  airTempC: number;
  /** 库内相对湿度 % */
  humidityRh: number;
  /** 翅片表面温度 ℃（≈ 蒸发温度 + 温差，通常比出风温度低 6~10K） */
  surfaceTempC: number;
  /** 迎风面风速 m/s（已按当前堵塞率折减） */
  faceVelocity: number;
  /** 时间步长 h（小时） */
  dtHours: number;
}

/** 霜密度 kg/m³：温度越低霜越疏松；随霜厚增加而密实（Hayashi 型经验式） */
export function frostDensity(surfaceTempC: number, thicknessMm: number): number {
  const base = 65 * Math.exp(0.05 * surfaceTempC); // -20℃→约 24，-10℃→约 39
  const compaction = 180 * (1 - Math.exp(-thicknessMm / 5));
  return Math.max(40, base + compaction);
}

/** 传质系数 m/s（强制对流，翅片管关联式） */
export function massTransferCoefficient(
  airTempC: number,
  faceVelocity: number,
): number {
  const nu = airKineticViscosity(airTempC);
  const d = vaporDiffusivity(airTempC);
  const re = (faceVelocity * HYDRAULIC_DIAMETER) / Math.max(nu, 1e-9);
  const sc = nu / Math.max(d, 1e-12);
  const sh = SH_C * Math.pow(Math.max(re, 1), SH_M) * Math.cbrt(sc);
  return (sh * d) / HYDRAULIC_DIAMETER;
}

/** 结霜质量通量 kg/(m²·s)，不结霜时为 0 */
export function frostMassFlux(p: FrostStepInput): number {
  const rhoV = vaporDensity(p.airTempC, p.humidityRh);
  const rhoVs = satVaporDensityIce(p.surfaceTempC);
  const driving = rhoV - rhoVs;
  if (driving <= 0) return 0;
  const hm = massTransferCoefficient(p.airTempC, Math.max(p.faceVelocity, 0.1));
  return MASS_FLUX_CALIBRATION * hm * driving;
}

/** 单步霜厚增量 mm */
export function frostGrowthRateMmPerHour(p: FrostStepInput): number {
  const mFlux = frostMassFlux(p);
  if (mFlux <= 0) return 0;
  const rhoFrost = frostDensity(p.surfaceTempC, 0);
  // kg/(m²·s) / (kg/m³) = m/s → mm/h
  return ((mFlux / rhoFrost) * 3600 * 1000);
}

/** 堵塞率 0..1：霜越厚、通流截面越小，风量随之下降 */
export function blockageFromThickness(thicknessMm: number): number {
  return Math.min(0.95, 1 - Math.exp(-thicknessMm / (BLOCKAGE_CHAR_MM / 2)));
}

/** 折减后的实际风量比 */
export function airflowRatio(blockage: number): number {
  return 1 - 0.85 * blockage;
}

export interface FrostAdvanceResult {
  state: FrostState;
  /** 本步是否触发化霜 */
  defrosted: boolean;
}

/**
 * 推进一台风机的霜层状态。
 * @param prev        上一状态
 * @param step        工况
 * @param defrostKwh  单次化霜电耗
 */
export function advanceFrost(
  prev: FrostState,
  step: FrostStepInput,
  defrostKwh: number = DEFAULT_DEFROST_KWH_PER_CYCLE,
): FrostAdvanceResult {
  const rate = frostGrowthRateMmPerHour(step);
  let thickness = prev.thicknessMm + rate * step.dtHours;
  let defrostCount = prev.defrostCount;
  let defrostEnergy = prev.defrostEnergyKwh;
  let defrosted = false;

  if (thickness >= DEFROST_TRIGGER_MM) {
    thickness = DEFROST_RESIDUAL_MM;
    defrostCount += 1;
    defrostEnergy += defrostKwh;
    defrosted = true;
  }

  const density = frostDensity(step.surfaceTempC, thickness);
  const blockage = blockageFromThickness(thickness);
  const history = [...prev.history];
  const hours = prev.elapsedHours + step.dtHours;
  history.push({
    hours,
    thicknessMm: thickness,
    blockage,
    humidityRh: step.humidityRh,
  });
  if (history.length > 720) history.shift();

  return {
    defrosted,
    state: {
      fanId: prev.fanId,
      elapsedHours: hours,
      thicknessMm: thickness,
      frostDensity: density,
      blockage,
      defrostCount,
      defrostEnergyKwh: defrostEnergy,
      history,
    },
  };
}

export function createFrostState(fanId: string): FrostState {
  return {
    fanId,
    elapsedHours: 0,
    thicknessMm: 0,
    frostDensity: frostDensity(-18, 0),
    blockage: 0,
    defrostCount: 0,
    defrostEnergyKwh: 0,
    history: [{ hours: 0, thicknessMm: 0, blockage: 0, humidityRh: 0 }],
  };
}

/** 门开启时的卷吸附加湿度（%）：叉车扰动 + 内外水汽密度差 */
export function doorHumidityBoost(
  insideTempC: number,
  insideRh: number,
  ambientTempC: number,
  ambientRh: number,
  openSeconds: number,
): number {
  const inside = vaporDensity(insideTempC, insideRh);
  const outside = vaporDensity(ambientTempC, ambientRh);
  const gap = Math.max(0, outside - inside); // kg/m³
  // 经验：每秒开门卷吸使库内绝对湿度上升的等效 RH 增量，随时间饱和
  const k = 0.012 * airDensity(ambientTempC);
  const boost = (gap / Math.max(airDensity(insideTempC), 1e-6)) *
    (1 - Math.exp(-openSeconds / 60)) * k * 100;
  return Math.min(boost, 35);
}
