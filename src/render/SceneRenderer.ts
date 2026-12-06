// WebGPU 场景渲染器：库体线框、货架/货物实例化（超标标红）、风机、风速箭头、温度切片
import type { CargoCellState, Storehouse, Vec3 } from '../types.ts';
import type { Geometry } from '../core/geometry.ts';
import { OrbitCamera } from './camera.ts';
import { cubeGeometry, translationScale } from './geometry.ts';
import { SCENE_WGSL } from './scene.wgsl.ts';

export interface ArrowData {
  origin: Vec3;
  dir: Vec3; // 已乘长度
  color: [number, number, number];
  shaftLen: number;
}

export interface RenderOptions {
  showVectors: boolean;
  showSlice: boolean;
  sliceAxis: 'x' | 'y' | 'z';
  slicePos: number; // 0..1
  showRacks: boolean;
}

const INSTANCE_SIZE = 80; // mat4(64) + vec4(16)
const ARROW_SIZE = 40;    // vec3*3 + f32（对齐到 40）
const MAX_INSTANCES = 4096;
const MAX_ARROWS = 3000;
const MAX_LINES = 6000;
const MAX_SLICE = 40000;

/** 蓝→青→绿→黄→红温度色带 */
export function tempColor(tC: number, tMin: number, tMax: number): [number, number, number] {
  const t = Math.min(1, Math.max(0, (tC - tMin) / (tMax - tMin)));
  const stops: [number, [number, number, number]][] = [
    [0, [0.1, 0.25, 0.95]],
    [0.35, [0.1, 0.75, 0.95]],
    [0.6, [0.25, 0.85, 0.45]],
    [0.8, [0.98, 0.8, 0.2]],
    [1, [0.95, 0.18, 0.15]],
  ];
  for (let i = 1; i < stops.length; i++) {
    if (t <= stops[i][0]) {
      const [t0, c0] = stops[i - 1];
      const [t1, c1] = stops[i];
      const f = (t - t0) / (t1 - t0);
      return [
        c0[0] + (c1[0] - c0[0]) * f,
        c0[1] + (c1[1] - c0[1]) * f,
        c0[2] + (c1[2] - c0[2]) * f,
      ];
    }
  }
  return stops[stops.length - 1][1];
}

export class SceneRenderer {
  private device: GPUDevice;
  private context: GPUCanvasContext;
  private camera: OrbitCamera;
  private module: GPUShaderModule;
  private cubePipe: GPURenderPipeline;
  private linePipe: GPURenderPipeline;
  private arrowPipe: GPURenderPipeline;
  private slicePipe: GPURenderPipeline;
  private depthTex: GPUTexture | null = null;
  private instBuf: GPUBuffer;
  private fanInstBuf: GPUBuffer;
  private fanBindGroup: GPUBindGroup;
  private lineBuf: GPUBuffer;
  private arrowBuf: GPUBuffer;
  private sliceBuf: GPUBuffer;
  private camBuf: GPUBuffer;
  private cubeVB: GPUBuffer;
  private cubeIB: GPUBuffer;
  private bindGroups: GPUBindGroup[] = [];
  private frameTimes: number[] = [];
  lastFps = 0;
  private geo: Geometry;
  private scheme: Storehouse;

  constructor(
    device: GPUDevice,
    context: GPUCanvasContext,
    format: GPUTextureFormat,
    canvas: HTMLCanvasElement,
    geo: Geometry,
    scheme: Storehouse,
  ) {
    this.device = device;
    this.context = context;
    this.geo = geo;
    this.scheme = scheme;
    this.camera = new OrbitCamera(canvas);
    this.camera.target = new Float32Array([scheme.inner.x / 2, scheme.inner.y / 2, scheme.inner.z / 2]);
    this.camera.distance = Math.max(scheme.inner.x, scheme.inner.z) * 1.4;
    this.module = device.createShaderModule({ code: SCENE_WGSL });

    this.camBuf = device.createBuffer({ size: 80, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.instBuf = device.createBuffer({
      size: MAX_INSTANCES * INSTANCE_SIZE,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this.fanInstBuf = device.createBuffer({
      size: 32 * INSTANCE_SIZE,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this.lineBuf = device.createBuffer({
      size: MAX_LINES * 24, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this.arrowBuf = device.createBuffer({
      size: MAX_ARROWS * ARROW_SIZE, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this.sliceBuf = device.createBuffer({
      size: MAX_SLICE * 24, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });

    const cube = cubeGeometry();
    this.cubeVB = device.createBuffer({ size: cube.vertices.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    this.cubeIB = device.createBuffer({ size: cube.indices.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(this.cubeVB, 0, cube.vertices);
    device.queue.writeBuffer(this.cubeIB, 0, cube.indices);

    const depth = this.depthState();
    // 显式布局：shader 模块含 4 个 group，auto 会跨 entryPoint 误推断。
    // 所有渲染管线统一用 group(0): binding0=uniform 相机, binding1=storage 数据。
    const renderLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
      ],
    });
    const pipeLayout = device.createPipelineLayout({ bindGroupLayouts: [renderLayout] });
    this.cubePipe = device.createRenderPipeline({
      layout: pipeLayout,
      vertex: {
        module: this.module, entryPoint: 'vsMain',
        buffers: [{ arrayStride: 24, attributes: [
          { shaderLocation: 0, offset: 0, format: 'float32x3' },
          { shaderLocation: 1, offset: 12, format: 'float32x3' },
        ] }],
      },
      fragment: { module: this.module, entryPoint: 'fsMain', targets: [{ format }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: depth,
    });
    this.linePipe = device.createRenderPipeline({
      layout: pipeLayout,
      vertex: { module: this.module, entryPoint: 'vsLine' },
      fragment: { module: this.module, entryPoint: 'fsLine', targets: [{ format }] },
      primitive: { topology: 'line-list' },
      depthStencil: depth,
    });
    this.arrowPipe = device.createRenderPipeline({
      layout: pipeLayout,
      vertex: { module: this.module, entryPoint: 'vsArrow' },
      fragment: { module: this.module, entryPoint: 'fsArrow', targets: [{
        format, blend: {
          color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
          alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
        },
      }] },
      primitive: { topology: 'triangle-list' },
      depthStencil: depth,
    });
    this.slicePipe = device.createRenderPipeline({
      layout: pipeLayout,
      vertex: { module: this.module, entryPoint: 'vsSlice' },
      fragment: { module: this.module, entryPoint: 'fsSlice', targets: [{
        format, blend: {
          color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
          alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
        },
      }] },
      primitive: { topology: 'triangle-list' },
      depthStencil: depth,
    });

    this.bindGroups = [
      device.createBindGroup({ layout: this.cubePipe.getBindGroupLayout(0), entries: [
        { binding: 0, resource: { buffer: this.camBuf } },
        { binding: 1, resource: { buffer: this.instBuf } },
      ] }),
      device.createBindGroup({ layout: this.linePipe.getBindGroupLayout(0), entries: [
        { binding: 0, resource: { buffer: this.camBuf } },
        { binding: 1, resource: { buffer: this.lineBuf } },
      ] }),
      device.createBindGroup({ layout: this.arrowPipe.getBindGroupLayout(0), entries: [
        { binding: 0, resource: { buffer: this.camBuf } },
        { binding: 1, resource: { buffer: this.arrowBuf } },
      ] }),
      device.createBindGroup({ layout: this.slicePipe.getBindGroupLayout(0), entries: [
        { binding: 0, resource: { buffer: this.camBuf } },
        { binding: 1, resource: { buffer: this.sliceBuf } },
      ] }),
    ];
    this.fanBindGroup = this.device.createBindGroup({
      layout: this.cubePipe.getBindGroupLayout(0), entries: [
        { binding: 0, resource: { buffer: this.camBuf } },
        { binding: 1, resource: { buffer: this.fanInstBuf } },
      ],
    });
  }

  private depthState(): GPUDepthStencilState {
    return {
      format: 'depth24plus',
      depthWriteEnabled: true,
      depthCompare: 'less',
    };
  }

  private ensureDepth(w: number, h: number) {
    if (this.depthTex && this.depthTex.width === w && this.depthTex.height === h) return;
    this.depthTex?.destroy();
    this.depthTex = this.device.createTexture({
      size: [w, h], format: 'depth24plus', usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
  }

  /** 构造库体线框 + 货架静态线（一次性） */
  buildStaticLines(): Float32Array<ArrayBuffer> {
    const { x: L, y: H, z: W } = this.scheme.inner;
    const corners: [number, number, number][] = [
      [0, 0, 0], [L, 0, 0], [L, H, 0], [0, H, 0],
      [0, 0, W], [L, 0, W], [L, H, W], [0, H, W],
    ];
    const edges: [number, number][] = [
      [0, 1], [1, 2], [2, 3], [3, 0],
      [4, 5], [5, 6], [6, 7], [7, 4],
      [0, 4], [1, 5], [2, 6], [3, 7],
    ];
    const frame: number[] = [];
    const col = [0.75, 0.82, 0.9];
    for (const [a, b] of edges) {
      frame.push(...corners[a], ...col, ...corners[b], ...col);
    }
    // 门轮廓
    const d = this.scheme.door;
    const a0 = d.centerAlong - d.width / 2;
    const a1 = d.centerAlong + d.width / 2;
    const doorCol = [1, 0.65, 0.2];
    const wallPoint = (along: number, y: number): [number, number, number] => {
      switch (d.side) {
        case 'south': return [along, y, 0];
        case 'north': return [along, y, W];
        case 'west': return [0, y, along];
        default: return [L, y, along];
      }
    };
    const p1 = wallPoint(a0, 0); const p2 = wallPoint(a1, 0);
    const p3 = wallPoint(a1, d.height); const p4 = wallPoint(a0, d.height);
    for (const [pa, pb] of [[p1, p2], [p2, p3], [p3, p4], [p4, p1]] as const) {
      frame.push(...pa, ...doorCol, ...pb, ...doorCol);
    }
    return Float32Array.from(frame);
  }

  /** 货位实例（颜色由温度决定，超标红色由调用方通过 cargo 状态覆盖） */
  writeCargoInstances(cargo: CargoCellState[], limitC: number) {
    const data = new Float32Array(MAX_INSTANCES * 20);
    const r = this.scheme.racks;
    let n = 0;
    for (const c of cargo) {
      if (n >= MAX_INSTANCES) break;
      const size: [number, number, number] = [
        r.slotWidth * 0.82, r.slotHeight * 0.78, r.slotDepth * 0.82,
      ];
      const model = translationScale([c.center.x, c.center.y, c.center.z], size);
      const o = n * 20;
      data.set(model, o);
      const color = c.overLimit
        ? [0.95, 0.12, 0.08, 1]
        : [...tempColor(c.tempC, this.scheme.setTemp - 6, limitC + 4), 1];
      data.set(color, o + 16);
      n++;
    }
    this.device.queue.writeBuffer(this.instBuf, 0, data.slice(0, n * 20));
    return n;
  }

  /** 风机实例（独立缓冲，避免与货位实例互相覆盖） */
  writeFanInstances(): number {
    const data = new Float32Array(this.scheme.fans.length * 20);
    this.scheme.fans.forEach((f, i) => {
      const model = translationScale([f.position.x, f.position.y, f.position.z], [0.9, 0.7, 0.9]);
      data.set(model, i * 20);
      data.set([0.35, 0.55, 0.95, 1], i * 20 + 16);
    });
    this.device.queue.writeBuffer(this.fanInstBuf, 0, data);
    return this.scheme.fans.length;
  }

  writeLines(data: Float32Array<ArrayBuffer>): number {
    this.device.queue.writeBuffer(this.lineBuf, 0, data);
    return data.length / 6;
  }

  writeArrows(arrows: ArrowData[]) {
    const data = new Float32Array(MAX_ARROWS * 10);
    const n = Math.min(arrows.length, MAX_ARROWS);
    arrows.slice(0, n).forEach((a, i) => {
      const o = i * 10;
      data.set([a.origin.x, a.origin.y, a.origin.z], o);
      data.set([a.dir.x, a.dir.y, a.dir.z], o + 3);
      data.set(a.color, o + 6);
      data[o + 9] = a.shaftLen;
    });
    this.device.queue.writeBuffer(this.arrowBuf, 0, data.slice(0, n * 10));
    return n;
  }

  /** 温度切片：沿轴采样温度场，生成网格三角面 */
  writeSlice(
    tempField: Float32Array,
    axis: 'x' | 'y' | 'z',
    pos01: number,
    tMin: number, tMax: number,
  ): number {
    const g = this.geo;
    const gx = this.scheme.inner.x / g.nx;
    const gy = this.scheme.inner.y / g.ny;
    const gz = this.scheme.inner.z / g.nz;
    const fixed = Math.round(pos01 * (axis === 'x' ? g.nx - 1 : axis === 'y' ? g.ny - 1 : g.nz - 1));
    const verts: number[] = [];
    const sample = (i: number, j: number, k: number) =>
      tempField[i + g.nx * (k + g.nz * j)] ?? this.scheme.setTemp;

    const quad = (a: [number, number, number], b: [number, number, number],
      c: [number, number, number], d: [number, number, number], t0: number, t1: number, t2: number, t3: number) => {
      for (const [p, t] of [[a, t0], [b, t1], [c, t2], [a, t0], [c, t2], [d, t3]] as const) {
        verts.push(p[0] * gx, p[1] * gy, p[2] * gz, ...tempColor(t, tMin, tMax));
      }
    };

    if (axis === 'x') {
      for (let j = 0; j < g.ny - 1; j++) for (let k = 0; k < g.nz - 1; k++) {
        const x = fixed;
        quad([x, j, k], [x, j, k + 1], [x, j + 1, k + 1], [x, j + 1, k],
          sample(x, j, k), sample(x, j, k + 1), sample(x, j + 1, k + 1), sample(x, j + 1, k));
      }
    } else if (axis === 'y') {
      for (let i = 0; i < g.nx - 1; i++) for (let k = 0; k < g.nz - 1; k++) {
        const y = fixed;
        quad([i, y, k], [i + 1, y, k], [i + 1, y, k + 1], [i, y, k + 1],
          sample(i, y, k), sample(i + 1, y, k), sample(i + 1, y, k + 1), sample(i, y, k + 1));
      }
    } else {
      for (let i = 0; i < g.nx - 1; i++) for (let j = 0; j < g.ny - 1; j++) {
        const z = fixed;
        quad([i, j, z], [i + 1, j, z], [i + 1, j + 1, z], [i, j + 1, z],
          sample(i, j, z), sample(i + 1, j, z), sample(i + 1, j + 1, z), sample(i, j + 1, z));
      }
    }
    const n = Math.min(verts.length / 6, MAX_SLICE);
    this.device.queue.writeBuffer(this.sliceBuf, 0, Float32Array.from(verts.slice(0, n * 6)));
    return n;
  }

  render(
    canvas: HTMLCanvasElement,
    cargoCount: number,
    fanCount: number,
    lineCount: number,
    arrowCount: number,
    sliceCount: number,
    opts: RenderOptions,
  ) {
    const t0 = performance.now();
    // 零尺寸防御：canvas 隐藏或未布局时 clientWidth/Height 为 0，
    // 直接跳过本帧，避免创建 0×0 纹理触发 WebGPU 校验错误
    const cw = canvas.clientWidth;
    const ch = canvas.clientHeight;
    if (cw === 0 || ch === 0) return;
    const w = cw * devicePixelRatio;
    const h = ch * devicePixelRatio;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    this.ensureDepth(w, h);
    const aspect = w / Math.max(1, h);
    const m = this.camera.matrices(aspect);
    const camData = new Float32Array(20);
    camData.set(m.viewProj, 0);
    camData.set(m.eye, 16);
    this.device.queue.writeBuffer(this.camBuf, 0, camData);

    const enc = this.device.createCommandEncoder();
    const pass = enc.beginRenderPass({
      colorAttachments: [{
        view: this.context.getCurrentTexture().createView(),
        clearValue: { r: 0.05, g: 0.07, b: 0.1, a: 1 },
        loadOp: 'clear',
        storeOp: 'store',
      }],
      depthStencilAttachment: {
        view: this.depthTex!.createView(),
        depthClearValue: 1,
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
      },
    });

    // 货物实例
    pass.setPipeline(this.cubePipe);
    pass.setBindGroup(0, this.bindGroups[0]);
    pass.setVertexBuffer(0, this.cubeVB);
    pass.setIndexBuffer(this.cubeIB, 'uint32');
    if (cargoCount > 0) pass.drawIndexed(36, cargoCount);

    // 风机实例（独立绑定组）
    if (fanCount > 0) {
      pass.setBindGroup(0, this.fanBindGroup);
      pass.drawIndexed(36, fanCount);
    }

    // 线框
    if (lineCount > 0) {
      pass.setPipeline(this.linePipe);
      pass.setBindGroup(0, this.bindGroups[1]);
      pass.draw(lineCount);
    }
    // 箭头
    if (opts.showVectors && arrowCount > 0) {
      pass.setPipeline(this.arrowPipe);
      pass.setBindGroup(0, this.bindGroups[2]);
      pass.draw(9, arrowCount);
    }
    // 温度切片
    if (opts.showSlice && sliceCount > 0) {
      pass.setPipeline(this.slicePipe);
      pass.setBindGroup(0, this.bindGroups[3]);
      pass.draw(sliceCount);
    }
    pass.end();
    this.device.queue.submit([enc.finish()]);

    const dt = performance.now() - t0;
    this.frameTimes.push(dt);
    if (this.frameTimes.length > 60) this.frameTimes.shift();
    this.lastFps = 1000 / (this.frameTimes.reduce((a, b) => a + b, 0) / this.frameTimes.length);
  }

  getCamera(): OrbitCamera { return this.camera; }

  dispose() {
    this.camera.dispose();
    [this.instBuf, this.fanInstBuf, this.lineBuf, this.arrowBuf, this.sliceBuf, this.camBuf,
      this.cubeVB, this.cubeIB, this.depthTex].forEach((b) => b?.destroy());
  }
}
