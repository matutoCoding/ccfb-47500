// 仿真总控：LBM 流场/温度场 + 霜层时间推进 + 开门事件 + 矢量采样
import { advanceFrost, airflowRatio, createFrostState, doorHumidityBoost } from '../core/frost.ts';
import { buildGeometry, evaluateCargo, type Geometry } from '../core/geometry.ts';
import type { CargoCellState, DoorEvent, FrostState, Storehouse } from '../types.ts';
import { LbmSolver } from '../gpu/LbmSolver.ts';
import type { ArrowData } from '../render/SceneRenderer.ts';

export interface SimSnapshot {
  cargo: CargoCellState[];
  frost: FrostState[];
  arrows: ArrowData[];
  velocity: Float32Array;
  temperature: Float32Array;
  stats: { avgSpeed: number; maxSpeed: number; avgTemp: number; simSeconds: number };
  effectiveRh: number;
}

export class SimController {
  readonly scheme: Storehouse;
  readonly geo: Geometry;
  readonly solver: LbmSolver;
  frost: FrostState[];
  door: DoorEvent = { active: false, openSeconds: 0, forkliftTrips: 0 };
  private simHours = 0;
  private effectiveRh: number;

  constructor(device: GPUDevice, scheme: Storehouse, dx = 0.4) {
    this.scheme = scheme;
    this.geo = buildGeometry(scheme, dx);
    this.solver = new LbmSolver(device, this.geo, scheme);
    this.frost = scheme.fans.map((f) => createFrostState(f.id));
    this.effectiveRh = scheme.humidityRh;
    this.syncFanRatios();
  }

  /** 霜层堵塞 → 风机格子速度折减 */
  private syncFanRatios() {
    const ratios = this.frost.map((f) => airflowRatio(f.blockage));
    this.solver.setAirflowRatios(ratios);
  }

  /** 推进流场（格子步），并在累计物理时间达到 1h 时推进一次霜层 */
  async advance(lbmSteps: number): Promise<void> {
    this.solver.step(lbmSteps, this.door.active);
    if (this.door.active) {
      this.door.openSeconds += this.solver.latticeTime * lbmSteps;
    }
    const hours = this.solver.simulatedSeconds / 3600;
    while (this.simHours < hours) {
      this.simHours += 1;
      this.tickFrost(1);
    }
  }

  /** 直接按小时推进霜层（结霜分析页面用，不跑流场） */
  tickFrost(dtHours: number) {
    this.effectiveRh = this.scheme.humidityRh +
      (this.door.active
        ? doorHumidityBoost(
          this.scheme.setTemp, this.scheme.humidityRh,
          this.scheme.ambientTemp, this.scheme.ambientRh,
          Math.max(1, this.door.openSeconds),
        )
        : 0);
    this.frost = this.frost.map((fs, i) => {
      const fan = this.scheme.fans[i];
      const faceVelocity = 3 * airflowRatio(fs.blockage);
      const r = advanceFrost(fs, {
        airTempC: this.scheme.setTemp,
        humidityRh: Math.min(100, this.effectiveRh),
        surfaceTempC: fan.supplyTemp - 6,
        faceVelocity,
        dtHours,
      });
      return r.state;
    });
    this.syncFanRatios();
  }

  setDoor(active: boolean, trips = 0) {
    if (active && !this.door.active) {
      this.door = { active: true, openSeconds: 0, forkliftTrips: trips };
    } else if (!active) {
      this.door = { active: false, openSeconds: this.door.openSeconds, forkliftTrips: trips };
    }
    this.solver.setDoor(active);
  }

  /** 手动化霜（模拟现场电加热化霜） */
  manualDefrost() {
    this.frost = this.frost.map((f) => ({
      ...f,
      thicknessMm: 0.4,
      blockage: 0,
      defrostCount: f.defrostCount + 1,
      defrostEnergyKwh: f.defrostEnergyKwh + 28,
      history: [...f.history, {
        hours: f.elapsedHours, thicknessMm: 0.4, blockage: 0, humidityRh: this.effectiveRh,
      }],
    }));
    this.syncFanRatios();
  }

  async snapshot(arrowStride = 4): Promise<SimSnapshot> {
    const { velocity, temperature } = await this.solver.readback();
    const cargo = evaluateCargo(this.geo, temperature, this.scheme.cargoTempLimit);
    const arrows = this.sampleArrows(velocity, arrowStride);
    const stats = await this.solver.stats();
    return {
      cargo, frost: this.frost, arrows, velocity, temperature,
      stats: { ...stats, simSeconds: this.solver.simulatedSeconds },
      effectiveRh: this.effectiveRh,
    };
  }

  /** 在流体格子上按步长采样风速箭头，速度映射颜色与长度 */
  private sampleArrows(velocity: Float32Array, stride: number): ArrowData[] {
    const g = this.geo;
    const gx = this.scheme.inner.x / g.nx;
    const gy = this.scheme.inner.y / g.ny;
    const gz = this.scheme.inner.z / g.nz;
    const arrows: ArrowData[] = [];
    const maxV = Math.max(0.5, ...g.fanBoundaries.map((f) => f.speed));
    for (let k = 1; k < g.nz - 1; k += stride) {
      for (let j = 1; j < g.ny - 1; j += stride) {
        for (let i = 1; i < g.nx - 1; i += stride) {
          const c = i + g.nx * (k + g.nz * j);
          if (g.solid[c]) continue;
          const ux = velocity[c * 4];
          const uy = velocity[c * 4 + 1];
          const uz = velocity[c * 4 + 2];
          const speed = Math.hypot(ux, uy, uz);
          if (speed < 0.06) continue;
          const n = speed || 1;
          const len = Math.min(2.2, 0.6 + speed * 0.55);
          const t = Math.min(1, speed / maxV);
          // 低速青蓝 → 高速橙红
          const color: [number, number, number] = [
            0.15 + 0.8 * t, 0.75 - 0.55 * t, 0.9 - 0.75 * t,
          ];
          arrows.push({
            origin: { x: i * gx, y: j * gy, z: k * gz },
            dir: { x: (ux / n) * len, y: (uy / n) * len, z: (uz / n) * len },
            color,
            shaftLen: len,
          });
        }
      }
    }
    return arrows.slice(0, 2500);
  }

  get hoursElapsed() { return this.simHours; }

  destroy() {
    this.solver.destroy();
  }
}
