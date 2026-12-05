// 冷库三维流场求解器 WGSL
// 半拉格朗日平流 + 雅可比压力投影（Stable Fluids, Stam 1999）
// 单元约定：idx = i + nx*(j + ny*k)，i→X(长) j→Y(高) k→Z(宽)

// 严格 16 个 f32 = 64 字节（uniform 块大小须为 16 的倍数）
struct Params {
  nx: f32, ny: f32, nz: f32,
  dt: f32,
  dx: f32, dy: f32, dz: f32,
  rackDrag: f32,        // 货架区阻力系数（孔隙率相关）
  ambientK: f32,        // 温度向库温松弛速率 1/s
  setTemp: f32,         // 库温设定（℃）
  doorOpen: f32,        // 0/1 门是否开启
  doorHeat: f32,        // 门侵入热源强度
  cargoHeat: f32,       // 货位热源 K/s
  fanCount: f32,        // 风机数量
  pad0: f32, pad1: f32,
};
const DISSIPATION = 0.05;
const GRAVITY = 9.81;
const BUOY_BETA = 1.0 / 273.15;

struct FanData {
  pos: vec3<f32>,
  outletHalf: f32,
  dir: vec3<f32>,
  speed: f32,            // 出风速度 m/s
  supplyTemp: f32,
  pad0: f32, pad1: f32, pad2: f32,
};

@group(0) @binding(0) var<uniform> P: Params;
@group(0) @binding(1) var<storage, read> fanBuf: array<FanData>;
@group(0) @binding(2) var<storage, read> uIn: array<vec4<f32>>;
@group(0) @binding(3) var<storage, read_write> uOut: array<vec4<f32>>;
@group(0) @binding(4) var<storage, read> tIn: array<vec4<f32>>;
@group(0) @binding(5) var<storage, read_write> tOut: array<vec4<f32>>;
@group(0) @binding(6) var<storage, read> hIn: array<vec4<f32>>;
@group(0) @binding(7) var<storage, read_write> hOut: array<vec4<f32>>;
@group(0) @binding(8) var<storage, read> sIn: array<vec4<f32>>;
@group(0) @binding(9) var<storage, read_write> sOut: array<vec4<f32>>;
@group(0) @binding(10) var<storage, read> flags: array<u32>;
@group(0) @binding(11) var<storage, read_write> p0: array<f32>;
@group(0) @binding(12) var<storage, read_write> p1: array<f32>;
@group(0) @binding(13) var<storage, read_write> div: array<f32>;

// flag 位定义
const F_SOLID: u32 = 1u;        // 墙/货架实体
const F_FAN_OUT: u32 = 2u;      // 风机出风口
const F_FAN_IN: u32 = 4u;       // 风机回风口
const F_DOOR: u32 = 8u;         // 门洞
const F_RACK: u32 = 16u;        // 货架区（有阻力）
const F_CARGO: u32 = 32u;       // 货位（有热源）

fn idx3(i: u32, j: u32, k: u32) -> u32 {
  return i + u32(P.nx) * (j + u32(P.ny) * k);
}

fn isSolid(i: u32, j: u32, k: u32) -> bool {
  if (i >= u32(P.nx) || j >= u32(P.ny) || k >= u32(P.nz)) { return true; }
  return (flags[idx3(i, j, k)] & F_SOLID) != 0u;
}

fn clampi(x: i32, lo: i32, hi: i32) -> i32 {
  return clamp(x, lo, hi);
}

// 三线性采样（边界单元取自身值，避免越界）
fn sampleU(c: vec3<f32>) -> vec3<f32> {
  let n = vec3<f32>(P.nx, P.ny, P.nz);
  let p = clamp(c, vec3<f32>(0.0), n - vec3<f32>(1.001));
  let i0 = clampi(i32(floor(p.x)), 0, i32(P.nx) - 2);
  let j0 = clampi(i32(floor(p.y)), 0, i32(P.ny) - 2);
  let k0 = clampi(i32(floor(p.z)), 0, i32(P.nz) - 2);
  let f = p - vec3<f32>(f32(i0), f32(j0), f32(k0));

  let c000 = uIn[idx3(u32(i0), u32(j0), u32(k0))].xyz;
  let c100 = uIn[idx3(u32(i0 + 1), u32(j0), u32(k0))].xyz;
  let c010 = uIn[idx3(u32(i0), u32(j0 + 1), u32(k0))].xyz;
  let c110 = uIn[idx3(u32(i0 + 1), u32(j0 + 1), u32(k0))].xyz;
  let c001 = uIn[idx3(u32(i0), u32(j0), u32(k0 + 1))].xyz;
  let c101 = uIn[idx3(u32(i0 + 1), u32(j0), u32(k0 + 1))].xyz;
  let c011 = uIn[idx3(u32(i0), u32(j0 + 1), u32(k0 + 1))].xyz;
  let c111 = uIn[idx3(u32(i0 + 1), u32(j0 + 1), u32(k0 + 1))].xyz;

  let a = mix(mix(c000, c100, f.x), mix(c010, c110, f.x), f.y);
  let b = mix(mix(c001, c101, f.x), mix(c011, c111, f.x), f.y);
  return mix(a, b, f.z);
}

fn sampleT(c: vec3<f32>) -> f32 {
  let n = vec3<f32>(P.nx, P.ny, P.nz);
  let p = clamp(c, vec3<f32>(0.0), n - vec3<f32>(1.001));
  let i0 = clampi(i32(floor(p.x)), 0, i32(P.nx) - 2);
  let j0 = clampi(i32(floor(p.y)), 0, i32(P.ny) - 2);
  let k0 = clampi(i32(floor(p.z)), 0, i32(P.nz) - 2);
  let f = p - vec3<f32>(f32(i0), f32(j0), f32(k0));
  let c000 = tIn[idx3(u32(i0), u32(j0), u32(k0))].x;
  let c100 = tIn[idx3(u32(i0 + 1), u32(j0), u32(k0))].x;
  let c010 = tIn[idx3(u32(i0), u32(j0 + 1), u32(k0))].x;
  let c110 = tIn[idx3(u32(i0 + 1), u32(j0 + 1), u32(k0))].x;
  let c001 = tIn[idx3(u32(i0), u32(j0), u32(k0 + 1))].x;
  let c101 = tIn[idx3(u32(i0 + 1), u32(j0), u32(k0 + 1))].x;
  let c011 = tIn[idx3(u32(i0), u32(j0 + 1), u32(k0 + 1))].x;
  let c111 = tIn[idx3(u32(i0 + 1), u32(j0 + 1), u32(k0 + 1))].x;
  let a = mix(mix(c000, c100, f.x), mix(c010, c110, f.x), f.y);
  let b = mix(mix(c001, c101, f.x), mix(c011, c111, f.x), f.y);
  return mix(a, b, f.z);
}

fn sampleH(c: vec3<f32>) -> f32 {
  let n = vec3<f32>(P.nx, P.ny, P.nz);
  let p = clamp(c, vec3<f32>(0.0), n - vec3<f32>(1.001));
  let i0 = clampi(i32(floor(p.x)), 0, i32(P.nx) - 2);
  let j0 = clampi(i32(floor(p.y)), 0, i32(P.ny) - 2);
  let k0 = clampi(i32(floor(p.z)), 0, i32(P.nz) - 2);
  let f = p - vec3<f32>(f32(i0), f32(j0), f32(k0));
  let c000 = hIn[idx3(u32(i0), u32(j0), u32(k0))].x;
  let c100 = hIn[idx3(u32(i0 + 1), u32(j0), u32(k0))].x;
  let c010 = hIn[idx3(u32(i0), u32(j0 + 1), u32(k0))].x;
  let c110 = hIn[idx3(u32(i0 + 1), u32(j0 + 1), u32(k0))].x;
  let c001 = hIn[idx3(u32(i0), u32(j0), u32(k0 + 1))].x;
  let c101 = hIn[idx3(u32(i0 + 1), u32(j0), u32(k0 + 1))].x;
  let c011 = hIn[idx3(u32(i0), u32(j0 + 1), u32(k0 + 1))].x;
  let c111 = hIn[idx3(u32(i0 + 1), u32(j0 + 1), u32(k0 + 1))].x;
  let a = mix(mix(c000, c100, f.x), mix(c010, c110, f.x), f.y);
  let b = mix(mix(c001, c101, f.x), mix(c011, c111, f.x), f.y);
  return mix(a, b, f.z);
}

fn sampleS(c: vec3<f32>) -> f32 {
  let n = vec3<f32>(P.nx, P.ny, P.nz);
  let p = clamp(c, vec3<f32>(0.0), n - vec3<f32>(1.001));
  let i0 = clampi(i32(floor(p.x)), 0, i32(P.nx) - 2);
  let j0 = clampi(i32(floor(p.y)), 0, i32(P.ny) - 2);
  let k0 = clampi(i32(floor(p.z)), 0, i32(P.nz) - 2);
  let f = p - vec3<f32>(f32(i0), f32(j0), f32(k0));
  let c000 = sIn[idx3(u32(i0), u32(j0), u32(k0))].x;
  let c100 = sIn[idx3(u32(i0 + 1), u32(j0), u32(k0))].x;
  let c010 = sIn[idx3(u32(i0), u32(j0 + 1), u32(k0))].x;
  let c110 = sIn[idx3(u32(i0 + 1), u32(j0 + 1), u32(k0))].x;
  let c001 = sIn[idx3(u32(i0), u32(j0), u32(k0 + 1))].x;
  let c101 = sIn[idx3(u32(i0 + 1), u32(j0), u32(k0 + 1))].x;
  let c011 = sIn[idx3(u32(i0), u32(j0 + 1), u32(k0 + 1))].x;
  let c111 = sIn[idx3(u32(i0 + 1), u32(j0 + 1), u32(k0 + 1))].x;
  let a = mix(mix(c000, c100, f.x), mix(c010, c110, f.x), f.y);
  let b = mix(mix(c001, c101, f.x), mix(c011, c111, f.x), f.y);
  return mix(a, b, f.z);
}

// ============ Pass 1: 半拉格朗日平流 ============
@compute @workgroup_size(4, 4, 4)
fn advect(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= u32(P.nx) || gid.y >= u32(P.ny) || gid.z >= u32(P.nz)) { return; }
  let id = idx3(gid.x, gid.y, gid.z);
  let fl = flags[id];
  if ((fl & F_SOLID) != 0u) {
    uOut[id] = vec4<f32>(0.0, 0.0, 0.0, 0.0);
    return;
  }

  let pos = vec3<f32>(f32(gid.x) + 0.5, f32(gid.y) + 0.5, f32(gid.z) + 0.5);
  let vel = uIn[id].xyz;
  let back = pos - vel * P.dt / vec3<f32>(P.dx, P.dy, P.dz);
  let decay = 1.0 - DISSIPATION * P.dt;

  uOut[id] = vec4<f32>(sampleU(back) * max(decay, 0.0), 0.0);
  tOut[id] = vec4<f32>(sampleT(back), 0.0, 0.0, 0.0);
  hOut[id] = vec4<f32>(sampleH(back), 0.0, 0.0, 0.0);
  sOut[id] = vec4<f32>(max(sampleS(back) * max(decay, 0.0), 0.0), 0.0, 0.0, 0.0);
}

// ============ Pass 2: 力与源项 ============
@compute @workgroup_size(4, 4, 4)
fn forces(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= u32(P.nx) || gid.y >= u32(P.ny) || gid.z >= u32(P.nz)) { return; }
  let id = idx3(gid.x, gid.y, gid.z);
  let fl = flags[id];
  if ((fl & F_SOLID) != 0u) { return; }

  var vel = uOut[id].xyz;
  var temp = tOut[id].x;
  var hum = hOut[id].x;

  // 货架区孔隙阻力（达西阻力，沿速度反方向）
  if ((fl & F_RACK) != 0u) {
    vel = vel * exp(-P.rackDrag * P.dt);
  }

  // 热浮力：Boussinesq 近似，暖空气上升
  let dT = temp - P.setTemp;
  vel.y = vel.y + BUOY_BETA * dT * GRAVITY * P.dt;

  // 温度向设定值松弛（围护结构热平衡的等效项）
  temp = temp + (P.setTemp - temp) * P.ambientK * P.dt;

  // 货物热源
  if ((fl & F_CARGO) != 0u) {
    temp = temp + P.cargoHeat * P.dt;
  }

  // 门洞：热湿空气侵入，密度驱动的入流
  if (P.doorOpen > 0.5 && (fl & F_DOOR) != 0u) {
    temp = temp + P.doorHeat * P.dt;
    hum = min(hum + 0.02 * P.dt, 1.0);
    // 浮力驱动：外部暖空气从门洞上半部涌入
    if (f32(gid.y) > P.ny * 0.45) {
      vel.y = vel.y + 0.9 * P.dt;
    }
  }

  // 风机出风口：强制速度与送风温度
  if ((fl & F_FAN_OUT) != 0u) {
    for (var f: u32 = 0u; f < u32(P.fanCount); f = f + 1u) {
      let fan = fanBuf[f];
      let cellCenter = vec3<f32>(
        (f32(gid.x) + 0.5) * P.dx,
        (f32(gid.y) + 0.5) * P.dy,
        (f32(gid.z) + 0.5) * P.dz
      );
      let d = cellCenter - fan.pos;
      if (abs(d.x) <= fan.outletHalf && abs(d.y) <= fan.outletHalf && abs(d.z) <= fan.outletHalf) {
        vel = fan.dir * fan.speed;
        temp = fan.supplyTemp;
      }
    }
  }

  // 风机回风口：向风机中心的抽吸
  if ((fl & F_FAN_IN) != 0u) {
    for (var f: u32 = 0u; f < u32(P.fanCount); f = f + 1u) {
      let fan = fanBuf[f];
      let cellCenter = vec3<f32>(
        (f32(gid.x) + 0.5) * P.dx,
        (f32(gid.y) + 0.5) * P.dy,
        (f32(gid.z) + 0.5) * P.dz
      );
      let toFan = fan.pos - cellCenter;
      if (dot(toFan, -fan.dir) > 0.0 && length(toFan) < fan.outletHalf * 3.0) {
        vel = vel + normalize(toFan + vec3<f32>(0.001)) * fan.speed * 0.35 * P.dt;
      }
    }
  }

  uOut[id] = vec4<f32>(vel, 0.0);
  tOut[id].x = temp;
  hOut[id].x = clamp(hum, 0.0, 1.0);
}

// ============ Pass 3: 散度 ============
@compute @workgroup_size(4, 4, 4)
fn divergence(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= u32(P.nx) || gid.y >= u32(P.ny) || gid.z >= u32(P.nz)) { return; }
  let id = idx3(gid.x, gid.y, gid.z);
  if ((flags[id] & F_SOLID) != 0u) { div[id] = 0.0; return; }

  let i = gid.x; let j = gid.y; let k = gid.z;
  let uL = select(uOut[idx3(i - 1u, j, k)].x, 0.0, i == 0u || isSolid(i - 1u, j, k));
  let uR = select(uOut[idx3(i + 1u, j, k)].x, 0.0, i == u32(P.nx) - 1u || isSolid(i + 1u, j, k));
  let vD = select(uOut[idx3(i, j - 1u, k)].y, 0.0, j == 0u || isSolid(i, j - 1u, k));
  let vU = select(uOut[idx3(i, j + 1u, k)].y, 0.0, j == u32(P.ny) - 1u || isSolid(i, j + 1u, k));
  let wB = select(uOut[idx3(i, j, k - 1u)].z, 0.0, k == 0u || isSolid(i, j, k - 1u));
  let wF = select(uOut[idx3(i, j, k + 1u)].z, 0.0, k == u32(P.nz) - 1u || isSolid(i, j, k + 1u));

  div[id] = 0.5 * ((uR - uL) / P.dx + (vU - vD) / P.dy + (wF - wB) / P.dz);
  p0[id] = 0.0;
  p1[id] = 0.0;
}

// ============ Pass 4: 雅可比压力迭代 ============
@compute @workgroup_size(4, 4, 4)
fn jacobi(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= u32(P.nx) || gid.y >= u32(P.ny) || gid.z >= u32(P.nz)) { return; }
  let id = idx3(gid.x, gid.y, gid.z);
  if ((flags[id] & F_SOLID) != 0u) { p1[id] = 0.0; return; }

  let i = gid.x; let j = gid.y; let k = gid.z;
  let pL = select(p0[idx3(i - 1u, j, k)], 0.0, i == 0u || isSolid(i - 1u, j, k));
  let pR = select(p0[idx3(i + 1u, j, k)], 0.0, i == u32(P.nx) - 1u || isSolid(i + 1u, j, k));
  let pD = select(p0[idx3(i, j - 1u, k)], 0.0, j == 0u || isSolid(i, j - 1u, k));
  let pU = select(p0[idx3(i, j + 1u, k)], 0.0, j == u32(P.ny) - 1u || isSolid(i, j + 1u, k));
  let pB = select(p0[idx3(i, j, k - 1u)], 0.0, k == 0u || isSolid(i, j, k - 1u));
  let pF = select(p0[idx3(i, j, k + 1u)], 0.0, k == u32(P.nz) - 1u || isSolid(i, j, k + 1u));

  let inv = 1.0 / (2.0 / (P.dx * P.dx) + 2.0 / (P.dy * P.dy) + 2.0 / (P.dz * P.dz));
  p1[id] = ((pL + pR) / (P.dx * P.dx) + (pD + pU) / (P.dy * P.dy) +
            (pB + pF) / (P.dz * P.dz) - div[id]) * inv;
}

// ============ Pass 5: 压力梯度修正 + 边界条件 ============
@compute @workgroup_size(4, 4, 4)
fn project(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= u32(P.nx) || gid.y >= u32(P.ny) || gid.z >= u32(P.nz)) { return; }
  let id = idx3(gid.x, gid.y, gid.z);
  let fl = flags[id];
  if ((fl & F_SOLID) != 0u) {
    uOut[id] = vec4<f32>(0.0, 0.0, 0.0, 0.0);
    return;
  }

  let i = gid.x; let j = gid.y; let k = gid.z;
  let pL = select(p1[idx3(i - 1u, j, k)], p1[id], i == 0u || isSolid(i - 1u, j, k));
  let pR = select(p1[idx3(i + 1u, j, k)], p1[id], i == u32(P.nx) - 1u || isSolid(i + 1u, j, k));
  let pD = select(p1[idx3(i, j - 1u, k)], p1[id], j == 0u || isSolid(i, j - 1u, k));
  let pU = select(p1[idx3(i, j + 1u, k)], p1[id], j == u32(P.ny) - 1u || isSolid(i, j + 1u, k));
  let pB = select(p1[idx3(i, j, k - 1u)], p1[id], k == 0u || isSolid(i, j, k - 1u));
  let pF = select(p1[idx3(i, j, k + 1u)], p1[id], k == u32(P.nz) - 1u || isSolid(i, j, k + 1u));

  var vel = uOut[id].xyz;
  vel.x = vel.x - 0.5 * (pR - pL) / P.dx;
  vel.y = vel.y - 0.5 * (pU - pD) / P.dy;
  vel.z = vel.z - 0.5 * (pF - pB) / P.dz;

  // 边界条件
  let isFanOut = (fl & F_FAN_OUT) != 0u;
  let isFanIn = (fl & F_FAN_IN) != 0u;
  let isDoor = (fl & F_DOOR) != 0u;

  if (i == 0u || isSolid(i - 1u, j, k)) {
    if (!isFanOut && !isFanIn && !isDoor) { vel.x = 0.0; }
  }
  if (i == u32(P.nx) - 1u || isSolid(i + 1u, j, k)) {
    if (!isFanOut && !isFanIn && !isDoor) { vel.x = 0.0; }
  }
  if (j == 0u || isSolid(i, j - 1u, k)) {
    if (!isFanOut && !isFanIn) { vel.y = 0.0; }
  }
  if (j == u32(P.ny) - 1u || isSolid(i, j + 1u, k)) {
    if (!isFanOut && !isFanIn) { vel.y = 0.0; }
  }
  if (k == 0u || isSolid(i, j, k - 1u)) {
    if (!isFanOut && !isFanIn && !isDoor) { vel.z = 0.0; }
  }
  if (k == u32(P.nz) - 1u || isSolid(i, j, k + 1u)) {
    if (!isFanOut && !isFanIn && !isDoor) { vel.z = 0.0; }
  }

  uOut[id] = vec4<f32>(vel, 0.0);
}
