// 轨道相机：左键旋转、右键平移、滚轮缩放（纯数学，无第三方依赖）
export interface CameraMatrices {
  view: Float32Array;
  proj: Float32Array;
  viewProj: Float32Array;
  eye: Float32Array;
}

export class OrbitCamera {
  target = new Float32Array([0, 1, 0]);
  distance = 30;
  azimuth = Math.PI * 0.25;   // 绕 y
  elevation = Math.PI * 0.28; // 仰角
  fov = Math.PI / 4;
  minDistance = 4;
  maxDistance = 120;

  private canvas: HTMLCanvasElement;
  private dragging: 0 | 1 | 2 = 0;
  private lastX = 0;
  private lastY = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    canvas.addEventListener('pointerdown', this.onDown);
    window.addEventListener('pointermove', this.onMove);
    window.addEventListener('pointerup', this.onUp);
    canvas.addEventListener('wheel', this.onWheel, { passive: false });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  private onDown = (e: PointerEvent) => {
    this.dragging = (e.button === 2 ? 2 : 1) as 1 | 2;
    this.lastX = e.clientX;
    this.lastY = e.clientY;
    this.canvas.setPointerCapture?.(e.pointerId);
  };
  private onUp = () => { this.dragging = 0; };
  private onMove = (e: PointerEvent) => {
    const dx = e.clientX - this.lastX;
    const dy = e.clientY - this.lastY;
    this.lastX = e.clientX;
    this.lastY = e.clientY;
    if (this.dragging === 1) {
      this.azimuth -= dx * 0.008;
      this.elevation = Math.min(
        Math.PI * 0.49,
        Math.max(-Math.PI * 0.49, this.elevation + dy * 0.008),
      );
    } else if (this.dragging === 2) {
      const scale = this.distance * 0.0012;
      const right = this.rightVector();
      this.target[0] -= right[0] * dx * scale;
      this.target[2] -= right[2] * dx * scale;
      this.target[1] += dy * scale;
    }
  };
  private onWheel = (e: WheelEvent) => {
    e.preventDefault();
    this.distance = Math.min(
      this.maxDistance,
      Math.max(this.minDistance, this.distance * (1 + Math.sign(e.deltaY) * 0.1)),
    );
  };

  private rightVector(): Float32Array {
    return new Float32Array([Math.cos(this.azimuth), 0, -Math.sin(this.azimuth)]);
  }

  eyePos(): Float32Array {
    const ce = Math.cos(this.elevation);
    return new Float32Array([
      this.target[0] + this.distance * ce * Math.sin(this.azimuth),
      this.target[1] + this.distance * Math.sin(this.elevation),
      this.target[2] + this.distance * ce * Math.cos(this.azimuth),
    ]);
  }

  matrices(aspect: number): CameraMatrices {
    const eye = this.eyePos();
    const view = lookAt(eye, this.target, [0, 1, 0]);
    const proj = perspective(this.fov, aspect, 0.1, 500);
    const viewProj = multiply(proj, view);
    return { view, proj, viewProj, eye };
  }

  dispose() {
    this.canvas.removeEventListener('pointerdown', this.onDown);
    window.removeEventListener('pointermove', this.onMove);
    window.removeEventListener('pointerup', this.onUp);
    this.canvas.removeEventListener('wheel', this.onWheel);
  }
}

type Vec3Like = number[] | Float32Array;

function lookAt(eye: Vec3Like, center: Vec3Like, up: Vec3Like): Float32Array {
  const z = norm3([eye[0] - center[0], eye[1] - center[1], eye[2] - center[2]]);
  const x = norm3(cross3(up, z));
  const y = cross3(z, x);
  return new Float32Array([
    x[0], y[0], z[0], 0,
    x[1], y[1], z[1], 0,
    x[2], y[2], z[2], 0,
    -dot3(x, eye), -dot3(y, eye), -dot3(z, eye), 1,
  ]);
}

function perspective(fovy: number, aspect: number, near: number, far: number): Float32Array {
  const f = 1 / Math.tan(fovy / 2);
  const nf = 1 / (near - far);
  return new Float32Array([
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, far * nf, -1,
    0, 0, near * far * nf, 0,
  ]);
}

export function multiply(a: Float32Array, b: Float32Array): Float32Array {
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

function cross3(a: Vec3Like, b: Vec3Like): number[] {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}
function dot3(a: Vec3Like, b: Vec3Like): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}
function norm3(a: number[]): Float32Array {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return new Float32Array([a[0] / l, a[1] / l, a[2] / l]);
}
