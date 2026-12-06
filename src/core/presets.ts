// 三座测试库房预置方案
import type { Storehouse } from '../types.ts';

function fan(
  id: string,
  airflow: number,
  supplyTemp: number,
  position: { x: number; y: number; z: number },
  direction: { x: number; y: number; z: number },
  coolingKw = 18,
  powerKw = 2.2,
) {
  return {
    id, airflow, supplyTemp, position, direction,
    outletArea: 0.36, coolingKw, powerKw,
  };
}

export function presetWarehouses(): Storehouse[] {
  const now = Date.now();
  return [
    {
      id: 'wh-a-endwall',
      name: 'A库·端墙机单侧送风（现状方案）',
      inner: { x: 24, y: 7.5, z: 16 },
      insulationThickness: 0.15,
      insulationLambda: 0.028,
      setTemp: -18,
      humidityRh: 82,
      ambientTemp: 32,
      ambientRh: 70,
      racks: {
        rows: 4, levels: 4, baysPerRow: 8,
        stackMode: 'bulk',
        slotWidth: 2.2, slotHeight: 1.55, slotDepth: 1.6,
      },
      fans: [
        fan('F1', 9000, -22, { x: 1.2, y: 6.4, z: 4 }, { x: 1, y: -0.08, z: 0 }),
        fan('F2', 9000, -22, { x: 1.2, y: 6.4, z: 12 }, { x: 1, y: -0.08, z: 0 }),
      ],
      door: { side: 'south', centerAlong: 12, width: 3.2, height: 3.4 },
      cargoTempLimit: -15,
      note: '两台冷风机集中在西端墙，货架深处送风死角，湿度 82%，结霜严重。',
      updatedAt: now,
    },
    {
      id: 'wh-b-ducted',
      name: 'B库·双侧对吹+留槽货架（改进方案）',
      inner: { x: 24, y: 7.5, z: 16 },
      insulationThickness: 0.2,
      insulationLambda: 0.024,
      setTemp: -20,
      humidityRh: 75,
      ambientTemp: 32,
      ambientRh: 70,
      racks: {
        rows: 4, levels: 4, baysPerRow: 8,
        stackMode: 'slotted',
        slotWidth: 2.2, slotHeight: 1.55, slotDepth: 1.6,
      },
      fans: [
        fan('F1', 7500, -24, { x: 1.2, y: 6.4, z: 4 }, { x: 1, y: -0.05, z: 0 }),
        fan('F2', 7500, -24, { x: 1.2, y: 6.4, z: 12 }, { x: 1, y: -0.05, z: 0 }),
        fan('F3', 7500, -24, { x: 22.8, y: 6.4, z: 4 }, { x: -1, y: -0.05, z: 0 }),
        fan('F4', 7500, -24, { x: 22.8, y: 6.4, z: 12 }, { x: -1, y: -0.05, z: 0 }),
      ],
      door: { side: 'south', centerAlong: 12, width: 3.2, height: 3.4 },
      cargoTempLimit: -17,
      note: '东西两端对吹缩短射程，货架留竖向通风槽，保温加厚至 200mm。',
      updatedAt: now,
    },
    {
      id: 'wh-c-rooftop',
      name: 'C库·顶置回旋送风（高温库改造）',
      inner: { x: 18, y: 9, z: 12 },
      insulationThickness: 0.15,
      insulationLambda: 0.028,
      setTemp: -5,
      humidityRh: 88,
      ambientTemp: 30,
      ambientRh: 78,
      racks: {
        rows: 3, levels: 5, baysPerRow: 6,
        stackMode: 'pallet',
        slotWidth: 2.4, slotHeight: 1.5, slotDepth: 1.8,
      },
      fans: [
        fan('F1', 11000, -9, { x: 6, y: 8.2, z: 6 }, { x: 0, y: -1, z: 0.2 }, 24, 3),
        fan('F2', 11000, -9, { x: 12, y: 8.2, z: 6 }, { x: 0, y: -1, z: -0.2 }, 24, 3),
      ],
      door: { side: 'west', centerAlong: 6, width: 3, height: 3.2 },
      cargoTempLimit: -2,
      note: '高湿度保鲜库（88% RH），顶置风机垂直射流，考验结霜模型湿度响应。',
      updatedAt: now,
    },
  ];
}
