// LBM 求解器编排：缓冲、物理单位换算、步进、GPU→CPU 回读
import type { Geometry } from '../core/geometry.ts';
import type { Storehouse } from '../types.ts';
import { LBM_WGSL } from './lbm.wgsl.ts';

interface Params {
  nx: number; ny: number; nz: number;
  tau: number; kappa: number;
  fanCount: number; doorActive: number; doorCount: number;
  ambientT: number; doorSpeed: number; cargoHeat: number; pad1: number;
}

const PARAMS_SIZE = 48; // 12 个 u32/f32
const FAN_SIZE = 32;

export interface LbmStats {
  avgSpeed: number;
  maxSpeed: number;
  avgTemp: number;
  step: number;
}

export class LbmSolver {
  readonly geo: Geometry;
  private device: GPUDevice;
  private pipeline: GPUComputePipeline;
  private bindGroup: GPUBindGroup;
  private fA: GPUBuffer;
  private fB: GPUBuffer;
  private macroBuf: GPUBuffer;
  private tA: GPUBuffer;
  private tB: GPUBuffer;
  private solidBuf: GPUBuffer;
  private rackBuf: GPUBuffer;
  private fanBuf: GPUBuffer;
  private outletBuf: GPUBuffer;
  private doorBuf: GPUBuffer;
  private paramBuf: GPUBuffer;
  private n: number;
  private stepCount = 0;
  readonly latticeSpeed: number; // m/s per lattice unit
  readonly latticeTime: number;  // s per lattice step
  private baseFanSpeeds: number[] = [];
  private outletStart: number[] = [];
  private fanBoundaries: Geometry['fanBoundaries'];

  constructor(device: GPUDevice, geo: Geometry, scheme: Storehouse) {
    this.device = device;
    this.geo = geo;
    this.n = geo.nx * geo.ny * geo.nz;
    this.fanBoundaries = geo.fanBoundaries;

    // ---- 单位换算（粗网格 LBM 的 LES 等效标定）----
    // 固有矛盾：保持真实空气粘度(1.5e-5)会让格子速度远超 CFL 上限 0.2。
    // 冷库尺度粗网格 LBM 的标准做法是固定格子速度基准 ul=0.15（稳定），
    // 接受随之放大的有效粘度——它物理上对应未解析湍流的亚格子耗散。
    // 关键是把 tau 控制在 0.52~0.55：既稳定，又让射流贯穿库房而非瞬间耗散。
    const maxPhysical = Math.max(
      1,
      ...scheme.fans.map((f) => (f.airflow / 3600) / Math.max(f.outletArea, 0.05)),
    );
    const ul = 0.15;
    this.latticeSpeed = maxPhysical / ul;
    this.latticeTime = geo.dx / this.latticeSpeed;
    // tau=0.53 → 弱有效粘度，射流可贯穿数十格；nu_phys 由相似律自洽导出
    const targetTau = 0.53;
    const nuL = (targetTau - 0.5) / 3;
    const nuPhys = nuL * this.latticeSpeed * geo.dx;
    const tau = 3 * nuL + 0.5;
    // 热扩散（空气 Pr≈0.71）
    const alphaPhys = nuPhys / 0.71;
    const kappa = Math.min(0.1, alphaPhys / (this.latticeSpeed * geo.dx));

    // ---- 缓冲 ----
    const fInit = new Float32Array(this.n * 19);
    for (let c = 0; c < this.n; c++) {
      const solid = geo.solid[c];
      for (let q = 0; q < 19; q++) {
        const w = q === 0 ? 1 / 3 : q <= 6 ? 1 / 18 : 1 / 36;
        fInit[c * 19 + q] = solid ? 0 : w; // 固体零密度，反弹逻辑兜底
      }
    }
    this.fA = device.createBuffer({
      label: 'fA', size: fInit.byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
    });
    this.fB = device.createBuffer({
      label: 'fB', size: fInit.byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
    });
    device.queue.writeBuffer(this.fA, 0, fInit);
    device.queue.writeBuffer(this.fB, 0, fInit);

    const solidU32 = new Uint32Array(geo.solid);
    this.solidBuf = device.createBuffer({
      label: 'solid', size: solidU32.byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(this.solidBuf, 0, solidU32);

    const rackU32 = new Uint32Array(geo.rackSolid);
    this.rackBuf = device.createBuffer({
      label: 'rackSolid', size: rackU32.byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(this.rackBuf, 0, rackU32);

    const macro = new Float32Array(this.n * 4);
    for (let c = 0; c < this.n; c++) macro[c * 4 + 3] = 1;
    this.macroBuf = device.createBuffer({
      label: 'macro', size: macro.byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(this.macroBuf, 0, macro);

    const temp = new Float32Array(this.n).fill(scheme.setTemp);
    this.tA = device.createBuffer({
      label: 'tA', size: temp.byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
    });
    this.tB = device.createBuffer({
      label: 'tB', size: temp.byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
    });
    device.queue.writeBuffer(this.tA, 0, temp);

    // 风机元数据 + 出风面格簇
    this.baseFanSpeeds = geo.fanBoundaries.map((f) => f.speed);
    const fanData = new Float32Array(Math.max(1, geo.fanBoundaries.length) * 8);
    const outletFlat: number[] = [];
    this.outletStart = [];
    geo.fanBoundaries.forEach((f, m) => {
      const start = outletFlat.length;
      this.outletStart.push(start);
      outletFlat.push(...f.outletCells);
      const o = m * 8;
      fanData[o] = f.index;
      fanData[o + 1] = f.ux; fanData[o + 2] = f.uy; fanData[o + 3] = f.uz;
      fanData[o + 4] = f.supplyTemp;
      fanData[o + 5] = f.returnIndex;
      fanData[o + 6] = start;
      fanData[o + 7] = f.outletCells.length;
    });
    this.fanBuf = device.createBuffer({
      label: 'fans', size: Math.max(1, geo.fanBoundaries.length) * FAN_SIZE,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
    });
    device.queue.writeBuffer(this.fanBuf, 0, fanData);

    const outletU32 = Uint32Array.from(outletFlat);
    this.outletBuf = device.createBuffer({
      label: 'outletCells', size: Math.max(4, outletU32.byteLength),
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(this.outletBuf, 0, outletU32);

    const doorU32 = Uint32Array.from(geo.doorBoundary.indices);
    this.doorBuf = device.createBuffer({
      label: 'door', size: Math.max(4, doorU32.byteLength),
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(this.doorBuf, 0, doorU32);

    this.paramBuf = device.createBuffer({
      label: 'params', size: PARAMS_SIZE,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.writeParamsTracked({
      nx: geo.nx, ny: geo.ny, nz: geo.nz,
      tau: Math.min(Math.max(tau, 0.53), 1.5),
      kappa: Math.min(kappa, 0.2),
      fanCount: geo.fanBoundaries.length,
      doorActive: 0, doorCount: geo.doorBoundary.indices.length,
      ambientT: scheme.ambientTemp,
      doorSpeed: 0.06, cargoHeat: 0.012, pad1: 0,
    });

    const module = device.createShaderModule({ code: LBM_WGSL });
    const entriesLayout: GPUBindGroupLayoutEntry[] = [
      { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
      ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((binding) => ({
        binding, visibility: GPUShaderStage.COMPUTE,
        buffer: { type: 'read-only-storage' as GPUBufferBindingType },
      })),
    ];
    // fB/fA/macro/tA/tB 需要读写
    [1, 2, 4, 5, 6].forEach((b) => {
      entriesLayout[b] = {
        binding: b, visibility: GPUShaderStage.COMPUTE,
        buffer: { type: 'storage' },
      };
    });
    const layout = device.createBindGroupLayout({ entries: entriesLayout });
    this.pipeline = device.createComputePipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
      compute: { module, entryPoint: 'collide' },
    });
    const streamPipe = device.createComputePipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
      compute: { module, entryPoint: 'stream' },
    });
    const fanPipe = device.createComputePipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
      compute: { module, entryPoint: 'applyFans' },
    });
    const returnPipe = device.createComputePipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
      compute: { module, entryPoint: 'applyReturns' },
    });
    const doorPipe = device.createComputePipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
      compute: { module, entryPoint: 'applyDoor' },
    });
    const tempPipe = device.createComputePipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
      compute: { module, entryPoint: 'temperature' },
    });
    const tempCopyPipe = device.createComputePipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
      compute: { module, entryPoint: 'tempCopy' },
    });
    this.pipelines = { streamPipe, fanPipe, returnPipe, doorPipe, tempPipe, tempCopyPipe };

    this.bindGroup = device.createBindGroup({
      layout,
      entries: [
        { binding: 0, resource: { buffer: this.paramBuf } },
        { binding: 1, resource: { buffer: this.fA } },
        { binding: 2, resource: { buffer: this.fB } },
        { binding: 3, resource: { buffer: this.solidBuf } },
        { binding: 4, resource: { buffer: this.macroBuf } },
        { binding: 5, resource: { buffer: this.tA } },
        { binding: 6, resource: { buffer: this.tB } },
        { binding: 7, resource: { buffer: this.fanBuf } },
        { binding: 8, resource: { buffer: this.doorBuf } },
        { binding: 9, resource: { buffer: this.outletBuf } },
        { binding: 10, resource: { buffer: this.rackBuf } },
      ],
    });
  }

  private pipelines: {
    streamPipe: GPUComputePipeline;
    fanPipe: GPUComputePipeline;
    returnPipe: GPUComputePipeline;
    doorPipe: GPUComputePipeline;
    tempPipe: GPUComputePipeline;
    tempCopyPipe: GPUComputePipeline;
  };

  private writeParams(p: Params) {
    const buf = new ArrayBuffer(PARAMS_SIZE);
    const f32 = new Float32Array(buf);
    // WGSL 端 Params 全部声明为 f32，这里必须统一用 f32 写入，
    // 否则整数位模式会被解释成极小数，u32() 截断后归零导致边界 dispatch 被跳过
    f32[0] = p.nx; f32[1] = p.ny; f32[2] = p.nz;
    f32[3] = p.tau; f32[4] = p.kappa;
    f32[5] = p.fanCount; f32[6] = p.doorActive; f32[7] = p.doorCount;
    f32[8] = p.ambientT; f32[9] = p.doorSpeed; f32[10] = p.cargoHeat; f32[11] = p.pad1;
    this.device.queue.writeBuffer(this.paramBuf, 0, buf);
  }

  /** 按霜层堵塞率折减风机格子速度（0..1 风量比数组，按风机顺序） */
  setAirflowRatios(ratios: number[]) {
    const fanData = new Float32Array(Math.max(1, this.fanBoundaries.length) * 8);
    this.fanBoundaries.forEach((f, m) => {
      const ratio = ratios[m] ?? 1;
      const speedL = Math.min(
        0.18,
        (this.baseFanSpeeds[m] * ratio) / this.latticeSpeed,
      );
      const o = m * 8;
      fanData[o] = f.index;
      fanData[o + 1] = f.ux * speedL;
      fanData[o + 2] = f.uy * speedL;
      fanData[o + 3] = f.uz * speedL;
      fanData[o + 4] = f.supplyTemp;
      fanData[o + 5] = f.returnIndex;
      fanData[o + 6] = this.outletStart[m];
      fanData[o + 7] = f.outletCells.length;
    });
    this.device.queue.writeBuffer(this.fanBuf, 0, fanData);
  }

  setDoor(active: boolean) {
    this.lastParams.doorActive = active ? 1 : 0;
    this.writeParams(this.lastParams);
  }

  private writeParamsTracked(p: Params) { this.lastParams = p; this.writeParams(p); }
  private lastParams!: Params;

  /** 推进 steps 个格子步。双缓冲在 GPU 内 ping-pong，无 CPU 拷贝 */
  step(steps: number, doorActive = false) {
    this.lastParams.doorActive = doorActive ? 1 : 0;
    this.writeParams(this.lastParams);
    const groups128 = Math.ceil(this.n / 128);
    const groups256 = Math.ceil(this.n / 256);
    const groups64 = Math.ceil(Math.max(1, this.fanBoundaries.length) / 64);
    const doorGroups = Math.ceil(Math.max(1, this.geo.doorBoundary.indices.length) / 64);

    for (let s = 0; s < steps; s++) {
      const enc = this.device.createCommandEncoder();
      const pass = enc.beginComputePass();
      pass.setBindGroup(0, this.bindGroup);
      // LBM: collide(fPing→fPong) → stream(fPong→fPing)，
      // 边界条件放在 stream 之后作为最终覆盖，否则会被 stream 重写掉
      pass.setPipeline(this.pipeline);
      pass.dispatchWorkgroups(groups128);
      pass.setPipeline(this.pipelines.streamPipe);
      pass.dispatchWorkgroups(groups128);
      pass.setPipeline(this.pipelines.fanPipe);
      pass.dispatchWorkgroups(groups64);
      pass.setPipeline(this.pipelines.returnPipe);
      pass.dispatchWorkgroups(groups64);
      if (doorActive) {
        pass.setPipeline(this.pipelines.doorPipe);
        pass.dispatchWorkgroups(doorGroups);
      }
      // 温度: temperature(tA→tB) → tempCopy(tB→tA)
      pass.setPipeline(this.pipelines.tempPipe);
      pass.dispatchWorkgroups(groups128);
      pass.setPipeline(this.pipelines.tempCopyPipe);
      pass.dispatchWorkgroups(groups256);
      pass.end();
      this.device.queue.submit([enc.finish()]);
      this.stepCount++;
    }
  }

  /** 回读宏观速度场（vec4: ux,uy,uz,rho，物理单位 m/s）与温度场 ℃ */
  async readback(): Promise<{ velocity: Float32Array; temperature: Float32Array }> {
    const macroOut = new Float32Array(this.n * 4);
    const tempOut = new Float32Array(this.n);
    const macroStaging = this.device.createBuffer({
      size: macroOut.byteLength,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    const tempStaging = this.device.createBuffer({
      size: tempOut.byteLength,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    const enc = this.device.createCommandEncoder();
    enc.copyBufferToBuffer(this.macroBuf, 0, macroStaging, 0, macroOut.byteLength);
    enc.copyBufferToBuffer(this.tA, 0, tempStaging, 0, tempOut.byteLength);
    this.device.queue.submit([enc.finish()]);
    await macroStaging.mapAsync(GPUMapMode.READ);
    await tempStaging.mapAsync(GPUMapMode.READ);
    macroOut.set(new Float32Array(macroStaging.getMappedRange()));
    tempOut.set(new Float32Array(tempStaging.getMappedRange()));
    macroStaging.unmap();
    tempStaging.unmap();
    macroStaging.destroy();
    tempStaging.destroy();
    // 格子速度 → 物理速度
    for (let c = 0; c < this.n; c++) {
      macroOut[c * 4] *= this.latticeSpeed;
      macroOut[c * 4 + 1] *= this.latticeSpeed;
      macroOut[c * 4 + 2] *= this.latticeSpeed;
    }
    return { velocity: macroOut, temperature: tempOut };
  }

  /** 轻量统计（采样回读，每 60 步左右调用一次即可） */
  async stats(): Promise<LbmStats> {
    const { velocity, temperature } = await this.readback();
    let sumV = 0; let maxV = 0; let sumT = 0; let fluid = 0;
    for (let c = 0; c < this.n; c++) {
      if (this.geo.solid[c]) continue;
      const v = Math.hypot(
        velocity[c * 4], velocity[c * 4 + 1], velocity[c * 4 + 2],
      );
      sumV += v; maxV = Math.max(maxV, v);
      sumT += temperature[c]; fluid++;
    }
    return {
      avgSpeed: sumV / Math.max(1, fluid),
      maxSpeed: maxV,
      avgTemp: sumT / Math.max(1, fluid),
      step: this.stepCount,
    };
  }

  get simulatedSeconds(): number {
    return this.stepCount * this.latticeTime;
  }

  destroy() {
    [this.fA, this.fB, this.macroBuf, this.tA, this.tB, this.solidBuf,
      this.fanBuf, this.outletBuf, this.doorBuf, this.rackBuf, this.paramBuf].forEach((b) => b.destroy());
  }
}
