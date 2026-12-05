import type { FanSpec, Vec3, Warehouse } from '../types';

let fanSeq = 0;
function fan(partial: Omit<FanSpec, 'id'>): FanSpec {
  fanSeq += 1;
  return { id: `fan-${fanSeq}`, ...partial };
}

const v = (x: number, y: number, z: number): Vec3 => ({ x, y, z });

/**
 * 三座测试库房：
 * A 小型库 12×8×6 —— 单台吊顶冷风机（基准方案）
 * B 中型库 20×12×8 —— 两台对吹冷风机（对吹方案）
 * C 大型库 30×18×10 —— 三台分布式冷风机（分布式方案）
 */
export function createSeedWarehouses(): Warehouse[] {
  const now = Date.now();

  const whA: Warehouse = {
    id: 'wh-seed-a',
    name: 'A库·小型单风机（12×8×6）',
    length: 12,
    width: 8,
    height: 6,
    insulationThickness: 0.15,
    insulationK: 0.024,
    setTempC: -20,
    humidityRH: 85,
    rack: {
      rows: 4,
      levels: 4,
      columns: 6,
      stackMode: 'pallet',
      fillRate: 0.8,
      cargoTempC: -18,
      cargoHeatWPerTon: 8
    },
    fans: [
      fan({
        name: '1#吊顶风机',
        flowRateM3H: 12000,
        supplyTempC: -24,
        position: v(6, 5.4, 4),
        direction: v(0, 0, -1),
        outletSize: 0.7,
        powerKW: 2.2,
        cop: 2.0
      })
    ],
    door: { wall: 'z-', width: 2.4, height: 3.0, center: 6, outsideTempC: 28, outsideRH: 70 },
    alarmTempC: -15,
    createdAt: now,
    updatedAt: now
  };

  const whB: Warehouse = {
    id: 'wh-seed-b',
    name: 'B库·中型双风机对吹（20×12×8）',
    length: 20,
    width: 12,
    height: 8,
    insulationThickness: 0.18,
    insulationK: 0.022,
    setTempC: -22,
    humidityRH: 88,
    rack: {
      rows: 6,
      levels: 5,
      columns: 10,
      stackMode: 'carton',
      fillRate: 0.75,
      cargoTempC: -20,
      cargoHeatWPerTon: 7
    },
    fans: [
      fan({
        name: '1#端墙风机',
        flowRateM3H: 15000,
        supplyTempC: -26,
        position: v(2, 7.2, 6),
        direction: v(1, 0, 0),
        outletSize: 0.8,
        powerKW: 3.0,
        cop: 2.1
      }),
      fan({
        name: '2#端墙风机',
        flowRateM3H: 15000,
        supplyTempC: -26,
        position: v(18, 7.2, 6),
        direction: v(-1, 0, 0),
        outletSize: 0.8,
        powerKW: 3.0,
        cop: 2.1
      })
    ],
    door: { wall: 'z-', width: 3.0, height: 3.2, center: 10, outsideTempC: 30, outsideRH: 75 },
    alarmTempC: -17,
    createdAt: now + 1,
    updatedAt: now + 1
  };

  const whC: Warehouse = {
    id: 'wh-seed-c',
    name: 'C库·大型三风机分布式（30×18×10）',
    length: 30,
    width: 18,
    height: 10,
    insulationThickness: 0.2,
    insulationK: 0.02,
    setTempC: -23,
    humidityRH: 90,
    rack: {
      rows: 8,
      levels: 6,
      columns: 14,
      stackMode: 'bulk',
      fillRate: 0.85,
      cargoTempC: -21,
      cargoHeatWPerTon: 6
    },
    fans: [
      fan({
        name: '1#分布式风机',
        flowRateM3H: 18000,
        supplyTempC: -27,
        position: v(6, 9, 9),
        direction: v(0, 0, -1),
        outletSize: 0.9,
        powerKW: 3.5,
        cop: 2.2
      }),
      fan({
        name: '2#分布式风机',
        flowRateM3H: 18000,
        supplyTempC: -27,
        position: v(15, 9, 9),
        direction: v(0, 0, -1),
        outletSize: 0.9,
        powerKW: 3.5,
        cop: 2.2
      }),
      fan({
        name: '3#分布式风机',
        flowRateM3H: 18000,
        supplyTempC: -27,
        position: v(24, 9, 9),
        direction: v(0, 0, -1),
        outletSize: 0.9,
        powerKW: 3.5,
        cop: 2.2
      })
    ],
    door: { wall: 'z-', width: 3.4, height: 3.5, center: 15, outsideTempC: 32, outsideRH: 80 },
    alarmTempC: -18,
    createdAt: now + 2,
    updatedAt: now + 2
  };

  return [whA, whB, whC];
}

/** 创建空白新库房的默认值 */
export function createBlankWarehouse(): Warehouse {
  const now = Date.now();
  fanSeq += 1;
  return {
    id: `wh-${now.toString(36)}`,
    name: '新建库房',
    length: 15,
    width: 10,
    height: 7,
    insulationThickness: 0.15,
    insulationK: 0.024,
    setTempC: -20,
    humidityRH: 85,
    rack: {
      rows: 5,
      levels: 4,
      columns: 8,
      stackMode: 'pallet',
      fillRate: 0.8,
      cargoTempC: -18,
      cargoHeatWPerTon: 8
    },
    fans: [
      fan({
        name: '1#风机',
        flowRateM3H: 14000,
        supplyTempC: -24,
        position: v(7.5, 6.2, 5),
        direction: v(0, 0, -1),
        outletSize: 0.75,
        powerKW: 2.8,
        cop: 2.0
      })
    ],
    door: { wall: 'z-', width: 2.6, height: 3.0, center: 7.5, outsideTempC: 28, outsideRH: 70 },
    alarmTempC: -15,
    createdAt: now,
    updatedAt: now
  };
}
