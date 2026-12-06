// D3Q19 格子玻尔兹曼（BGK 单松弛）+ 迎风温度场 WGSL 内核
// 双缓冲无冲突设计：
//   fPing = 当前完整分布（读+最终写回）
//   fPong = scratch（collide 写 post-collision，stream 只读）
//   collide: fPing → fPong
//   stream (pull): fPong → fPing，每个 (cell,q) 写位置唯一，无竞争
// 单位：格子单位（lattice units），物理换算在 TS 侧完成

export const LBM_WGSL = /* wgsl */ `
struct Params {
  nx: f32, ny: f32, nz: f32,
  tau: f32,          // 松弛时间（含湍流有效粘度）
  kappa: f32,        // 温度扩散系数（格子单位）
  fanCount: f32,
  doorActive: f32,   // 0/1
  doorCount: f32,
  ambientT: f32,
  doorSpeed: f32,    // 开门入流速度（格子单位）
  cargoHeat: f32,    // 货物每格每步内温升（格子温度单位）
  pad1: f32,
};

struct FanMeta {
  index: f32,
  ux: f32, uy: f32, uz: f32,
  supplyT: f32,
  returnIndex: f32,
  outletStart: f32,  // 在 outletCells 中的起始位置
  outletCount: f32,  // 出风面格数
}; // 8 × f32 = 32 字节，与 TS 侧 Float32Array 一一对应

@group(0) @binding(0) var<uniform> P: Params;
@group(0) @binding(1) var<storage, read_write> fPing: array<f32>; // 当前完整分布
@group(0) @binding(2) var<storage, read_write> fPong: array<f32>; // scratch
@group(0) @binding(3) var<storage, read> solid: array<u32>;
@group(0) @binding(4) var<storage, read_write> macF: array<vec4<f32>>; // u.xyz + rho
@group(0) @binding(5) var<storage, read_write> tA: array<f32>;
@group(0) @binding(6) var<storage, read_write> tB: array<f32>;
@group(0) @binding(7) var<storage, read> fans: array<FanMeta>;
@group(0) @binding(8) var<storage, read> doorCells: array<u32>;
@group(0) @binding(9) var<storage, read> outletCells: array<u32>; // 所有风机出风面格簇（扁平）
@group(0) @binding(10) var<storage, read> rackSolid: array<u32>;  // 1=货物格（有内热源）

// D3Q19 速度矢量
const E = array<vec3<i32>, 19>(
  vec3(0,0,0),
  vec3(1,0,0), vec3(-1,0,0), vec3(0,1,0), vec3(0,-1,0), vec3(0,0,1), vec3(0,0,-1),
  vec3(1,1,0), vec3(-1,-1,0), vec3(1,-1,0), vec3(-1,1,0),
  vec3(1,0,1), vec3(-1,0,-1), vec3(1,0,-1), vec3(-1,0,1),
  vec3(0,1,1), vec3(0,-1,-1), vec3(0,1,-1), vec3(0,-1,1)
);
const W = array<f32, 19>(
  1.0/3.0,
  1.0/18.0, 1.0/18.0, 1.0/18.0, 1.0/18.0, 1.0/18.0, 1.0/18.0,
  1.0/36.0, 1.0/36.0, 1.0/36.0, 1.0/36.0,
  1.0/36.0, 1.0/36.0, 1.0/36.0, 1.0/36.0,
  1.0/36.0, 1.0/36.0, 1.0/36.0, 1.0/36.0
);
// 反弹对：opp(q)
const OPP = array<u32, 19>(0u, 2u,1u, 4u,3u, 6u,5u, 8u,7u, 10u,9u, 12u,11u, 14u,13u, 16u,15u, 18u,17u);

fn cellIndex(i: i32, j: i32, k: i32) -> u32 {
  return u32(i) + u32(P.nx) * (u32(k) + u32(P.nz) * u32(j));
}

fn feq(q: u32, rho: f32, u: vec3<f32>) -> f32 {
  let eu = dot(vec3<f32>(E[q]), u);
  let u2 = dot(u, u);
  return W[q] * rho * (1.0 + 3.0*eu + 4.5*eu*eu - 1.5*u2);
}

// 判断格子是否为风机送/回风边界格（这些格由 applyFans/applyReturns 专属管理，
// stream 中不做反弹，避免贴墙速度入口被 BB 顶回造成射流在出口第一格回流）
fn isFanCell(c: u32) -> bool {
  var m = 0u;
  loop {
    if (m >= u32(P.fanCount)) { break; }
    if (u32(fans[m].index) == c) { return true; }
    if (fans[m].returnIndex >= 0.0 && u32(fans[m].returnIndex) == c) { return true; }
    m++;
  }
  return false;
}

// ---------- Pass 1: 碰撞（fPing → fPong），同时算宏观量 ----------
@compute @workgroup_size(128)
fn collide(@builtin(global_invocation_id) gid: vec3<u32>) {
  let n = u32(P.nx) * u32(P.ny) * u32(P.nz);
  let c = gid.x;
  if (c >= n) { return; }
  let base = c * 19u;

  if (solid[c] == 1u) {
    // 固体：直通到 pong（其值不参与流体计算，反弹只读流体格自身）
    for (var q = 0u; q < 19u; q++) { fPong[base + q] = fPing[base + q]; }
    macF[c] = vec4<f32>(0.0, 0.0, 0.0, 1.0);
    return;
  }

  var rho = 0.0;
  var u = vec3<f32>(0.0);
  for (var q = 0u; q < 19u; q++) {
    let f = fPing[base + q];
    rho += f;
    u += f * vec3<f32>(E[q]);
  }
  u = u / max(rho, 1e-6);
  // 数值限幅，抑制偶发发散
  let speed = length(u);
  if (speed > 0.22) { u = u * (0.22 / speed); }
  macF[c] = vec4<f32>(u, rho);

  let omega = 1.0 / P.tau;
  for (var q = 0u; q < 19u; q++) {
    fPong[base + q] = fPing[base + q] + omega * (feq(q, rho, u) - fPing[base + q]);
  }
}

// ---------- Pass 2: pull 式迁移 + 固壁反弹（fPong → fPing），无写竞争 ----------
@compute @workgroup_size(128)
fn stream(@builtin(global_invocation_id) gid: vec3<u32>) {
  let n = u32(P.nx) * u32(P.ny) * u32(P.nz);
  let c = gid.x;
  if (c >= n || solid[c] == 1u) { return; }
  // 风机边界格直通：其分布由后续 applyFans/applyReturns 覆盖，不参与迁移反弹
  if (isFanCell(c)) {
    let fb = c * 19u;
    for (var q0 = 0u; q0 < 19u; q0++) { fPing[fb + q0] = fPong[fb + q0]; }
    return;
  }

  let k = i32(c / (u32(P.nx) * u32(P.nz)));
  let rem = c % (u32(P.nx) * u32(P.nz));
  let j = i32(rem / u32(P.nx));
  let i = i32(rem % u32(P.nx));
  let base = c * 19u;

  for (var q = 0u; q < 19u; q++) {
    // pull：目标 (c,q) 的值来自上游格 (c - e_q) 的同方向 post-collision
    let e = E[q];
    let ui = i - e.x; let uj = j - e.y; let uk = k - e.z;
    if (ui <= 0 || uj <= 0 || uk <= 0 ||
        ui >= i32(P.nx)-1 || uj >= i32(P.ny)-1 || uk >= i32(P.nz)-1 ||
        solid[cellIndex(ui, uj, uk)] == 1u) {
      // 反弹（half-way BB）：取本格反向 post-collision
      fPing[base + q] = fPong[base + OPP[q]];
    } else {
      let up = cellIndex(ui, uj, uk);
      fPing[base + q] = fPong[up * 19u + q];
    }
  }
}

// ---------- Pass 3: 风机速度边界（平衡式 Dirichlet），对整个出风面施加速度，写回 fPing ----------
@compute @workgroup_size(64)
fn applyFans(@builtin(global_invocation_id) gid: vec3<u32>) {
  let m = gid.x;
  if (m >= u32(P.fanCount)) { return; }
  let fan = fans[m];
  let u = vec3<f32>(fan.ux, fan.uy, fan.uz);
  let start = u32(fan.outletStart);
  let count = u32(fan.outletCount);
  for (var t = 0u; t < count; t++) {
    let c = outletCells[start + t];
    let rho = macF[c].w;
    let base = c * 19u;
    for (var q = 0u; q < 19u; q++) {
      fPing[base + q] = feq(q, rho, u);
    }
    macF[c] = vec4<f32>(u, rho);
    tA[c] = fan.supplyT;
  }
}

// ---------- Pass 3b: 风机回风出口（零梯度对流出口，吸收来流，质量守恒） ----------
@compute @workgroup_size(64)
fn applyReturns(@builtin(global_invocation_id) gid: vec3<u32>) {
  let m = gid.x;
  if (m >= u32(P.fanCount)) { return; }
  let fan = fans[m];
  if (fan.returnIndex < 0.0) { return; }
  let c = u32(fan.returnIndex);
  let k = i32(c / (u32(P.nx) * u32(P.nz)));
  let rem = c % (u32(P.nx) * u32(P.nz));
  let j = i32(rem / u32(P.nx));
  let i = i32(rem % u32(P.nx));
  // 上游格 = 出口格沿送风反方向退一格（流体由上游流向出口）
  let ui = i - i32(sign(fan.ux));
  let uj = j - i32(sign(fan.uy));
  let uk = k - i32(sign(fan.uz));
  if (ui <= 0 || uj <= 0 || uk <= 0 ||
      ui >= i32(P.nx)-1 || uj >= i32(P.ny)-1 || uk >= i32(P.nz)-1 ||
      solid[cellIndex(ui, uj, uk)] == 1u) {
    return;
  }
  let up = cellIndex(ui, uj, uk);
  let base = c * 19u;
  // 零梯度：出口格整体复制上游分布，质量平滑流出不堆积
  for (var q = 0u; q < 19u; q++) {
    fPing[base + q] = fPing[up * 19u + q];
  }
  // 出口宏观量同步，温度取库温（回风被机组重新冷却）
  macF[c] = macF[up];
}

// ---------- Pass 4: 开门热湿侵入边界 ----------
@compute @workgroup_size(64)
fn applyDoor(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (P.doorActive == 0.0) { return; }
  let m = gid.x;
  if (m >= u32(P.doorCount)) { return; }
  let c = doorCells[m];
  // 入口温度直接抬向环境温度，给一个指向库内的弱流（浮力射流）
  tA[c] = mix(tA[c], P.ambientT, 0.35);
  let u = macF[c].xyz;
  macF[c] = vec4<f32>(u * 0.5 + vec3<f32>(0.0, 0.05, P.doorSpeed), macF[c].w);
}

// ---------- Pass 5: 温度迎风平流 + 扩散（读 tA 写 tB） ----------
@compute @workgroup_size(128)
fn temperature(@builtin(global_invocation_id) gid: vec3<u32>) {
  let n = u32(P.nx) * u32(P.ny) * u32(P.nz);
  let c = gid.x;
  if (c >= n) { return; }

  let k = i32(c / (u32(P.nx) * u32(P.nz)));
  let rem = c % (u32(P.nx) * u32(P.nz));
  let j = i32(rem / u32(P.nx));
  let i = i32(rem % u32(P.nx));

  if (solid[c] == 1u) {
    // 固体：货物格带内热源（呼吸热/渗热），墙体无内热源。
    // 货物持续微升温 → 死角（相邻气流弱、换热慢）累积更高温度，冷风区被及时带走。
    var sum = 0.0; var cnt = 0.0;
    for (var q = 1u; q <= 6u; q++) {
      let e = E[q];
      let ni = i + e.x; let nj = j + e.y; let nk = k + e.z;
      if (ni > 0 && nj > 0 && nk > 0 &&
          ni < i32(P.nx)-1 && nj < i32(P.ny)-1 && nk < i32(P.nz)-1) {
        let nc = cellIndex(ni, nj, nk);
        if (solid[nc] == 0u) { sum += tA[nc]; cnt += 1.0; }
      }
    }
    var internal = select(0.0, P.cargoHeat, rackSolid[c] == 1u);
    if (cnt > 0.0) {
      // 向相邻流体松耦合换热，同时叠加内热源；死角流体更新慢，温差被放大
      tB[c] = tA[c] + 0.02 * (sum / cnt - tA[c]) + internal;
    } else {
      tB[c] = tA[c] + internal;
    }
    return;
  }

  let u = macF[c].xyz;
  let T = tA[c];
  // 迎风平流（三轴一阶 upwind）
  var adv = 0.0;
  if (u.x > 0.0 && i > 0) {
    adv += u.x * (T - tA[cellIndex(i-1, j, k)]);
  } else if (i < i32(P.nx)-2) {
    adv += u.x * (tA[cellIndex(i+1, j, k)] - T);
  }
  if (u.y > 0.0 && j > 0) {
    adv += u.y * (T - tA[cellIndex(i, j-1, k)]);
  } else if (j < i32(P.ny)-2) {
    adv += u.y * (tA[cellIndex(i, j+1, k)] - T);
  }
  if (u.z > 0.0 && k > 0) {
    adv += u.z * (T - tA[cellIndex(i, j, k-1)]);
  } else if (k < i32(P.nz)-2) {
    adv += u.z * (tA[cellIndex(i, j, k+1)] - T);
  }
  // 扩散（6 邻域）
  var dif = 0.0;
  for (var q = 1u; q <= 6u; q++) {
    let e = E[q];
    let ni = i + e.x; let nj = j + e.y; let nk = k + e.z;
    if (ni > 0 && nj > 0 && nk > 0 &&
        ni < i32(P.nx)-1 && nj < i32(P.ny)-1 && nk < i32(P.nz)-1) {
      dif += tA[cellIndex(ni, nj, nk)] - T;
    }
  }
  let Tn = T - adv + P.kappa * dif;
  tB[c] = clamp(Tn, -60.0, 60.0);
}

// ---------- Pass 6: 温度场回拷（tB → tA），使 tA 始终持有最新场 ----------
@compute @workgroup_size(256)
fn tempCopy(@builtin(global_invocation_id) gid: vec3<u32>) {
  let n = u32(P.nx) * u32(P.ny) * u32(P.nz);
  let c = gid.x;
  if (c >= n) { return; }
  tA[c] = tB[c];
}
`;
