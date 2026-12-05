import type { Warehouse } from '../types';
import { buildScene, type BuiltScene, type GpuFan } from '../sim/sceneBuilder';
import shaderCode from './flow.wgsl?raw';

const STACK_DRAG: Record<string, number> = {
  bulk: 6.0,    // 散堆孔隙率低，阻力大
  pallet: 3.5,
  carton: 2.0   // 纸箱码放孔隙多，阻力小
};

export class FlowSolver {
  device!: GPUDevice;
  scene!: BuiltScene;
  private buffers!: Record<string, GPUBuffer>;
  private pipelines!: Record<string, GPUComputePipeline>;
  private bindGroups!: GPUBindGroup[];
  private paramBuffer!: GPUBuffer;
  private fanBuffer!: GPUBuffer;
  private baseLayout!: GPUBindGroupLayout;
  private jacobiLayout!: GPUBindGroupLayout;
  private jacobiGroups: GPUBindGroup[] = [];
  private n = 0;
  private simTime = 0;
  doorOpen = false;
  /** 每帧压力迭代次数 */
  pressureIters = 12;
  /** 仿真子步长 s */
  dt = 0.08;

  static async create(canvas: HTMLCanvasElement, wh: Warehouse): Promise<FlowSolver> {
    if (!navigator.gpu) throw new Error('当前浏览器不支持 WebGPU，请使用 Chrome/Edge 113+');
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) throw new Error('未找到可用 GPU 适配器');
    // 求解器单阶段 13 个存储缓冲，超过默认上限 8，显式申请
    const requiredLimits: Record<string, number> = {};
    const need = 16;
    if (adapter.limits.maxStorageBuffersPerShaderStage >= need) {
      requiredLimits.maxStorageBuffersPerShaderStage = need;
    }
    const device = await adapter.requestDevice({ requiredLimits });
    // 页面切换时主动 destroy 属于正常生命周期，不打错误日志
    device.lost.then((info) => {
      if (info.reason !== 'destroyed') console.error('GPU device lost:', info.message);
    });
    const solver = new FlowSolver();
    solver.device = device;
    solver.init(canvas, wh);
    return solver;
  }

  private init(_canvas: HTMLCanvasElement, wh: Warehouse): void {
    this.scene = buildScene(wh);
    const { grid, flags, initialTemp, initialHum, fans } = this.scene;
    this.n = grid.nx * grid.ny * grid.nz;

    const make = (size: number, usage: number, data?: BufferSource): GPUBuffer => {
      const buf = this.device.createBuffer({ size, usage });
      if (data) this.device.queue.writeBuffer(buf, 0, data);
      return buf;
    };
    const vec4 = this.n * 16;
    const scalar = this.n * 4;

    this.buffers = {
      uA: make(vec4, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC),
      uB: make(vec4, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC),
      tA: make(vec4, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC),
      tB: make(vec4, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST),
      hA: make(vec4, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST),
      hB: make(vec4, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST),
      sA: make(vec4, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST),
      sB: make(vec4, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST),
      p0: make(scalar, GPUBufferUsage.STORAGE),
      p1: make(scalar, GPUBufferUsage.STORAGE),
      div: make(scalar, GPUBufferUsage.STORAGE),
      flags: make(scalar, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST, flags)
    };

    // 初始速度 0；温/湿/烟场写初值
    const zero = new Float32Array(this.n * 4);
    this.device.queue.writeBuffer(this.buffers.uA, 0, zero);
    this.device.queue.writeBuffer(this.buffers.uB, 0, zero);
    const t0 = new Float32Array(this.n * 4);
    const h0 = new Float32Array(this.n * 4);
    for (let i = 0; i < this.n; i++) {
      t0[i * 4] = initialTemp[i];
      h0[i * 4] = initialHum[i];
    }
    this.device.queue.writeBuffer(this.buffers.tA, 0, t0);
    this.device.queue.writeBuffer(this.buffers.tB, 0, t0);
    this.device.queue.writeBuffer(this.buffers.hA, 0, h0);
    this.device.queue.writeBuffer(this.buffers.hB, 0, h0);

    this.paramBuffer = make(64, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
    this.fanBuffer = make(Math.max(16, fans.length) * 48, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
    this.writeFans(fans);

    const module = this.device.createShaderModule({ code: shaderCode });
    module.getCompilationInfo().then((info) => {
      for (const m of info.messages) {
        if (m.type === 'error') console.error('WGSL 编译错误:', m.message);
      }
    });
    const readonlyBindings = [2, 4, 6, 8, 10]; // uIn/tIn/hIn/sIn/flags 在 WGSL 中为 read
    const entries: GPUBindGroupLayoutEntry[] = [
      { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
      { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } }
    ];
    for (let b = 2; b <= 13; b++) {
      entries.push({
        binding: b,
        visibility: GPUShaderStage.COMPUTE,
        buffer: { type: readonlyBindings.includes(b) ? 'read-only-storage' : 'storage' }
      });
    }
    this.baseLayout = this.device.createBindGroupLayout({ entries });
    const layout = this.device.createPipelineLayout({ bindGroupLayouts: [this.baseLayout] });

    // 雅可比通道独立精简布局。WebGPU 布局须与 WGSL 模块级 var 声明一致：
    // flags(10) 模块级为 read；p0(11)/p1(12)/div(13) 模块级均为 read_write
    this.jacobiLayout = this.device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 10, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 11, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 12, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 13, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } }
      ]
    });
    const jacobiPipelineLayout = this.device.createPipelineLayout({ bindGroupLayouts: [this.jacobiLayout] });

    const mkPipe = (entry: string) =>
      this.device.createComputePipeline({
        layout,
        compute: { module, entryPoint: entry }
      });
    this.pipelines = {
      advect: mkPipe('advect'),
      forces: mkPipe('forces'),
      divergence: mkPipe('divergence'),
      jacobi: this.device.createComputePipeline({
        layout: jacobiPipelineLayout,
        compute: { module, entryPoint: 'jacobi' }
      }),
      project: mkPipe('project')
    };
    this.buildBindGroups();
    this.writeParams(wh);
  }

  private fanView(fans: GpuFan[]): Float32Array<ArrayBuffer> {
    const view = new Float32Array(Math.max(16, fans.length) * 12);
    fans.forEach((f, i) => {
      const o = i * 12;
      view[o] = f.pos.x; view[o + 1] = f.pos.y; view[o + 2] = f.pos.z; view[o + 3] = f.outletHalf;
      view[o + 4] = f.dir.x; view[o + 5] = f.dir.y; view[o + 6] = f.dir.z; view[o + 7] = f.speed;
      view[o + 8] = f.supplyTemp; view[o + 9] = f.pad0; view[o + 10] = f.pad1; view[o + 11] = f.pad2;
    });
    return view;
  }

  writeFans(fans: GpuFan[]): void {
    this.device.queue.writeBuffer(this.fanBuffer, 0, this.fanView(fans));
  }

  private writeParams(wh: Warehouse): void {
    const g = this.scene.grid;
    // 与 WGSL Params 严格对齐：16 个 f32 = 64 字节
    const values = new Float32Array([
      g.nx, g.ny, g.nz, this.dt,                              // 0..3
      this.scene.dx, this.scene.dy, this.scene.dz,            // 4..6
      STACK_DRAG[wh.rack.stackMode] ?? 3.5,                   // 7 rackDrag
      0.02,                                                    // 8 ambientK
      wh.setTempC,                                             // 9
      this.doorOpen ? 1 : 0,                                   // 10
      (wh.door.outsideTempC - wh.setTempC) * 0.08,            // 11 doorHeat
      wh.rack.cargoHeatWPerTon * 0.0008 * wh.rack.fillRate,   // 12 cargoHeat
      wh.fans.length,                                          // 13 fanCount
      0, 0                                                     // 14..15 pad
    ]);
    this.device.queue.writeBuffer(this.paramBuffer, 0, values);
  }

  /** 主绑定组（A/B 配对）+ 雅可比专用绑定组（p0→p1 / p1→p0） */
  private buildBindGroups(): void {
    const B = this.buffers;
    const mkMain = (u: GPUBuffer, v: GPUBuffer, t0: GPUBuffer, t1: GPUBuffer, h0: GPUBuffer, h1: GPUBuffer,
      s0: GPUBuffer, s1: GPUBuffer, pa: GPUBuffer, pb: GPUBuffer): GPUBindGroup =>
      this.device.createBindGroup({
        layout: this.baseLayout,
        entries: [
          { binding: 0, resource: { buffer: this.paramBuffer } },
          { binding: 1, resource: { buffer: this.fanBuffer } },
          { binding: 2, resource: { buffer: u } },
          { binding: 3, resource: { buffer: v } },
          { binding: 4, resource: { buffer: t0 } },
          { binding: 5, resource: { buffer: t1 } },
          { binding: 6, resource: { buffer: h0 } },
          { binding: 7, resource: { buffer: h1 } },
          { binding: 8, resource: { buffer: s0 } },
          { binding: 9, resource: { buffer: s1 } },
          { binding: 10, resource: { buffer: B.flags } },
          { binding: 11, resource: { buffer: pa } },
          { binding: 12, resource: { buffer: pb } },
          { binding: 13, resource: { buffer: B.div } }
        ]
      });
    this.bindGroups = [
      mkMain(B.uA, B.uB, B.tA, B.tB, B.hA, B.hB, B.sA, B.sB, B.p0, B.p1), // 0: A→B
      mkMain(B.uB, B.uA, B.tB, B.tA, B.hB, B.hA, B.sB, B.sA, B.p0, B.p1)  // 1: B→A
    ];

    const mkJacobi = (pIn: GPUBuffer, pOut: GPUBuffer): GPUBindGroup =>
      this.device.createBindGroup({
        layout: this.jacobiLayout,
        entries: [
          { binding: 0, resource: { buffer: this.paramBuffer } },
          { binding: 10, resource: { buffer: B.flags } },
          { binding: 11, resource: { buffer: pIn } },
          { binding: 12, resource: { buffer: pOut } },
          { binding: 13, resource: { buffer: B.div } }
        ]
      });
    this.jacobiGroups = [mkJacobi(B.p0, B.p1), mkJacobi(B.p1, B.p0)];
  }

  /** 推进一个仿真子步 */
  step(wh: Warehouse): void {
    this.writeParams(wh);
    const g = this.scene.grid;
    const nx = Math.ceil(g.nx / 4);
    const ny = Math.ceil(g.ny / 4);
    const nz = Math.ceil(g.nz / 4);
    const encoder = this.device.createCommandEncoder();

    const pass = encoder.beginComputePass();
    // 平流：A→B（group 0），后续全部在 B 上
    pass.setPipeline(this.pipelines.advect);
    pass.setBindGroup(0, this.bindGroups[0]);
    pass.dispatchWorkgroups(nx, ny, nz);

    pass.setPipeline(this.pipelines.forces);
    pass.setBindGroup(0, this.bindGroups[0]);
    pass.dispatchWorkgroups(nx, ny, nz);

    pass.setPipeline(this.pipelines.divergence);
    pass.setBindGroup(0, this.bindGroups[0]);
    pass.dispatchWorkgroups(nx, ny, nz);

    pass.setPipeline(this.pipelines.jacobi);
    for (let it = 0; it < this.pressureIters; it++) {
      pass.setBindGroup(0, this.jacobiGroups[it % 2]);
      pass.dispatchWorkgroups(nx, ny, nz);
    }

    pass.setPipeline(this.pipelines.project);
    // project 读 p1：偶数次迭代后结果在 p1
    pass.setBindGroup(0, this.bindGroups[0]);
    pass.dispatchWorkgroups(nx, ny, nz);
    pass.end();

    this.device.queue.submit([encoder.finish()]);

    // 交换 A/B：本帧结果 B 成为下帧输入
    const B = this.buffers;
    [B.uA, B.uB] = [B.uB, B.uA];
    [B.tA, B.tB] = [B.tB, B.tA];
    [B.hA, B.hB] = [B.hB, B.hA];
    [B.sA, B.sB] = [B.sB, B.sA];
    this.buildBindGroups();
    this.simTime += this.dt;
  }

  /** 在门洞附近注入示踪烟雾（可视化开门侵入用） */
  injectSmoke(): void {
    const g = this.scene.grid;
    const tmp = new Float32Array(this.n * 4);
    const wh = this.lastWarehouse;
    if (!wh) return;
    const d = wh.door;
    const { dx, dy, dz } = this.scene;
    const lo = d.center - d.width / 2;
    const hi = d.center + d.width / 2;
    for (let j = Math.max(1, Math.floor(g.ny * 0.45)); j < g.ny - 1; j++) {
      if ((j + 0.5) * dy > d.height) continue;
      if (d.wall === 'z-' || d.wall === 'z+') {
        const k = d.wall === 'z-' ? 1 : g.nz - 2;
        for (let i = 1; i < g.nx - 1; i++) {
          const xc = (i + 0.5) * dx;
          if (xc >= lo && xc <= hi) tmp[(i + g.nx * (j + g.ny * k)) * 4] = 1;
        }
      } else {
        const i = d.wall === 'x-' ? 1 : g.nx - 2;
        for (let k = 1; k < g.nz - 1; k++) {
          const zc = (k + 0.5) * dz;
          if (zc >= lo && zc <= hi) tmp[(i + g.nx * (j + g.ny * k)) * 4] = 1;
        }
      }
    }
    this.device.queue.writeBuffer(this.buffers.sB, 0, tmp);
  }

  private lastWarehouse: Warehouse | null = null;
  bindWarehouse(wh: Warehouse): void {
    this.lastWarehouse = wh;
  }

  /** 调试：只跑一次 forces 通道并读回 uB（定位风机边界） */
  async debugForcesOnce(): Promise<Float32Array> {
    this.writeParams(this.lastWarehouse!);
    const g = this.scene.grid;
    const encoder = this.device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(this.pipelines.forces);
    pass.setBindGroup(0, this.bindGroups[0]);
    pass.dispatchWorkgroups(Math.ceil(g.nx / 4), Math.ceil(g.ny / 4), Math.ceil(g.nz / 4));
    pass.end();
    this.device.queue.submit([encoder.finish()]);
    const buf = await this.readBuffer(this.buffers.uB, this.n * 16);
    return new Float32Array(buf);
  }

  /** 异步读回当前速度/温度场（低频调用，用于统计与货位报警） */
  async readbackFields(): Promise<{ vel: Float32Array<ArrayBuffer>; temp: Float32Array<ArrayBuffer> }> {
    const B = this.buffers;
    const vel = await this.readBuffer(B.uA, this.n * 16);
    const temp = await this.readBuffer(B.tA, this.n * 16);
    return { vel: new Float32Array(vel), temp: new Float32Array(temp) };
  }

  private readBuffer(src: GPUBuffer, size: number): Promise<ArrayBuffer> {
    const dst = this.device.createBuffer({
      size,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ
    });
    const encoder = this.device.createCommandEncoder();
    encoder.copyBufferToBuffer(src, 0, dst, 0, size);
    this.device.queue.submit([encoder.finish()]);
    return dst.mapAsync(GPUMapMode.READ).then(() => {
      const copy = dst.getMappedRange().slice(0);
      dst.unmap();
      dst.destroy();
      return copy;
    });
  }

  get time(): number {
    return this.simTime;
  }

  /** 渲染器直接访问存储缓冲（零拷贝绘制矢量场/切片） */
  get velocityBuffer(): GPUBuffer { return this.buffers.uA; }
  get tempBuffer(): GPUBuffer { return this.buffers.tA; }
  get smokeBuffer(): GPUBuffer { return this.buffers.sA; }
  get flagsBuffer(): GPUBuffer { return this.buffers.flags; }

  destroy(): void {
    Object.values(this.buffers).forEach((b) => b.destroy());
    this.paramBuffer.destroy();
    this.fanBuffer.destroy();
    this.device.destroy();
  }
}
