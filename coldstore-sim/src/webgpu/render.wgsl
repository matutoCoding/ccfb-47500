// 冷库三维渲染 WGSL
// 实例化立方体（位置/尺寸/颜色每实例提供）+ 速度箭头 + 温度切片

struct Camera {
  viewProj: mat4x4<f32>,
  eye: vec3<f32>,
  pad: f32,
};

struct CubeInstance {
  min: vec3<f32>,
  pad0: f32,
  max: vec3<f32>,
  pad1: f32,
  color: vec4<f32>,
};

struct ArrowInstance {
  origin: vec3<f32>,
  speed: f32,
  dir: vec3<f32>,
  len: f32,
};

struct SliceParams {
  axis: u32,        // 0=X 1=Y 2=Z
  index: f32,       // 单元索引
  tMin: f32,
  tMax: f32,
  nx: u32,
  ny: u32,
  nz: u32,
  dx: f32, dy: f32, dz: f32,
};

@group(0) @binding(0) var<uniform> cam: Camera;
@group(0) @binding(1) var<storage, read> cubes: array<CubeInstance>;
@group(0) @binding(2) var<storage, read> arrows: array<ArrowInstance>;
@group(0) @binding(3) var<uniform> sliceP: SliceParams;
@group(0) @binding(4) var<storage, read> field: array<vec4<f32>>;
@group(0) @binding(5) var<storage, read> lut: array<vec4<f32>>;

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) color: vec4<f32>,
  @location(1) normal: vec3<f32>,
};

// 单位立方体 8 顶点
fn unitCorner(vid: u32) -> vec3<f32> {
  return vec3<f32>(
    f32(vid & 1u),
    f32((vid >> 1u) & 1u),
    f32((vid >> 2u) & 1u)
  );
}

// ---------- 立方体实例 ----------
@vertex
fn vsCube(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> VsOut {
  let inst = cubes[iid];
  let corner = unitCorner(vid);
  let world = mix(inst.min, inst.max, corner);
  var o: VsOut;
  o.pos = cam.viewProj * vec4<f32>(world, 1.0);
  o.color = inst.color;
  // 由角点位置粗略推法线（面着色在 fragment 用导数）
  o.normal = normalize(corner - vec3<f32>(0.5));
  return o;
}

// ---------- 速度箭头（每实例 2 个立方体：杆 + 头） ----------
@vertex
fn vsArrow(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> VsOut {
  let a = arrows[iid];
  let corner = unitCorner(vid);
  let isHead = (iid & 1u) == 1u; // 由 CPU 成对写入，奇数实例为箭头
  let actualIdx = iid / 2u;
  let ar = arrows[actualIdx * 2u];

  let shaftW = max(ar.len * 0.04, 0.03);
  let headW = shaftW * 2.4;
  let headL = ar.len * 0.28;

  var center: vec3<f32>;
  var sz: vec3<f32>;
  if (isHead) {
    let base = ar.origin + ar.dir * (ar.len - headL);
    center = base + ar.dir * headL * 0.5;
    sz = vec3<f32>(headW, headL, headW);
  } else {
    center = ar.origin + ar.dir * (ar.len - headL) * 0.5;
    sz = vec3<f32>(shaftW, max(ar.len - headL, 0.001), shaftW);
  }

  // 局部 Y 轴对齐到 dir
  let yAxis = normalize(ar.dir);
  let up = select(vec3<f32>(0.0, 1.0, 0.0), vec3<f32>(1.0, 0.0, 0.0), abs(yAxis.y) > 0.9);
  let xAxis = normalize(cross(up, yAxis));
  let zAxis = cross(yAxis, xAxis);
  let local = (corner - vec3<f32>(0.5)) * sz;
  let world = center + xAxis * local.x + yAxis * local.y + zAxis * local.z;

  var o: VsOut;
  o.pos = cam.viewProj * vec4<f32>(world, 1.0);
  let speedN = clamp(ar.speed / 8.0, 0.0, 1.0);
  o.color = vec4<f32>(mix(vec3<f32>(0.25, 0.6, 1.0), vec3<f32>(1.0, 0.55, 0.15), speedN), 0.95);
  o.normal = yAxis;
  return o;
}

fn tempColor(t: f32) -> vec4<f32> {
  let n = clamp((t - sliceP.tMin) / max(sliceP.tMax - sliceP.tMin, 0.001), 0.0, 0.999);
  return lut[u32(n * 255.0)];
}

fn fieldIndex(i: u32, j: u32, k: u32) -> u32 {
  return i + sliceP.nx * (j + sliceP.ny * k);
}

// ---------- 温度切片（四边形，逐片元采样温度场） ----------
@vertex
fn vsSlice(@builtin(vertex_index) vid: u32) -> VsOut {
  let corner = unitCorner(vid);
  var world = vec3<f32>(0.0);
  let gx = f32(sliceP.nx) * sliceP.dx;
  let gy = f32(sliceP.ny) * sliceP.dy;
  let gz = f32(sliceP.nz) * sliceP.dz;
  let cut = sliceP.index;

  if (sliceP.axis == 0u) {
    let x = (cut + 0.5) * sliceP.dx;
    world = vec3<f32>(x, corner.y * gy, corner.z * gz);
  } else if (sliceP.axis == 1u) {
    let y = (cut + 0.5) * sliceP.dy;
    world = vec3<f32>(corner.x * gx, y, corner.z * gz);
  } else {
    let z = (cut + 0.5) * sliceP.dz;
    world = vec3<f32>(corner.x * gx, corner.y * gy, z);
  }

  var o: VsOut;
  o.pos = cam.viewProj * vec4<f32>(world, 1.0);
  o.normal = vec3<f32>(0.0);
  o.color = vec4<f32>(world, 1.0);
  return o;
}

@fragment
fn fsSlice(in: VsOut) -> @location(0) vec4<f32> {
  let w = in.color.xyz;
  var t: f32 = sliceP.tMin;
  if (sliceP.axis == 0u) {
    let i = u32(sliceP.index);
    let j = clamp(u32(w.y / sliceP.dy), 0u, sliceP.ny - 1u);
    let k = clamp(u32(w.z / sliceP.dz), 0u, sliceP.nz - 1u);
    t = field[fieldIndex(i, j, k)].x;
  } else if (sliceP.axis == 1u) {
    let i = clamp(u32(w.x / sliceP.dx), 0u, sliceP.nx - 1u);
    let j = u32(sliceP.index);
    let k = clamp(u32(w.z / sliceP.dz), 0u, sliceP.nz - 1u);
    t = field[fieldIndex(i, j, k)].x;
  } else {
    let i = clamp(u32(w.x / sliceP.dx), 0u, sliceP.nx - 1u);
    let j = clamp(u32(w.y / sliceP.dy), 0u, sliceP.ny - 1u);
    let k = u32(sliceP.index);
    t = field[fieldIndex(i, j, k)].x;
  }
  let c = tempColor(t);
  return vec4<f32>(c.rgb, 0.55);
}

@fragment
fn fsShaded(in: VsOut) -> @location(0) vec4<f32> {
  let n = normalize(in.normal);
  let light = normalize(vec3<f32>(0.4, 0.9, 0.3));
  let shade = 0.55 + 0.45 * abs(dot(n, light));
  return vec4<f32>(in.color.rgb * shade, in.color.a);
}
