import type { Warehouse } from '../types';
import type { BuiltScene, CargoCell } from '../sim/sceneBuilder';
import type { FlowSolver } from './flowSolver';
import renderCode from './render.wgsl?raw';

export interface CubeInst {
  min: [number, number, number];
  max: [number, number, number];
  color: [number, number, number, number];
}

const CUBE_STRIDE = 48; // 3pads + 3pads + color = 12 floats
const ARROW_STRIDE = 32;

function perspective(fovy: number, aspect: number, near: number, far: number): Float32Array<ArrayBuffer> {
  const f = 1 / Math.tan(fovy / 2);
  const nf = 1 / (near - far);
  // 列主序
  return new Float32Array([
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, far * nf, -1,
    0, 0, near * far * nf, 0
  ]);
}

function lookAt(eye: number[], target: number[], up: number[]): Float32Array<ArrayBuffer> {
  const sub = (a: number[], b: number[]) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const cross = (a: number[], b: number[]) => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0]
  ];
  const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const norm = (a: number[]) => {
    const l = Math.hypot(a[0], a[1], a[2]) || 1;
    return [a[0] / l, a[1] / l, a[2] / l];
  };
  const z = norm(sub(eye, target));
  const x = norm(cross(up, z));
  const y = cross(z, x);
  return new Float32Array([
    x[0], y[0], z[0], 0,
    x[1], y[1], z[1], 0,
    x[2], y[2], z[2], 0,
    -dot(x, eye), -dot(y, eye), -dot(z, eye), 1
  ]);
}

function mat4Mul(a: Float32Array, b: Float32Array): Float32Array<ArrayBuffer> {
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
      out[c * 4 + r] = s;
    }
  }
  return out;
}

/** 蓝→青→绿→黄→红 256 项温度色带 */
function buildLUT(): Float32Array<ArrayBuffer> {
  const stops: [number, [number, number, number]][] = [
    [0.0, [0.1, 0.25, 0.9]],
    [0.3, [0.1, 0.75, 0.95]],
    [0.55, [0.25, 0.85, 0.4]],
    [0.78, [1.0, 0.85, 0.2]],
    [1.0, [0.95, 0.15, 0.1]]
  ];
  const lut = new Float32Array(256 * 4);
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    let a = stops[0];
    let b = stops[stops.length - 1];
    for (let s = 0; s < stops.length - 1; s++) {
      if (t >= stops[s][0] && t <= stops[s + 1][0]) {
        a = stops[s]; b = stops[s + 1]; break;
      }
    }
    const f = (t - a[0]) / Math.max(1e-6, b[0] - a[0]);
    lut[i * 4] = a[1][0] + (b[1][0] - a[1][0]) * f;
    lut[i * 4 + 1] = a[1][1] + (b[1][1] - a[1][1]) * f;
    lut[i * 4 + 2] = a[1][2] + (b[1][2] - a[1][2]) * f;
    lut[i * 4 + 3] = 1;
  }
  return lut;
}

export class Renderer {
  private device: GPUDevice;
  private context: GPUCanvasContext;
  private format: GPUTextureFormat;
  private scene: BuiltScene;
  private wh: Warehouse;
  private cameraBuf: GPUBuffer;
  private sliceBuf: GPUBuffer;
  private lutBuf: GPUBuffer;
  private cubeBuf: GPUBuffer;
  private arrowBuf: GPUBuffer;
  private cubeLayout: GPUBindGroupLayout;
  private cubeBG: GPUBindGroup;
  private sliceBG: GPUBindGroup;
  private cubePipe: GPUComputePipeline | GPURenderPipeline;
  private arrowPipe: GPURenderPipeline;
  private slicePipe: GPURenderPipeline;
  private cubeData: CubeInst[] = [];
  private arrowCount = 0;
  private cubeCapacity = 4096;
  private arrowCapacity = 4096;

  // 轨道相机
  private yaw = 0.7;
  private pitch = 0.45;
  private dist: number;
  private target: number[];
  private dragging = false;
  private lastPX = 0;
  private lastPY = 0;

  // 切片状态
  sliceAxis: 0 | 1 | 2 = 1;
  sliceIndex = 0;
  showSlice = true;
  showVectors = true;
  showRacks = true;
  private frameIntervals: number[] = [];
  private lastFrameTime = 0;
  fps = 0;

  constructor(device: GPUDevice, canvas: HTMLCanvasElement, solver: FlowSolver, wh: Warehouse) {
    this.device = device;
    this.wh = wh;
    this.scene = solver.scene;
    this.format = navigator.gpu.getPreferredCanvasFormat();
    this.context = canvas.getContext('webgpu')!;
    this.context.configure({ device, format: this.format, alphaMode: 'opaque' });

    this.target = [wh.length / 2, wh.height * 0.45, wh.width / 2];
    this.dist = Math.max(wh.length, wh.width, wh.height) * 1.15;
    this.sliceIndex = Math.floor(this.scene.grid.ny / 2);

    this.cameraBuf = device.createBuffer({ size: 80, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.sliceBuf = device.createBuffer({ size: 48, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.lutBuf = device.createBuffer({ size: 256 * 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(this.lutBuf, 0, buildLUT());

    this.cubeBuf = device.createBuffer({
      size: this.cubeCapacity * CUBE_STRIDE,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
    });
    this.arrowBuf = device.createBuffer({
      size: this.arrowCapacity * ARROW_STRIDE,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
    });

    const module = device.createShaderModule({ code: renderCode });
    this.cubeLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 2, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 3, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 4, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'read-only-storage' } },
        { binding: 5, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'read-only-storage' } }
      ]
    });
    const layout = device.createPipelineLayout({ bindGroupLayouts: [this.cubeLayout] });
    const target: GPUColorTargetState = { format: this.format };
    this.cubePipe = device.createRenderPipeline({
      layout,
      vertex: { module, entryPoint: 'vsCube' },
      fragment: { module, entryPoint: 'fsShaded', targets: [target] },
      primitive: { topology: 'triangle-list' }
    });
    this.arrowPipe = device.createRenderPipeline({
      layout,
      vertex: { module, entryPoint: 'vsArrow' },
      fragment: { module, entryPoint: 'fsShaded', targets: [target] },
      primitive: { topology: 'triangle-list' }
    });
    this.slicePipe = device.createRenderPipeline({
      layout,
      vertex: { module, entryPoint: 'vsSlice' },
      fragment: { module, entryPoint: 'fsSlice', targets: [{ ...target, blend: {
        color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
        alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' }
      } }] },
      primitive: { topology: 'triangle-list' }
    });

    const dummyArrows = device.createBuffer({ size: 16, usage: GPUBufferUsage.STORAGE });
    this.cubeBG = device.createBindGroup({
      layout: this.cubeLayout,
      entries: [
        { binding: 0, resource: { buffer: this.cameraBuf } },
        { binding: 1, resource: { buffer: this.cubeBuf } },
        { binding: 2, resource: { buffer: dummyArrows } },
        { binding: 3, resource: { buffer: this.sliceBuf } },
        { binding: 4, resource: { buffer: solver.tempBuffer } },
        { binding: 5, resource: { buffer: this.lutBuf } }
      ]
    });
    this.sliceBG = device.createBindGroup({
      layout: this.cubeLayout,
      entries: [
        { binding: 0, resource: { buffer: this.cameraBuf } },
        { binding: 1, resource: { buffer: this.cubeBuf } },
        { binding: 2, resource: { buffer: this.arrowBuf } },
        { binding: 3, resource: { buffer: this.sliceBuf } },
        { binding: 4, resource: { buffer: solver.tempBuffer } },
        { binding: 5, resource: { buffer: this.lutBuf } }
      ]
    });

    this.buildStaticCubes();
    this.attachControls(canvas);
  }

  /** 库房边框 + 风机 + 货架固定几何 */
  private buildStaticCubes(): void {
    const wh = this.wh;
    const edges = (t: number, color: [number, number, number, number]): CubeInst[] => {
      const L = wh.length, W = wh.width, H = wh.height;
      const out: CubeInst[] = [];
      const bar = (min: [number, number, number], max: [number, number, number]) => out.push({ min, max, color });
      // 12 条棱
      for (const y of [0, H]) {
        bar([0, y, 0], [L, y + t, t]); bar([0, y, W - t], [L, y + t, W]);
        bar([0, y, 0], [t, y + t, W]); bar([L - t, y, 0], [L, y + t, W]);
      }
      for (const x of [0, L]) for (const z of [0, W]) bar([x, 0, z], [x + t, H, z + t]);
      return out;
    };
    this.cubeData = edges(0.08, [0.75, 0.85, 0.95, 0.9]);

    // 风机：白色机体 + 出风面色块
    for (const f of wh.fans) {
      const s = f.outletSize * 1.4;
      this.cubeData.push({
        min: [f.position.x - s / 2, f.position.y - s / 2, f.position.z - s / 2],
        max: [f.position.x + s / 2, f.position.y + s / 2, f.position.z + s / 2],
        color: [0.92, 0.95, 1.0, 1]
      });
      const tip: [number, number, number] = [
        f.position.x + f.direction.x * s * 0.55,
        f.position.y + f.direction.y * s * 0.55,
        f.position.z + f.direction.z * s * 0.55
      ];
      this.cubeData.push({
        min: tip.map((c) => c - 0.06) as [number, number, number],
        max: tip.map((c) => c + 0.06) as [number, number, number],
        color: [0.2, 0.6, 1, 1]
      });
    }

    // 货架线框盒
    if (this.showRacks) {
      for (const rb of this.scene.rackBoxes) {
        const c: [number, number, number, number] = [0.95, 0.75, 0.35, 0.28];
        const t = 0.05;
        const { min, max } = rb;
        const bar = (a: [number, number, number], b: [number, number, number]) =>
          this.cubeData.push({
            min: a.map((v, i) => Math.min(v, b[i])) as [number, number, number],
            max: a.map((v, i) => Math.max(v, b[i])) as [number, number, number],
            color: c
          });
        for (const y of [min.y, max.y]) {
          bar([min.x, y, min.z], [max.x, y + t, min.z + t]);
          bar([min.x, y, max.z], [max.x, y + t, max.z + t]);
          bar([min.x, y, min.z], [min.x + t, y + t, max.z]);
          bar([max.x, y, min.z], [max.x + t, y + t, max.z]);
        }
        for (const x of [min.x, max.x]) for (const z of [min.z, max.z]) {
          bar([x, min.y, z], [x + t, max.y, z + t]);
        }
      }
    }
  }

  /** 货位温度报警覆盖：红色不透明立方体 */
  updateCargoAlarms(hot: CargoCell[]): void {
    // 先移除上一帧报警块（约定 color[0]>0.9 且 color[1]<0.2）
    this.cubeData = this.cubeData.filter((c) => !(c.color[0] > 0.9 && c.color[1] < 0.25 && c.color[2] < 0.25));
    const { dx, dy, dz } = this.scene;
    for (const cell of hot) {
      this.cubeData.push({
        min: [cell.i * dx, cell.j * dy, cell.k * dz],
        max: [(cell.i + 1) * dx, (cell.j + 1) * dy, (cell.k + 1) * dz],
        color: [1, 0.12, 0.1, 0.78]
      });
    }
  }

  /** 每帧从速度场生成稀疏箭头（CPU 抽稀，控制实例数保证帧率） */
  updateArrows(vel: Float32Array): void {
    if (!this.showVectors) {
      this.arrowCount = 0;
      return;
    }
    const g = this.scene.grid;
    const stride = Math.max(2, Math.round(Math.cbrt((g.nx * g.ny * g.nz) / 900)));
    const inst: number[] = [];
    const { dx, dy, dz } = this.scene;
    for (let k = 1; k < g.nz - 1; k += stride) {
      for (let j = 1; j < g.ny - 1; j += stride) {
        for (let i = 1; i < g.nx - 1; i += stride) {
          const id = i + g.nx * (j + g.ny * k);
          const u = vel[id * 4], vv = vel[id * 4 + 1], w = vel[id * 4 + 2];
          const sp = Math.hypot(u, vv, w);
          if (sp < 0.15) continue;
          const ox = (i + 0.5) * dx, oy = (j + 0.5) * dy, oz = (k + 0.5) * dz;
          const len = Math.min(0.9, 0.25 + sp * 0.12) * Math.min(dx, dy, dz) * stride * 0.55;
          const inv = 1 / sp;
          const d: [number, number, number] = [u * inv, vv * inv, w * inv];
          // 成对：杆 + 头（着色器按奇偶取实例）
          for (let q = 0; q < 2; q++) {
            inst.push(ox, oy, oz, sp, d[0], d[1], d[2], len);
          }
        }
      }
    }
    this.arrowCount = inst.length / 8;
    if (this.arrowCount > this.arrowCapacity) {
      this.arrowCapacity = Math.pow(2, Math.ceil(Math.log2(this.arrowCount)));
      this.arrowBuf.destroy();
      this.arrowBuf = this.device.createBuffer({
        size: this.arrowCapacity * ARROW_STRIDE,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
      });
    }
    this.device.queue.writeBuffer(this.arrowBuf, 0, new Float32Array(inst));
  }

  private attachControls(canvas: HTMLCanvasElement): void {
    canvas.addEventListener('pointerdown', (e) => {
      this.dragging = true;
      this.lastPX = e.clientX;
      this.lastPY = e.clientY;
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!this.dragging) return;
      this.yaw -= (e.clientX - this.lastPX) * 0.008;
      this.pitch = Math.max(-1.3, Math.min(1.3, this.pitch + (e.clientY - this.lastPY) * 0.008));
      this.lastPX = e.clientX;
      this.lastPY = e.clientY;
    });
    canvas.addEventListener('pointerup', () => { this.dragging = false; });
    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.dist = Math.max(3, this.dist * (1 + Math.sign(e.deltaY) * 0.08));
    }, { passive: false });
  }

  private uploadCubes(): void {
    const count = this.cubeData.length;
    if (count > this.cubeCapacity) {
      this.cubeCapacity = Math.pow(2, Math.ceil(Math.log2(count)));
      this.cubeBuf.destroy();
      this.cubeBuf = this.device.createBuffer({
        size: this.cubeCapacity * CUBE_STRIDE,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
      });
    }
    const view = new Float32Array(count * 12);
    this.cubeData.forEach((c, i) => {
      const o = i * 12;
      view.set(c.min, o); view[o + 3] = 0;
      view.set(c.max, o + 4); view[o + 7] = 0;
      view.set(c.color, o + 8);
    });
    this.device.queue.writeBuffer(this.cubeBuf, 0, view);
  }

  render(): void {
    const now = performance.now();
    if (this.lastFrameTime > 0) {
      this.frameIntervals.push(now - this.lastFrameTime);
      if (this.frameIntervals.length > 30) this.frameIntervals.shift();
      const avgInterval = this.frameIntervals.reduce((a, b) => a + b, 0) / this.frameIntervals.length;
      this.fps = Math.round(1000 / Math.max(1, avgInterval));
    }
    this.lastFrameTime = now;
    const wh = this.wh;
    const eye = [
      this.target[0] + this.dist * Math.cos(this.pitch) * Math.cos(this.yaw),
      this.target[1] + this.dist * Math.sin(this.pitch),
      this.target[2] + this.dist * Math.cos(this.pitch) * Math.sin(this.yaw)
    ];
    const aspect = (this.context.canvas as HTMLCanvasElement).clientWidth /
      Math.max(1, (this.context.canvas as HTMLCanvasElement).clientHeight);
    const vp = mat4Mul(
      perspective(Math.PI / 4, aspect, 0.1, this.dist * 10),
      lookAt(eye, this.target, [0, 1, 0])
    );
    const cam = new Float32Array(20);
    cam.set(vp, 0);
    cam[16] = eye[0]; cam[17] = eye[1]; cam[18] = eye[2]; cam[19] = 0;
    this.device.queue.writeBuffer(this.cameraBuf, 0, cam);

    const g = this.scene.grid;
    const sliceVals = new Float32Array(12);
    sliceVals.set([
      this.sliceAxis,
      this.sliceIndex,
      wh.setTempC - 6,
      wh.setTempC + 8,
      g.nx, g.ny, g.nz,
      this.scene.dx, this.scene.dy, this.scene.dz, 0, 0
    ]);
    this.device.queue.writeBuffer(this.sliceBuf, 0, sliceVals);

    this.uploadCubes();

    const encoder = this.device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [{
        view: this.context.getCurrentTexture().createView(),
        clearValue: { r: 0.05, g: 0.07, b: 0.1, a: 1 },
        loadOp: 'clear',
        storeOp: 'store'
      }]
    });
    pass.setPipeline(this.cubePipe as GPURenderPipeline);
    pass.setBindGroup(0, this.cubeBG);
    pass.draw(36, this.cubeData.length);

    if (this.showVectors && this.arrowCount > 0) {
      pass.setPipeline(this.arrowPipe);
      pass.setBindGroup(0, this.sliceBG);
      pass.draw(36, this.arrowCount);
    }

    if (this.showSlice) {
      pass.setPipeline(this.slicePipe);
      pass.setBindGroup(0, this.sliceBG);
      pass.draw(36, 1);
    }
    pass.end();
    this.device.queue.submit([encoder.finish()]);
  }

  destroy(): void {
    this.cameraBuf.destroy();
    this.sliceBuf.destroy();
    this.lutBuf.destroy();
    this.cubeBuf.destroy();
    this.arrowBuf.destroy();
  }
}
