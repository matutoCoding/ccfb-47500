// 冷库仿真核心数据模型

/** 三维尺寸/位置，单位米 */
export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/** 货物堆码方式 */
export type StackMode = 'bulk' | 'pallet' | 'carton';

/** 货架配置：每座库房统一货架规格 */
export interface RackConfig {
  /** 货架排数（沿 X 方向排列） */
  rows: number;
  /** 每排层数（沿 Y 方向） */
  levels: number;
  /** 每排货位列数（沿 Z 方向） */
  columns: number;
  /** 堆码方式 */
  stackMode: StackMode;
  /** 货位利用率 0~1（影响孔隙率与热源） */
  fillRate: number;
  /** 货物设定温度，℃（冻品通常 -18） */
  cargoTempC: number;
  /** 货物呼吸/漏热功率，W/吨 */
  cargoHeatWPerTon: number;
}

/** 冷风机安装位置（库房坐标系，米，左下后角为原点） */
export interface FanSpec {
  id: string;
  name: string;
  /** 风量 m3/h */
  flowRateM3H: number;
  /** 出风温度 ℃ */
  supplyTempC: number;
  /** 安装中心位置 */
  position: Vec3;
  /** 出风朝向单位向量 */
  direction: Vec3;
  /** 出风口边长 m（方形风口） */
  outletSize: number;
  /** 风机功率 kW */
  powerKW: number;
  /** 能效比 COP（制冷量/电功率） */
  cop: number;
}

/** 库门配置 */
export interface DoorSpec {
  /** 门所在墙面：x- / x+ / z- / z+ */
  wall: 'x-' | 'x+' | 'z-' | 'z+';
  /** 门宽 m */
  width: number;
  /** 门高 m */
  height: number;
  /** 门沿墙的中心坐标 m */
  center: number;
  /** 外界温度 ℃ */
  outsideTempC: number;
  /** 外界相对湿度 % */
  outsideRH: number;
}

/** 库房整体方案 */
export interface Warehouse {
  id: string;
  name: string;
  /** 库内净空长（X）m */
  length: number;
  /** 宽（Z）m */
  width: number;
  /** 高（Y）m */
  height: number;
  /** 保温层厚度 m */
  insulationThickness: number;
  /** 保温层导热系数 W/(m·K) */
  insulationK: number;
  /** 库温设定 ℃ */
  setTempC: number;
  /** 库内相对湿度 % */
  humidityRH: number;
  rack: RackConfig;
  fans: FanSpec[];
  door: DoorSpec;
  /** 货位温度超标阈值 ℃（高于此值标红） */
  alarmTempC: number;
  createdAt: number;
  updatedAt: number;
}

/** 仿真网格配置 */
export interface GridConfig {
  nx: number;
  ny: number;
  nz: number;
}

/** 结霜分析输入参数（蒸发器翅片侧） */
export interface FrostParams {
  /** 蒸发温度 ℃（翅片表面） */
  evapTempC: number;
  /** 迎面风速 m/s */
  faceVelocity: number;
  /** 翅片间距 mm */
  finPitchMm: number;
  /** 翅片总换热面积 m2 */
  finAreaM2: number;
  /** 初始霜层厚度 mm */
  initialFrostMm: number;
  /** 化霜触发厚度 mm */
  defrostThresholdMm: number;
  /** 单次化霜电耗 kWh（电热融霜） */
  defrostEnergyKWh: number;
}

/** 结霜时间序列点 */
export interface FrostSample {
  /** 累计运行小时 */
  tHours: number;
  /** 霜层厚度 mm */
  frostMm: number;
  /** 空气侧压差 Pa */
  pressureDropPa: number;
  /** 换热衰减系数 0~1 */
  capacityFactor: number;
  /** 累计化霜次数 */
  defrostCount: number;
}

/** 结霜仿真结果 */
export interface FrostResult {
  params: FrostParams;
  humidityRH: number;
  samples: FrostSample[];
  /** 平均结霜速率 mm/h */
  growthRateMmPerH: number;
  /** 模拟时长 h */
  totalHours: number;
  /** 化霜次数 */
  totalDefrosts: number;
  /** 化霜总电耗 kWh */
  defrostEnergyKWh: number;
}

/** 方案能耗对比行 */
export interface SchemeEnergyRow {
  warehouseId: string;
  warehouseName: string;
  fanCount: number;
  totalFlowM3H: number;
  fanPowerKW: number;
  /** 围护结构漏热 kW */
  envelopeLeakKW: number;
  /** 货物热负荷 kW */
  cargoLoadKW: number;
  /** 制冷总负荷 kW */
  coolingLoadKW: number;
  /** 压缩机耗电 kW */
  compressorKW: number;
  /** 日均总电耗 kWh */
  dailyKWh: number;
  /** 结霜导致的换热衰减（最差点） */
  worstCapacityFactor: number;
  /** 每周预计化霜次数 */
  weeklyDefrosts: number;
}

export const STACK_LABELS: Record<StackMode, string> = {
  bulk: '散堆（低孔隙）',
  pallet: '托盘堆码（中孔隙）',
  carton: '纸箱码放（高孔隙）'
};
