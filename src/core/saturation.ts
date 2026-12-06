// 饱和水汽压 / 湿空气物性（工程经验公式，温度区间 -60..40 ℃）

const R_V = 461.5; // 水蒸气气体常数 J/(kg·K)
const R_AIR = 287.05; // 干空气气体常数

/** 相对水面饱和水汽压 Pa（Magnus 公式，T 为摄氏度） */
export function satVaporPressureWater(tC: number): number {
  const hPa = 6.112 * Math.exp((17.62 * tC) / (243.12 + tC));
  return hPa * 100;
}

/** 相对冰面饱和水汽压 Pa（Magnus 冰面式，适用于负温翅片） */
export function satVaporPressureIce(tC: number): number {
  const hPa = 6.112 * Math.exp((22.46 * tC) / (272.62 + tC));
  return hPa * 100;
}

/** 水汽密度 kg/m³，RH 为百分数 */
export function vaporDensity(tC: number, rhPercent: number): number {
  const pv = (rhPercent / 100) * satVaporPressureWater(tC);
  return pv / (R_V * (tC + 273.15));
}

/** 冰面饱和水汽密度 kg/m³ */
export function satVaporDensityIce(tSurfaceC: number): number {
  const pvs = satVaporPressureIce(tSurfaceC);
  return pvs / (R_V * (tSurfaceC + 273.15));
}

/** 空气密度 kg/m³（理想气体，常压） */
export function airDensity(tC: number): number {
  return 101325 / (R_AIR * (tC + 273.15));
}

/** 空气运动粘度 m²/s（Sutherland 近似） */
export function airKineticViscosity(tC: number): number {
  const t = tC + 273.15;
  return 1.458e-6 * Math.pow(t, 1.5) / (t + 110.4);
}

/** 水蒸气在空气中的扩散系数 m²/s（1 atm） */
export function vaporDiffusivity(tC: number): number {
  return 2.2e-5 * Math.pow((tC + 273.15) / 273.15, 1.81);
}

export const GAS_CONSTANTS = { R_V, R_AIR };
