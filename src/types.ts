// 立体冷库仿真 —— 领域模型与类型定义

/** 三维尺寸（米） */
export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/** 货物堆码方式 */
export type StackMode = 'bulk' | 'pallet' | 'slotted';
// bulk    散装: 货位几乎被填满，留缝少
// pallet  托盘: 标准托盘留 10cm 操作缝
// slotted 留槽: 刻意留竖向通风槽

/** 货架配置 */
export interface RackConfig {
  /** 货架排数（沿 x 方向并排的独立货架数量） */
  rows: number;
  /** 层数（沿 y 方向） */
  levels: number;
  /** 每排货位数（沿 z 方向） */
  baysPerRow: number;
  /** 货物堆码方式 */
  stackMode: StackMode;
  /** 单个货位宽（x 向，米） */
  slotWidth: number;
  /** 单层层高（米） */
  slotHeight: number;
  /** 单个货位深（z 向，米） */
  slotDepth: number;
}

/** 冷风机安装位置（库内坐标，米；原点在库内一角地面） */
export interface FanSpec {
  id: string;
  /** 风量 m³/h */
  airflow: number;
  /** 出风温度 ℃ */
  supplyTemp: number;
  /** 安装中心坐标 */
  position: Vec3;
  /** 出风方向单位向量（归一化由代码保证） */
  direction: Vec3;
  /** 出风口有效面积 m²（决定出风速度） */
  outletArea: number;
  /** 制冷量 kW */
  coolingKw: number;
  /** 输入电功率 kW */
  powerKw: number;
}

/** 开门方向（哪面墙开门） */
export type DoorSide = 'north' | 'south' | 'east' | 'west';

/** 门配置 */
export interface DoorSpec {
  side: DoorSide;
  /** 门中心沿墙方向坐标 m */
  centerAlong: number;
  width: number;
  height: number;
}

/** 库房方案 */
export interface Storehouse {
  id: string;
  name: string;
  /** 库内净尺寸（不含保温层） */
  inner: Vec3;
  /** 保温层厚度 m */
  insulationThickness: number;
  /** 保温层导热系数 W/(m·K) */
  insulationLambda: number;
  /** 库温设定 ℃ */
  setTemp: number;
  /** 库内相对湿度 % */
  humidityRh: number;
  /** 外界环境温度 ℃ */
  ambientTemp: number;
  /** 外界相对湿度 % */
  ambientRh: number;
  racks: RackConfig;
  fans: FanSpec[];
  door: DoorSpec;
  /** 目标货位温度上限 ℃，超过即标红 */
  cargoTempLimit: number;
  /** 备注 */
  note?: string;
  updatedAt: number;
}

/** 仿真网格描述 */
export interface GridInfo {
  nx: number;
  ny: number;
  nz: number;
  /** 格子边长 m */
  dx: number;
}

/** 霜层状态（每台风机一条） */
export interface FrostState {
  fanId: string;
  /** 累计运行小时 */
  elapsedHours: number;
  /** 当前翅片霜层厚度 mm */
  thicknessMm: number;
  /** 当前霜密度 kg/m³ */
  frostDensity: number;
  /** 出风口堵塞率 0..1 */
  blockage: number;
  /** 累计化霜次数 */
  defrostCount: number;
  /** 累计化霜电耗 kWh */
  defrostEnergyKwh: number;
  /** 霜层历史采样（用于画曲线） */
  history: FrostSample[];
}

export interface FrostSample {
  hours: number;
  thicknessMm: number;
  blockage: number;
  humidityRh: number;
}

/** 单个货位的运行时温度状态 */
export interface CargoCellState {
  row: number;
  level: number;
  bay: number;
  /** 货位中心坐标 */
  center: Vec3;
  /** 当前温度 ℃ */
  tempC: number;
  overLimit: boolean;
}

/** 方案能耗对比结果行 */
export interface SchemeEnergyRow {
  schemeId: string;
  schemeName: string;
  fanCount: number;
  /** 风机周电耗 kWh */
  fanWeekKwh: number;
  /** 制冷周电耗 kWh（含保温传热 + 开门侵入） */
  coolingWeekKwh: number;
  /** 化霜周电耗 kWh */
  defrostWeekKwh: number;
  /** 周总电耗 kWh */
  totalWeekKwh: number;
  /** 周化霜次数 */
  defrostCount: number;
  /** 平均霜厚 mm */
  avgFrostMm: number;
  /** 超标货位占比 % */
  overLimitPct: number;
}

/** 开门侵入仿真事件 */
export interface DoorEvent {
  active: boolean;
  /** 已开启秒数 */
  openSeconds: number;
  /** 叉车进出次数（估计卷吸量） */
  forkliftTrips: number;
}
