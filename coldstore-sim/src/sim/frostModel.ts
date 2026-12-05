import type { FrostParams, FrostResult, FrostSample } from '../types';
import {
  NU_AIR,
  RHO_FROST,
  vaporDensity,
  saturationVaporDensity,
  vaporDiffusivity
} from './physics';

/**
 * 蒸发器翅片结霜模型（工程经验 + 传质理论）
 *
 * 核心机理：
 * 1. 主流空气含水蒸气浓度 ρv = f(库温, 相对湿度)
 * 2. 冷翅片表面（蒸发温度 < 0℃）附近为冰面饱和浓度 ρv,sat(Tevap)
 * 3. 浓度差 Δρ = ρv − ρv,sat 是结霜驱动力 —— 湿度越高 Δρ 越大，结霜越快（单调）
 * 4. 对流传质系数 hm 由 Sherwood 数关联式给出（强制对流，平板/翅片）
 * 5. 质量通量 m″ = hm·Δρ，霜厚增长 dδ/dt = m″/ρfrost
 * 6. 霜层加厚 → 风道阻塞 → 风量衰减 → hm 下降（负反馈），压差上升
 */

/** Sherwood/Reynolds 关联，特征长度取翅片当量 0.1m */
function sherwoodMassCoeff(faceVelocity: number, tempC: number): number {
  const L = 0.1;
  const Re = (faceVelocity * L) / NU_AIR;
  const Sc = NU_AIR / vaporDiffusivity(tempC);
  // 层流平板 Sh = 0.664 Re^0.5 Sc^0.333
  const Sh = 0.664 * Math.pow(Math.max(Re, 1), 0.5) * Math.pow(Sc, 0.333);
  return (Sh * vaporDiffusivity(tempC)) / L;
}

export interface FrostRunOptions {
  /** 库温 ℃ */
  roomTempC: number;
  /** 库内相对湿度 % */
  humidityRH: number;
  /** 模拟总时长 h */
  totalHours: number;
  /** 记录间隔 h */
  sampleIntervalHours?: number;
  /** 达到化霜阈值时自动化霜并清零霜层 */
  autoDefrost?: boolean;
  params: FrostParams;
}

export function simulateFrost(opts: FrostRunOptions): FrostResult {
  const { roomTempC, humidityRH, totalHours, params } = opts;
  const interval = opts.sampleIntervalHours ?? 1;
  const auto = opts.autoDefrost ?? true;

  // 主流水蒸气浓度（kg/m3）—— 湿度的直接函数
  const rhoVapor = vaporDensity(roomTempC, humidityRH);
  // 翅片表面冰面饱和浓度（蒸发温度下）
  const rhoSurface = saturationVaporDensity(params.evapTempC);
  // 结霜驱动力：湿度越高，Δρ 越大；蒸发温度越低，Δρ 也越大
  const deltaRho = Math.max(0, rhoVapor - rhoSurface);

  const dtSec = 60; // 1 分钟内部步长
  const stepsPerHour = 3600 / dtSec;
  const totalSteps = Math.round(totalHours * stepsPerHour);

  let frostM = params.initialFrostMm / 1000;
  let defrosts = 0;
  let defrostEnergy = 0;
  const samples: FrostSample[] = [];
  let growthSum = 0;
  let growthCount = 0;
  const thresholdM = params.defrostThresholdMm / 1000;

  // 无结霜驱动力（极干工况）
  if (deltaRho <= 1e-6) {
    for (let h = 0; h <= totalHours; h += interval) {
      samples.push({
        tHours: h,
        frostMm: params.initialFrostMm,
        pressureDropPa: 12,
        capacityFactor: 1,
        defrostCount: defrosts
      });
    }
    return finalize(params, humidityRH, samples, 0, totalHours, 0, 0);
  }

  for (let step = 0; step <= totalSteps; step++) {
    const tHours = step / stepsPerHour;
    if (step % Math.round(interval * stepsPerHour) === 0) {
      const frostMm = frostM * 1000;
      // 阻塞率：霜厚占翅片间距比例
      const blockage = Math.min(0.85, frostMm / (params.finPitchMm / 2));
      const pressureDropPa = 12 * Math.pow(1 - blockage, -1.8);
      // 换热衰减：热阻增加 + 风量衰减双重作用
      const capacityFactor = Math.max(0.35, (1 - blockage * 0.55) * Math.exp(-frostMm / 12));
      samples.push({ tHours, frostMm, pressureDropPa, capacityFactor, defrostCount: defrosts });
    }
    if (step === totalSteps) break;

    // 阻塞使迎面风速下降，进而降低 hm（负反馈）
    const blockage = Math.min(0.85, (frostM * 1000) / (params.finPitchMm / 2));
    const vEff = params.faceVelocity * (1 - blockage * 0.7);
    const hm = sherwoodMassCoeff(Math.max(vEff, 0.15), roomTempC);

    // 质量通量 kg/(m2·s)
    const mFlux = hm * deltaRho;
    // 霜厚增长率 m/s（沉积质量进入多孔霜层）
    const growth = mFlux / RHO_FROST;
    growthSum += growth * 1000 * 3600;
    growthCount++;
    frostM += growth * dtSec;

    if (auto && frostM >= thresholdM) {
      defrosts++;
      defrostEnergy += params.defrostEnergyKWh;
      frostM = 0;
    }
  }

  const avgRate = growthCount > 0 ? growthSum / growthCount : 0;
  return finalize(params, humidityRH, samples, avgRate, totalHours, defrosts, defrostEnergy);
}

function finalize(
  params: FrostParams,
  humidityRH: number,
  samples: FrostSample[],
  growthRateMmPerH: number,
  totalHours: number,
  totalDefrosts: number,
  defrostEnergyKWh: number
): FrostResult {
  return {
    params,
    humidityRH,
    samples,
    growthRateMmPerH: growthRateMmPerH,
    totalHours,
    totalDefrosts,
    defrostEnergyKWh
  };
}

/**
 * 湿度扫描：验证结霜速率随湿度单调上升
 * 返回每个湿度档的平均结霜速率 mm/h
 */
export function humiditySweep(
  roomTempC: number,
  params: FrostParams,
  humidityLevels: number[] = [50, 60, 70, 75, 80, 85, 90, 95]
): { humidity: number; rateMmPerH: number; firstDefrostH: number }[] {
  return humidityLevels.map((rh) => {
    const res = simulateFrost({
      roomTempC,
      humidityRH: rh,
      totalHours: 168, // 一周
      params,
      autoDefrost: true
    });
    const firstDefrost = res.samples.find((s) => s.defrostCount > 0);
    return {
      humidity: rh,
      rateMmPerH: res.growthRateMmPerH,
      firstDefrostH: firstDefrost ? firstDefrost.tHours : Infinity
    };
  });
}

/** 默认翅片参数（冷库常用冷风机） */
export function defaultFrostParams(faceVelocity = 3.0, evapTempC = -28): FrostParams {
  return {
    evapTempC,
    faceVelocity,
    finPitchMm: 8,
    finAreaM2: 120,
    initialFrostMm: 0,
    defrostThresholdMm: 3,
    defrostEnergyKWh: 18
  };
}
