// 库房几何 → 仿真网格映射
//
// 网格按固定格子边长 dx 划分（默认 0.4m，兼顾精度与 WebGPU 显存）。
// 产出：
//   solid      Uint8 数组，1=固体（墙/货架/货物），0=流体
//   fanCells   风机出风格子及方向、目标速度
//   doorCells  开门时的热流入口格子
//   cargoCells 货位中心格子（用于温度超标标红）
import type { CargoCellState, FanSpec, StackMode, Storehouse, Vec3 } from '../types.ts';

export interface FanBoundary {
  index: number;
  i: number;
  j: number;
  k: number;
  fanId: string;
  ux: number;
  uy: number;
  uz: number;
  /** 目标出风速度 m/s */
  speed: number;
  supplyTemp: number;
  /** 回风格索引（零梯度出口，与送风配对保证质量守恒），无合适位置时为 -1 */
  returnIndex: number;
  /** 出风面格簇（含中心，3×3 截面），整体施加速度边界增强射流刚性 */
  outletCells: number[];
}

export interface DoorBoundary {
  indices: number[];
  ambientTemp: number;
}

export interface CargoCell {
  row: number;
  level: number;
  bay: number;
  index: number;
  center: Vec3;
}

export interface Geometry {
  nx: number;
  ny: number;
  nz: number;
  dx: number;
  solid: Uint8Array;
  fanBoundaries: FanBoundary[];
  doorBoundary: DoorBoundary;
  cargoCells: CargoCell[];
  /** 货架占据的流体格子（用于孔隙率，slotted 模式留通风槽） */
  rackSolid: Uint8Array;
}

export function idx(g: { nx: number; nz: number }, i: number, j: number, k: number): number {
  return i + g.nx * (k + g.nz * j);
}

const STACK_GAP: Record<string, number> = {
  bulk: 0.02,
  pallet: 0.1,
  slotted: 0.22,
};

export function buildGeometry(s: Storehouse, dx = 0.35): Geometry {
  const nx = Math.max(12, Math.round(s.inner.x / dx));
  const ny = Math.max(10, Math.round(s.inner.y / dx));
  const nz = Math.max(12, Math.round(s.inner.z / dx));
  const gx = s.inner.x / nx;
  const gy = s.inner.y / ny;
  const gz = s.inner.z / nz;
  const cellDx = (gx + gy + gz) / 3;
  const n = nx * ny * nz;

  const solid = new Uint8Array(n);
  const rackSolid = new Uint8Array(n);
  const G = { nx, nz };

  const mark = (i: number, j: number, k: number, arr: Uint8Array = solid) => {
    if (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz) return;
    arr[idx(G, i, j, k)] = 1;
  };

  // 1) 外墙（最外一层）
  for (let j = 0; j < ny; j++) {
    for (let k = 0; k < nz; k++) {
      mark(0, j, k);
      mark(nx - 1, j, k);
    }
  }
  for (let i = 0; i < nx; i++) {
    for (let j = 0; j < ny; j++) {
      mark(i, j, 0);
      mark(i, j, nz - 1);
    }
  }
  for (let i = 0; i < nx; i++) {
    for (let k = 0; k < nz; k++) {
      mark(i, 0, k);
      mark(i, ny - 1, k);
    }
  }

  // 2) 货架：rows 排并排（沿 x），每排 baysPerRow 个货位（沿 z），levels 层（沿 y）
  const r = s.racks;
  const gap = STACK_GAP[r.stackMode] ?? 0.1;
  const aisle = Math.max(0.9, cellDx * 3); // 叉车通道
  const totalRackX = r.rows * r.slotWidth + (r.rows - 1) * aisle;
  const x0 = Math.max(cellDx, (s.inner.x - totalRackX) / 2);
  const z0 = Math.max(cellDx * 1.5, (s.inner.z - r.baysPerRow * r.slotDepth) / 2);
  const y0 = cellDx * 1.2; // 货架离地

  const cargoCells: CargoCell[] = [];

  // 货物块在【格子空间】生成。粗网格下货位中心间距常只有 2~3 格，
  // 块半径必须严格小于半间距，否则相邻货物块边缘相接会拼成连续固体板、
  // 把流体层整层封死。因此货物统一用中心单格（半径 0）表达体量，
  // 堆码方式通过 z 向填充密度与通风槽区分，气流通道由块间留白天然保证。
  const blockRadius: Record<StackMode, { x: number; y: number; z: number }> = {
    bulk: { x: 0, y: 0, z: 0 },
    pallet: { x: 0, y: 0, z: 0 },
    slotted: { x: 0, y: 0, z: 0 },
  };

  for (let row = 0; row < r.rows; row++) {
    const rackXa = x0 + row * (r.slotWidth + aisle);
    const rackXb = rackXa + r.slotWidth - gap;
    const cxRack = (rackXa + rackXb) / 2;
    const ciRack = Math.min(nx - 2, Math.max(1, Math.round(cxRack / gx)));
    for (let lvl = 0; lvl < r.levels; lvl++) {
      const ya = y0 + lvl * r.slotHeight + gap * 0.5;
      const yb = y0 + (lvl + 1) * r.slotHeight - gap;
      const cyLvl = (ya + yb) / 2;
      const cjLvl = Math.min(ny - 2, Math.max(1, Math.round(cyLvl / gy)));
      // 不建贯通层板/横梁：货架框架用渲染层线框表达，仿真域只保留独立货物块
      for (let bay = 0; bay < r.baysPerRow; bay++) {
        const za = z0 + bay * r.slotDepth + gap;
        const zb = za + r.slotDepth - gap * 2;
        const czBay = (za + zb) / 2;
        const ckBay = Math.min(nz - 2, Math.max(1, Math.round(czBay / gz)));
        const rad = blockRadius[r.stackMode];
        // 限制货物块不贴外墙/屋面：四周至少退 2 格，顶部留完整回流层，
        // 避免块与墙夹住流体形成封闭单格口袋，保证全库流体单连通
        const ia = Math.max(2, ciRack - rad.x);
        const ib = Math.min(nx - 3, ciRack + rad.x);
        const ja = Math.max(2, cjLvl - rad.y);
        const jb = Math.min(ny - 3, cjLvl + rad.y);
        const ka = Math.max(2, ckBay - rad.z);
        const kb = Math.min(nz - 3, ckBay + rad.z);
        for (let bi = ia; bi <= ib; bi++) {
          for (let bj = ja; bj <= jb; bj++) {
            for (let bk = ka; bk <= kb; bk++) {
              if (r.stackMode === 'slotted' && bi % 3 === 1) continue; // 竖向通风槽
              mark(bi, bj, bk, rackSolid);
            }
          }
        }
        cargoCells.push({
          row,
          level: lvl,
          bay,
          index: idx(G, ciRack, cjLvl, ckBay),
          center: { x: cxRack, y: cyLvl, z: czBay },
        });
      }
    }
  }
  // 货架遮罩并入总固体
  for (let q = 0; q < n; q++) if (rackSolid[q]) solid[q] = 1;

  // 2.5) 风机安装位预留空气域（现场风机前有检修/送风空间，1m 半径立方）
  for (const fan of s.fans) {
    const ia = Math.max(1, Math.floor((fan.position.x - 1) / gx));
    const ib = Math.min(nx - 2, Math.ceil((fan.position.x + 1) / gx));
    const ja = Math.max(1, Math.floor((fan.position.y - 0.8) / gy));
    const jb = Math.min(ny - 2, Math.ceil((fan.position.y + 0.4) / gy));
    const ka = Math.max(1, Math.floor((fan.position.z - 1) / gz));
    const kb = Math.min(nz - 2, Math.ceil((fan.position.z + 1) / gz));
    for (let i = ia; i <= ib; i++) {
      for (let j = ja; j <= jb; j++) {
        for (let k = ka; k <= kb; k++) {
          solid[idx(G, i, j, k)] = 0;
          rackSolid[idx(G, i, j, k)] = 0;
        }
      }
    }
  }

  // 3) 风机出风格子：取位置附近的流体格子
  const fanBoundaries: FanBoundary[] = [];
  for (const fan of s.fans) {
    const fb = resolveFanBoundary(fan, solid, G, gx, gy, gz);
    if (fb) fanBoundaries.push(fb);
  }

  // 4) 门：墙面矩形区域，开门时把这些格子恢复为流体并施加热流边界
  const doorBoundary = buildDoor(s, G, gx, gy, gz, nx, ny, nz);

  return {
    nx, ny, nz, dx: cellDx,
    solid, rackSolid, fanBoundaries, doorBoundary, cargoCells,
  };
}

function resolveFanBoundary(
  fan: FanSpec,
  solid: Uint8Array,
  G: { nx: number; nz: number },
  gx: number, gy: number, gz: number,
): FanBoundary | null {
  const nx = G.nx, nz = G.nz;
  const ny = Math.floor(solid.length / (nx * nz));
  const ci = Math.min(nx - 2, Math.max(1, Math.round(fan.position.x / gx)));
  const cj = Math.min(ny - 2, Math.max(1, Math.round(fan.position.y / gy)));
  const ck = Math.min(nz - 2, Math.max(1, Math.round(fan.position.z / gz)));

  // 在安装位置邻域内找最近的流体格子（风机可能贴墙/贴顶安装）
  let best: { i: number; j: number; k: number; d: number } | null = null;
  for (let di = -2; di <= 2; di++) {
    for (let dj = -2; dj <= 2; dj++) {
      for (let dk = -2; dk <= 2; dk++) {
        const i = ci + di, j = cj + dj, k = ck + dk;
        if (i <= 0 || j <= 0 || k <= 0 || i >= nx - 1 || j >= ny - 1 || k >= nz - 1) continue;
        if (solid[idx(G, i, j, k)] !== 0) continue;
        const d = di * di + dj * dj + dk * dk;
        if (!best || d < best.d) best = { i, j, k, d };
      }
    }
  }
  if (!best) return null;
  const dl = Math.hypot(fan.direction.x, fan.direction.y, fan.direction.z) || 1;
  const dxn = fan.direction.x / dl;
  const dyn = fan.direction.y / dl;
  const dzn = fan.direction.z / dl;
  const speed = (fan.airflow / 3600) / Math.max(fan.outletArea, 0.05);

  // 回风格：回风口与送风口隔开数格，让射流走完整循环再回风，避免气流短路。
  // 沿墙面切向（z）偏移找远端流体格。
  let returnIndex = -1;
  for (const off of [5, 6, 4, 7, -5, -6, -4]) {
    for (const [di, dj, dk] of [[0, 0, off], [0, -1, off], [0, -2, off]] as const) {
      const ri = best.i + di, rj = best.j + dj, rk = best.k + dk;
      if (ri > 1 && rj > 1 && rk > 1 && ri < nx - 2 && rj < ny - 2 && rk < nz - 2 &&
        solid[idx(G, ri, rj, rk)] === 0 &&
        idx(G, ri, rj, rk) !== idx(G, best.i, best.j, best.k)) {
        returnIndex = idx(G, ri, rj, rk);
        break;
      }
    }
    if (returnIndex >= 0) break;
  }
  // 兜底：邻域流体格
  if (returnIndex < 0) {
    for (const [di, dj, dk] of [[0, -1, 0], [0, 0, 1], [0, 0, -1]] as const) {
      const ri = best.i + di, rj = best.j + dj, rk = best.k + dk;
      if (ri > 0 && rj > 0 && rk > 0 && ri < nx - 1 && rj < ny - 1 && rk < nz - 1 &&
        solid[idx(G, ri, rj, rk)] === 0) {
        returnIndex = idx(G, ri, rj, rk);
        break;
      }
    }
  }

  // 出风面格簇：在垂直于主送风方向的平面上取 3×3 流体格，
  // 让风机以一个面而非单格注入动量，射流更接近真实风机的刚性贴附射流。
  const outletCells: number[] = [];
  // 主方向沿 x 时，出风面是 y-z 平面；沿 y 时是 x-z 平面
  const alongX = Math.abs(dxn) >= Math.abs(dyn) && Math.abs(dxn) >= Math.abs(dzn);
  for (let a = -1; a <= 1; a++) {
    for (let b = -1; b <= 1; b++) {
      const oi = alongX ? best.i : best.i + a;
      const oj = alongX ? best.j + a : best.j + b;
      const ok = alongX ? best.k + b : best.k + a;
      if (oi > 0 && oj > 0 && ok > 0 && oi < nx - 1 && oj < ny - 1 && ok < nz - 1 &&
        solid[idx(G, oi, oj, ok)] === 0) {
        outletCells.push(idx(G, oi, oj, ok));
      }
    }
  }
  if (outletCells.length === 0) outletCells.push(idx(G, best.i, best.j, best.k));

  return {
    index: idx(G, best.i, best.j, best.k),
    i: best.i, j: best.j, k: best.k, fanId: fan.id,
    ux: dxn,
    uy: dyn,
    uz: dzn,
    speed: Math.min(speed, 12),
    supplyTemp: fan.supplyTemp,
    returnIndex,
    outletCells,
  };
}

function buildDoor(
  s: Storehouse,
  G: { nx: number; nz: number },
  gx: number, gy: number, gz: number,
  nx: number, ny: number, nz: number,
): DoorBoundary {
  const indices: number[] = [];
  const d = s.door;
  const along0 = d.centerAlong - d.width / 2;
  const along1 = d.centerAlong + d.width / 2;
  const h1 = d.height;

  const pushWall = (wallI: number | null, wallK: number | null) => {
    const a0 = Math.floor(along0 / (wallI !== null ? gz : gx));
    const a1 = Math.ceil(along1 / (wallI !== null ? gz : gx));
    const j1 = Math.ceil(h1 / gy);
    for (let a = Math.max(1, a0); a < Math.min(wallI !== null ? nz - 1 : nx - 1, a1); a++) {
      for (let j = 1; j < Math.min(ny - 1, j1); j++) {
        const i = wallI !== null ? wallI : a;
        const k = wallK !== null ? wallK : a;
        const q = idx(G, i, j, k);
        indices.push(q);
      }
    }
  };

  switch (d.side) {
    case 'west': pushWall(1, null); break;
    case 'east': pushWall(nx - 2, null); break;
    case 'south': pushWall(null, 1); break;
    case 'north': pushWall(null, nz - 2); break;
  }
  return { indices, ambientTemp: s.ambientTemp };
}

/** 从温度场读取货位状态并标红 */
export function evaluateCargo(
  geo: Geometry,
  tempField: Float32Array,
  limitC: number,
): CargoCellState[] {
  return geo.cargoCells.map((c) => {
    const tempC = tempField[c.index];
    return {
      row: c.row,
      level: c.level,
      bay: c.bay,
      center: c.center,
      tempC: Number.isFinite(tempC) ? tempC : 0,
      overLimit: tempC > limitC,
    };
  });
}
