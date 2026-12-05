// 物理常量与空气/水蒸气物性（低温冷库范围，近似常数）

export const KELVIN = 273.15;

/** 干空气气体常数 J/(kg·K) */
export const R_AIR = 287.05;
/** 水蒸气气体常数 J/(kg·K) */
export const R_VAPOR = 461.5;
/** 标准大气压 Pa */
export const P_ATM = 101325;
/** 空气密度 kg/m3（-20℃ 近似） */
export const RHO_AIR = 1.39;
/** 空气定压比热 J/(kg·K) */
export const CP_AIR = 1006;
/** 空气导热系数 W/(m·K) */
export const K_AIR = 0.023;
/** 空气运动粘度 m2/s（-20℃） */
export const NU_AIR = 1.16e-5;
/** 水蒸气扩散系数 m2/s（0℃ 参考值，按温度修正） */
export const D_VAPOR_REF = 2.22e-5;
/** 冰的密度 kg/m3 */
export const RHO_ICE = 917;
/** 霜层平均密度 kg/m3（多孔霜，经验值 300~500） */
export const RHO_FROST = 400;
/** 凝华潜热 J/kg（水汽→霜） */
export const L_SUBLIMATION = 2.834e6;
/**  Stefan-Boltzmann 常量 */
export const SIGMA_SB = 5.67e-8;

const c = (tC: number) => tC + KELVIN;

/**
 * 饱和水蒸气分压 Pa（Murphy & Koop 2005 分段式）
 * 低于 0℃ 取冰面饱和压（决定结霜驱动力），高于 0℃ 取水面
 */
export function saturationVaporPressurePa(tempC: number): number {
  const T = c(tempC);
  if (tempC <= 0) {
    // 冰面：ln(P/Pa)
    const lnP =
      9.550426 -
      5723.265 / T +
      3.53068 * Math.log(T) -
      0.00728332 * T;
    return Math.exp(lnP);
  }
  // 水面（Magnus 式，0~50℃ 足够精确）
  return 610.94 * Math.exp((17.625 * tempC) / (tempC + 243.04));
}

/** 含湿量 kg/kg（绝对湿度），RH 为 0~100 */
export function humidityRatio(tempC: number, rhPercent: number): number {
  const pw = (rhPercent / 100) * saturationVaporPressurePa(tempC);
  const pa = Math.max(P_ATM - pw, 1);
  return 0.62198 * (pw / pa);
}

/** 水蒸气质量浓度 kg/m3（绝对湿度的体积表示） */
export function vaporDensity(tempC: number, rhPercent: number): number {
  const pw = (rhPercent / 100) * saturationVaporPressurePa(tempC);
  return pw / (R_VAPOR * c(tempC));
}

/** 饱和水蒸气质量浓度 kg/m3 */
export function saturationVaporDensity(tempC: number): number {
  return saturationVaporPressurePa(tempC) / (R_VAPOR * c(tempC));
}

/** 扩散系数的温度修正 m2/s（∝ T^1.75） */
export function vaporDiffusivity(tempC: number): number {
  const T = c(tempC);
  return D_VAPOR_REF * Math.pow(T / 273.15, 1.75);
}

/** 空气导热系数随温度轻微修正 */
export function airConductivity(tempC: number): number {
  return K_AIR * (1 + 0.0035 * tempC);
}
