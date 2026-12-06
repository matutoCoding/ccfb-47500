// 场景渲染 WGSL：实例化立方体、线框、风速矢量箭头、温度切片

export const SCENE_WGSL = /* wgsl */ `
struct Camera {
  viewProj: mat4x4<f32>,
  eye: vec3<f32>,
  pad: f32,
};
struct Instance {
  model: mat4x4<f32>,
  color: vec4<f32>, // rgb + 温度(超标时由 CPU 直接给红色)
};
@group(0) @binding(0) var<uniform> cam: Camera;
@group(0) @binding(1) var<storage, read> instances: array<Instance>;

struct VSOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) normal: vec3<f32>,
  @location(1) color: vec3<f32>,
  @location(2) worldPos: vec3<f32>,
};

@vertex
fn vsMain(@location(0) position: vec3<f32>,
          @location(1) normal: vec3<f32>,
          @builtin(vertex_index) vi: u32,
          @builtin(instance_index) ii: u32) -> VSOut {
  let inst = instances[ii];
  let world = inst.model * vec4<f32>(position, 1.0);
  var out: VSOut;
  out.pos = cam.viewProj * world;
  out.normal = normalize((inst.model * vec4<f32>(normal, 0.0)).xyz);
  out.color = inst.color.rgb;
  out.worldPos = world.xyz;
  return out;
}

@fragment
fn fsMain(in: VSOut) -> @location(0) vec4<f32> {
  let key = normalize(vec3<f32>(0.5, 0.9, 0.35));
  let fill = normalize(vec3<f32>(-0.4, 0.25, -0.6));
  let diff = max(dot(in.normal, key), 0.0) * 0.85
           + max(dot(in.normal, fill), 0.0) * 0.25;
  let viewDir = normalize(cam.eye - in.worldPos);
  let rim = pow(1.0 - max(dot(viewDir, in.normal), 0.0), 2.0) * 0.18;
  let ambient = 0.32;
  return vec4<f32>(in.color * (ambient + diff + rim), 1.0);
}

// ---------- 线框（库体边框/货架梁） ----------
struct LineVertex {
  pos: vec3<f32>,
  color: vec3<f32>,
};
@group(0) @binding(0) var<uniform> cam2: Camera;
@group(0) @binding(1) var<storage, read> lines: array<LineVertex>;

struct LineOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) color: vec3<f32>,
};
@vertex
fn vsLine(@builtin(vertex_index) vi: u32) -> LineOut {
  var out: LineOut;
  let v = lines[vi];
  out.pos = cam2.viewProj * vec4<f32>(v.pos, 1.0);
  out.color = v.color;
  return out;
}
@fragment
fn fsLine(in: LineOut) -> @location(0) vec4<f32> {
  return vec4<f32>(in.color, 1.0);
}

// ---------- 风速箭头（实例化：位置+方向+大小+颜色） ----------
struct Arrow {
  origin: vec3<f32>,
  dir: vec3<f32>,     // 已含长度
  color: vec3<f32>,
  shaftLen: f32,
};
@group(0) @binding(0) var<uniform> cam3: Camera;
@group(0) @binding(1) var<storage, read> arrows: array<Arrow>;

struct ArrowOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) color: vec3<f32>,
};

// 程序化箭头：每个实例 9 个顶点（杆 6 + 头 3），沿 dir 拉伸
@vertex
fn vsArrow(@builtin(vertex_index) vi: u32,
           @builtin(instance_index) ii: u32) -> ArrowOut {
  let a = arrows[ii];
  let n = normalize(a.dir);
  // 构造垂直基
  let helper = select(vec3<f32>(1.0,0.0,0.0), vec3<f32>(0.0,1.0,0.0), abs(n.y) > 0.9);
  let b1 = normalize(cross(n, helper));
  let b2 = cross(n, b1);
  let L = a.shaftLen;
  let headW = L * 0.18;
  let headL = L * 0.28;

  var p = vec3<f32>(0.0);
  let local = vi % 9u;
  if (local < 6u) {
    // 杆：用两对偏移点近似细线（triangle list 展开为窄条）
    let side = select(-1.0, 1.0, (local & 1u) == 0u) * headW * 0.22;
    let along = select(0.0, L * 0.72, local >= 3u);
    p = a.origin + n * along + b1 * side;
  } else {
    let t = local - 6u;
    if (t == 0u) { p = a.origin + n * (L * 0.72) + b1 * headW; }
    else if (t == 1u) { p = a.origin + n * (L * 0.72) - b1 * headW; }
    else { p = a.origin + n * L; }
  }
  var out: ArrowOut;
  out.pos = cam3.viewProj * vec4<f32>(p, 1.0);
  out.color = a.color;
  return out;
}
@fragment
fn fsArrow(in: ArrowOut) -> @location(0) vec4<f32> {
  return vec4<f32>(in.color, 1.0);
}

// ---------- 温度切片：3D 纹理代理，CPU 上传切片网格顶点色 ----------
struct SliceVtx {
  pos: vec3<f32>,
  color: vec3<f32>,
};
@group(0) @binding(0) var<uniform> cam4: Camera;
@group(0) @binding(1) var<storage, read> sliceVerts: array<SliceVtx>;
struct SliceOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) color: vec3<f32>,
};
@vertex
fn vsSlice(@builtin(vertex_index) vi: u32) -> SliceOut {
  var out: SliceOut;
  let v = sliceVerts[vi];
  out.pos = cam4.viewProj * vec4<f32>(v.pos, 1.0);
  out.color = v.color;
  return out;
}
@fragment
fn fsSlice(in: SliceOut) -> @location(0) vec4<f32> {
  return vec4<f32>(in.color, 0.55);
}
`;
