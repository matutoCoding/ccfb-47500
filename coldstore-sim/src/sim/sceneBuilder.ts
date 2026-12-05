import type { FanSpec, Vec3, Warehouse } from '../types';
import type { GridConfig } from '../types';

export const F_SOLID = 1 << 0;
export const F_FAN_OUT = 1 << 1;
export const F_FAN_IN = 1 << 2;
export const F_DOOR = 1 << 3;
export const F_RACK = 1 << 4;
export const F_CARGO = 1 << 5;

/** GPU FanData 结构（与 WGSL 对齐，48 字节） */
export interface GpuFan {
  pos: Vec3;
  outletHalf: number;
  dir: Vec3;
  speed: number;
  supplyTemp: number;
  pad0: number;
  pad1: number;
  pad2: number;
}

/** 货位格子（用于温度超标标红） */
export interface CargoCell {
  i: number;
  j: number;
  k: number;
  row: number;
  level: number;
  col: number;
  /** 世界坐标中心 */
  center: Vec3;
}

/** 货架实体盒（渲染用） */
export interface RackBox {
  min: Vec3;
  max: Vec3;
  row: number;
}

export interface BuiltScene {
  grid: GridConfig;
  dx: number;
  dy: number;
  dz: number;
  flags: Uint32Array<ArrayBuffer>;
  fans: GpuFan[];
  cargoCells: CargoCell[];
  rackBoxes: RackBox[];
  initialTemp: Float32Array;
  initialHum: Float32Array;
}

const idx = (g: GridConfig, i: number, j: number, k: number) =>
  i + g.nx * (j + g.ny * k);

/** 依据库房尺寸选网格，目标单元 0.4~0.6m，总单元控制在 ~4 万以内 */
export function chooseGrid(wh: Warehouse): GridConfig {
  const target = 0.55;
  let nx = Math.round(wh.length / target);
  let ny = Math.round(wh.height / target);
  let nz = Math.round(wh.width / target);
  nx = Math.max(16, Math.min(nx, 64));
  ny = Math.max(12, Math.min(ny, 24));
  nz = Math.max(12, Math.min(nz, 40));
  return { nx, ny, nz };
}

export function buildScene(wh: Warehouse, grid?: GridConfig): BuiltScene {
  const g = grid ?? chooseGrid(wh);
  const dx = wh.length / g.nx;
  const dy = wh.height / g.ny;
  const dz = wh.width / g.nz;
  const flags = new Uint32Array(g.nx * g.ny * g.nz);

  // 1. 六面墙实体
  for (let k = 0; k < g.nz; k++) {
    for (let j = 0; j < g.ny; j++) {
      for (let i = 0; i < g.nx; i++) {
        if (i === 0 || i === g.nx - 1 || j === 0 || j === g.ny - 1 || k === 0 || k === g.nz - 1) {
          flags[idx(g, i, j, k)] |= F_SOLID;
        }
      }
    }
  }

  // 2. 门洞：清除对应墙面实体并打标
  const door = wh.door;
  const doorLo = door.center - door.width / 2;
  const doorHi = door.center + door.width / 2;
  for (let j = 1; j < g.ny - 1; j++) {
    const yc = (j + 0.5) * dy;
    if (yc > door.height) continue;
    if (door.wall === 'z-' || door.wall === 'z+') {
      const k = door.wall === 'z-' ? 0 : g.nz - 1;
      for (let i = 1; i < g.nx - 1; i++) {
        const xc = (i + 0.5) * dx;
        if (xc >= doorLo && xc <= doorHi) {
          flags[idx(g, i, j, k)] &= ~F_SOLID;
          flags[idx(g, i, j, k)] |= F_DOOR;
        }
      }
    } else {
      const i = door.wall === 'x-' ? 0 : g.nx - 1;
      for (let k = 1; k < g.nz - 1; k++) {
        const zc = (k + 0.5) * dz;
        if (zc >= doorLo && zc <= doorHi) {
          flags[idx(g, i, j, k)] &= ~F_SOLID;
          flags[idx(g, i, j, k)] |= F_DOOR;
        }
      }
    }
  }

  // 3. 货架：沿 X 排开，留巷道；每排整体作为孔隙阻力区
  const rack = wh.rack;
  const aisleFrac = 0.32; // 巷道占比
  const rowPitch = wh.length / rack.rows;
  const rackDepth = rowPitch * (1 - aisleFrac);
  const rackBoxes: RackBox[] = [];
  const cargoCells: CargoCell[] = [];
  const zMargin = 0.8;
  const yBase = 0.4;
  const yTop = wh.height - 1.2;
  const levelH = (yTop - yBase) / rack.levels;

  for (let r = 0; r < rack.rows; r++) {
    const x0 = r * rowPitch + (rowPitch - rackDepth) / 2;
    const x1 = x0 + rackDepth;
    rackBoxes.push({ min: { x: x0, y: yBase, z: zMargin }, max: { x: x1, y: yTop, z: wh.width - zMargin }, row: r });

    const i0 = Math.max(1, Math.floor(x0 / dx));
    const i1 = Math.min(g.nx - 2, Math.ceil(x1 / dx));
    const k0 = Math.max(1, Math.floor(zMargin / dz));
    const k1 = Math.min(g.nz - 2, Math.floor((wh.width - zMargin) / dz));
    const j0 = Math.max(1, Math.floor(yBase / dy));
    const j1 = Math.min(g.ny - 2, Math.floor(yTop / dy));

    for (let i = i0; i <= i1; i++) {
      for (let j = j0; j <= j1; j++) {
        for (let k = k0; k <= k1; k++) {
          const id = idx(g, i, j, k);
          if (flags[id] & F_SOLID) continue;
          flags[id] |= F_RACK;
          // 每层中上部单元作为货位热源与超标监测点
          const level = Math.min(rack.levels - 1, Math.floor((j - j0) / Math.max(1, Math.floor(levelH / dy))));
          if ((i + j + k) % 3 === 0) {
            flags[id] |= F_CARGO;
            cargoCells.push({
              i, j, k,
              row: r,
              level,
              col: Math.min(rack.columns - 1, Math.floor(((k - k0) / Math.max(1, k1 - k0)) * rack.columns)),
              center: { x: (i + 0.5) * dx, y: (j + 0.5) * dy, z: (k + 0.5) * dz }
            });
          }
        }
      }
    }
  }

  // 4. 风机：出风口标记（风机所在单元不做实体，避免压在墙里）
  const gpuFans: GpuFan[] = wh.fans.map((f: FanSpec) => {
    const speed = f.flowRateM3H / 3600 / (f.outletSize * f.outletSize);
    const gi = Math.round(f.position.x / dx);
    const gj = Math.round(f.position.y / dy);
    const gk = Math.round(f.position.z / dz);
    const r = Math.max(1, Math.ceil(f.outletSize / Math.max(dx, dy, dz)));
    for (let i = Math.max(1, gi - r); i <= Math.min(g.nx - 2, gi + r); i++) {
      for (let j = Math.max(1, gj - r); j <= Math.min(g.ny - 2, gj + r); j++) {
        for (let k = Math.max(1, gk - r); k <= Math.min(g.nz - 2, gk + r); k++) {
          const id = idx(g, i, j, k);
          flags[id] &= ~F_SOLID;
          flags[id] |= F_FAN_OUT;
        }
      }
    }
    // 回风口：风机背向 1~2 个单元
    const ri = Math.round(gi - f.direction.x * 1.5);
    const rj = Math.round(gj - f.direction.y * 1.5);
    const rk = Math.round(gk - f.direction.z * 1.5);
    for (let i = Math.max(1, ri - r); i <= Math.min(g.nx - 2, ri + r); i++) {
      for (let j = Math.max(1, rj - r); j <= Math.min(g.ny - 2, rj + r); j++) {
        for (let k = Math.max(1, rk - r); k <= Math.min(g.nz - 2, rk + r); k++) {
          const id = idx(g, i, j, k);
          if (!(flags[id] & F_FAN_OUT)) flags[id] |= F_FAN_IN;
        }
      }
    }
    return {
      pos: { ...f.position },
      outletHalf: f.outletSize / 2,
      dir: { ...f.direction },
      speed,
      supplyTemp: f.supplyTempC,
      pad0: 0, pad1: 0, pad2: 0
    };
  });

  // 5. 初始场：全场库温，湿度归一化
  const n = g.nx * g.ny * g.nz;
  const initialTemp = new Float32Array(n);
  const initialHum = new Float32Array(n);
  initialTemp.fill(wh.setTempC);
  initialHum.fill(wh.humidityRH / 100);

  return { grid: g, dx, dy, dz, flags, fans: gpuFans, cargoCells, rackBoxes, initialTemp, initialHum };
}
