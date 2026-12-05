import type { Warehouse } from '../types';
import { FlowSolver } from '../webgpu/flowSolver';
import { Renderer } from '../webgpu/renderer';
import type { CargoCell } from '../sim/sceneBuilder';

export interface SimStats {
  fps: number;
  simTimeS: number;
  maxSpeed: number;
  avgTempC: number;
  hotCount: number;
  hottest: number;
  coldest: number;
}

/** 管理一次 WebGPU 仿真会话（solver + renderer + RAF 循环） */
export class SimSession {
  solver: FlowSolver | null = null;
  renderer: Renderer | null = null;
  private raf = 0;
  private running = false;
  private wh: Warehouse;
  private canvas: HTMLCanvasElement;
  private readbackTimer = 0;
  private lastStats: SimStats = {
    fps: 0, simTimeS: 0, maxSpeed: 0, avgTempC: 0, hotCount: 0, hottest: 0, coldest: 0
  };
  onStats: ((s: SimStats) => void) | null = null;
  onHotCells: ((cells: CargoCell[]) => void) | null = null;
  /** 每帧仿真子步数（越大物理时间推进越快） */
  subSteps = 2;

  constructor(canvas: HTMLCanvasElement, wh: Warehouse) {
    this.canvas = canvas;
    this.wh = wh;
  }

  async start(): Promise<void> {
    this.solver = await FlowSolver.create(this.canvas, this.wh);
    this.solver.bindWarehouse(this.wh);
    this.renderer = new Renderer(this.solver.device, this.canvas, this.solver, this.wh);
    this.running = true;
    this.loop();
  }

  setDoor(open: boolean): void {
    if (this.solver) this.solver.doorOpen = open;
  }

  injectSmoke(): void {
    this.solver?.injectSmoke();
  }

  setSlice(axis: 0 | 1 | 2, index: number): void {
    if (!this.renderer) return;
    this.renderer.sliceAxis = axis;
    this.renderer.sliceIndex = index;
  }

  get sliceInfo(): { axis: 0 | 1 | 2; index: number; max: number } | null {
    if (!this.renderer || !this.solver) return null;
    const g = this.solver.scene.grid;
    const max = this.renderer.sliceAxis === 0 ? g.nx : this.renderer.sliceAxis === 1 ? g.ny : g.nz;
    return { axis: this.renderer.sliceAxis, index: this.renderer.sliceIndex, max };
  }

  toggleVectors(on: boolean): void {
    if (this.renderer) this.renderer.showVectors = on;
  }

  toggleSlice(on: boolean): void {
    if (this.renderer) this.renderer.showSlice = on;
  }

  toggleRacks(on: boolean): void {
    if (!this.renderer) return;
    this.renderer.showRacks = on;
  }

  private loop = (): void => {
    if (!this.running || !this.solver || !this.renderer) return;
    for (let s = 0; s < this.subSteps; s++) {
      this.solver.step(this.wh);
    }
    this.renderer.render();
    this.readbackTimer++;
    // 每 20 帧异步读回一次，更新箭头/报警/统计，避免回读拖慢主循环
    if (this.readbackTimer % 20 === 0) {
      void this.solver.readbackFields().then(({ vel, temp }) => {
        this.renderer?.updateArrows(vel);
        this.analyze(temp, vel);
      });
    }
    // 每帧只刷新帧率与物理时间，物理统计保留最近一次读回结果
    if (this.onStats && this.renderer) {
      this.lastStats.fps = this.renderer.fps;
      this.lastStats.simTimeS = this.solver.time;
      this.onStats({ ...this.lastStats });
    }
    this.raf = requestAnimationFrame(this.loop);
  };

  private analyze(temp: Float32Array, vel: Float32Array): void {
    const g = this.solver!.scene.grid;
    let maxSpeed = 0;
    let sumT = 0;
    let nT = 0;
    let hottest = -Infinity;
    let coldest = Infinity;
    for (let k = 1; k < g.nz - 1; k++) {
      for (let j = 1; j < g.ny - 1; j++) {
        for (let i = 1; i < g.nx - 1; i++) {
          const id = i + g.nx * (j + g.ny * k);
          const u = vel[id * 4], v = vel[id * 4 + 1], w = vel[id * 4 + 2];
          maxSpeed = Math.max(maxSpeed, Math.hypot(u, v, w));
          const t = temp[id * 4];
          sumT += t;
          nT++;
          hottest = Math.max(hottest, t);
          coldest = Math.min(coldest, t);
        }
      }
    }

    // 货位超标判定
    const hot: CargoCell[] = [];
    for (const cell of this.solver!.scene.cargoCells) {
      const id = cell.i + g.nx * (cell.j + g.ny * cell.k);
      if (temp[id * 4] > this.wh.alarmTempC) hot.push(cell);
    }
    this.renderer?.updateCargoAlarms(hot);
    this.onHotCells?.(hot);

    if (this.onStats) {
      const stats: SimStats = {
        fps: this.renderer?.fps ?? 0,
        simTimeS: this.solver!.time,
        maxSpeed,
        avgTempC: sumT / Math.max(1, nT),
        hotCount: hot.length,
        hottest,
        coldest
      };
      this.lastStats = stats;
      this.onStats({ ...stats });
    }
  }

  stop(): void {
    this.running = false;
    cancelAnimationFrame(this.raf);
    this.renderer?.destroy();
    this.solver?.destroy();
    this.renderer = null;
    this.solver = null;
  }
}
