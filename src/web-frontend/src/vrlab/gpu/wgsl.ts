/**
 * VRLab · GPU 渲染路径的着色器（WGSL）
 * ---------------------------------------------------------------------------
 * 为什么单独成文件：WGSL 体积大、和 JS 生命周期无关，混在渲染器里会让那个文件难以维护。
 * 约定：所有**编译期可调**的参数用 `__XXX__` 占位符，由 `buildRenderShader()` 注入，
 *      这样同一份着色器就能 A/B：EWA/近似、σ 截断、抗锯齿、SH 开关。
 */

/**
 * 排序：深度键 → 直方图 → 前缀和 → 散射（全程 GPU，无回读）
 * 注：曾尝试"先压缩可见列表再排序"，实测更慢（原子压缩 + 间接派发开销 > 省下的排序量），已回退。
 */
export const WGSL_COMPUTE = /* wgsl */ `
  const BINS: u32 = 2048u;
  struct Uni { viewProj: mat4x4<f32>, n: u32, pad0: u32, pad1: u32, pad2: u32 };
  @group(0) @binding(0) var<uniform> u: Uni;
  @group(0) @binding(1) var<storage, read> pos: array<vec4<f32>>;
  @group(0) @binding(2) var<storage, read_write> keys: array<u32>;
  @group(0) @binding(3) var<storage, read_write> hist: array<atomic<u32>>;
  @group(0) @binding(4) var<storage, read_write> order: array<u32>;
  @group(0) @binding(5) var<storage, read> projOut: array<vec4<f32>>; // 每颗 3 个 vec4（直接用已算好的 clip）

  @compute @workgroup_size(256)
  fn keygen(@builtin(global_invocation_id) gid: vec3<u32>) {
    let i = gid.x;
    if (i >= u.n) { return; }
    let clip = projOut[i * 3u];
    if (!(clip.w > 0.0)) {
      keys[i] = 2047u;
      atomicAdd(&hist[2047u], 1u);
      return;
    }
    let ndc = clamp(clip.z / clip.w, -1.0, 1.0);
    let d = ndc * 0.5 + 0.5;
    var k = u32(clamp((1.0 - d) * 2047.0, 0.0, 2047.0));
    if (k >= 2048u) { k = 2047u; }
    keys[i] = k;
    atomicAdd(&hist[k], 1u);
  }

  @compute @workgroup_size(1)
  fn prefix() {
    var sum = 0u;
    for (var b = 0u; b < BINS; b = b + 1u) {
      let c = atomicLoad(&hist[b]);
      atomicStore(&hist[b], sum);
      sum = sum + c;
    }
  }

  @compute @workgroup_size(256)
  fn scatter(@builtin(global_invocation_id) gid: vec3<u32>) {
    let i = gid.x;
    if (i >= u.n) { return; }
    var k = keys[i];
    if (k >= 2048u) { k = 2047u; }
    let slot = atomicAdd(&hist[k], 1u);
    if (slot < u.n) { order[slot] = i; }
  }
`;

/** 间接派发缓冲：由 visCount 推出 workgroup 数与 draw 参数（避免回读） */
export const WGSL_INDIRECT = /* wgsl */ `
  @group(0) @binding(0) var<storage, read> visList: array<u32>;
  @group(0) @binding(1) var<storage, read_write> wgBuf: array<u32>;   // dispatchWorkgroupsIndirect
  @group(0) @binding(2) var<storage, read_write> drawBuf: array<u32>; // drawIndirect(6 verts)
  @group(0) @binding(3) var<uniform> misc3: vec4<u32>;                // x = capIdx

  @compute @workgroup_size(1)
  fn prep() {
    let c = visList[misc3.x];
    wgBuf[0] = (c + 255u) / 256u;
    wgBuf[1] = 1u;
    wgBuf[2] = 1u;
    wgBuf[3] = 0u;
    drawBuf[0] = 6u;
    drawBuf[1] = c;
    drawBuf[2] = 0u;
    drawBuf[3] = 0u;
  }
`;

/**
 * 渲染：instanced quad。几何与颜色全部来自 project compute 的预处理结果，
 * 顶点阶段只做"读 + 展开四边形"（约 10 次浮点运算）——这是帧率提升的关键。
 * 占位符：__SIGMUL__ __MAXR__（供片段衰减与钳制复用）
 */
export const WGSL_RENDER_TEMPLATE = /* wgsl */ `
  const SIGMUL: f32 = __SIGMUL__;

  struct Uni { viewProj: mat4x4<f32>, n: u32, pad0: u32, pad1: u32, pad2: u32 };
  struct Cam { right: vec4<f32>, up: vec4<f32>, fwd: vec4<f32>, viewport: vec4<f32>, eye: vec4<f32> };
  @group(0) @binding(0) var<uniform> u: Uni;
  @group(0) @binding(1) var<uniform> cam: Cam;
  @group(0) @binding(4) var<storage, read> order: array<u32>;
  @group(0) @binding(8) var<storage, read> projOut: array<vec4<f32>>; // 每颗 3 个 vec4：clip / ellipse / color

  struct VOut {
    @builtin(position) pos: vec4<f32>,
    @location(0) uv: vec2<f32>,
    @location(1) color: vec4<f32>,
  };

  @vertex
  fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> VOut {
    let idx = order[ii];
    let e = idx * 3u;
    let clip = projOut[e];
    let ell = projOut[e + 1u];
    var out: VOut;
    out.color = projOut[e + 2u];
    out.uv = vec2<f32>(0.0);

    var off = array<vec2<f32>, 6>(
      vec2<f32>(-2.0, -2.0), vec2<f32>(2.0, -2.0), vec2<f32>(-2.0, 2.0),
      vec2<f32>(-2.0, 2.0), vec2<f32>(2.0, -2.0), vec2<f32>(2.0, 2.0)
    );
    let o = off[vi];
    out.uv = o * 0.5;

    // 被剔除（r1<=0）或透明 ⇒ 推到裁剪空间外，不产生任何填充
    if (ell.x <= 0.0 || out.color.a <= 0.0) {
      out.pos = vec4<f32>(0.0, 0.0, 2.0, 1.0);
      return out;
    }

    let px = o.x * ell.x * ell.z - o.y * ell.y * ell.w;
    let py = o.x * ell.x * ell.w + o.y * ell.y * ell.z;
    let cw = clip.w;
    out.pos = vec4<f32>(
      clip.x + px * 2.0 * cw / cam.viewport.x,
      clip.y + py * 2.0 * cw / cam.viewport.y,
      clip.z,
      cw
    );
    return out;
  }

  @fragment
  fn fs(in: VOut) -> @location(0) vec4<f32> {
    let rr = dot(in.uv, in.uv);
    if (rr > 1.0) { discard; }
    let a = in.color.a * exp(-0.5 * SIGMUL * SIGMUL * rr);
    if (a < 0.0025) { discard; }
    return vec4<f32>(in.color.rgb * a, a);
  }
`;

/** 像素统计：绘制率 + 平均亮度 */
export const WGSL_COUNT = /* wgsl */ `
  @group(0) @binding(0) var src: texture_2d<f32>;
  @group(0) @binding(1) var<storage, read_write> cnt: array<atomic<u32>>;
  struct P { w: u32, h: u32, stride: u32, pad: u32 };
  @group(0) @binding(2) var<uniform> pr: P;

  @compute @workgroup_size(16, 16)
  fn count(@builtin(global_invocation_id) gid: vec3<u32>) {
    let p = gid.xy * pr.stride;
    if (p.x >= pr.w || p.y >= pr.h) { return; }
    let c = textureLoad(src, vec2<i32>(p), 0);
    if (abs(c.r - 0.04) > 0.01 || abs(c.g - 0.06) > 0.01 || abs(c.b - 0.09) > 0.01) {
      atomicAdd(&cnt[0], 1u);
    } else {
      atomicAdd(&cnt[1], 1u);
    }
    let luma = 0.299 * c.r + 0.587 * c.g + 0.114 * c.b;
    atomicAdd(&cnt[2], u32(clamp(luma, 0.0, 1.0) * 10000.0));
    atomicAdd(&cnt[3], 1u);
  }
`;

/**
 * Overdraw 统计：把所有可见 splat 的屏幕覆盖面积累加，除以屏幕像素数。
 * 用途：判断"tile-based 分块渲染"是否值得投入——overdraw ≈1 说明几乎没有冗余填充，≈8 说明有大空间。
 */
export const WGSL_OVERDRAW = /* wgsl */ `
  @group(0) @binding(0) var<storage, read> projOut: array<vec4<f32>>; // 每颗 3 个 vec4
  @group(0) @binding(1) var<storage, read_write> acc: array<atomic<u32>>; // [0]=面积×100, [1]=可见数, [2]=最大半径×100
  @group(0) @binding(2) var<uniform> n: vec4<u32>; // x = splat 数

  @compute @workgroup_size(256)
  fn overdraw(@builtin(global_invocation_id) gid: vec3<u32>) {
    let i = gid.x;
    if (i >= n.x) { return; }
    let ell = projOut[i * 3u + 1u];
    if (ell.x <= 0.0) { return; }
    // 四边形面积（quad 半宽 r1、半高 r2 ⇒ 面积 = 4·r1·r2），按 1/100 精度定点累加
    let area = 4.0 * ell.x * ell.y;
    atomicAdd(&acc[0], u32(area * 100.0));
    atomicAdd(&acc[1], 1u);
    let mr = u32(max(ell.x, ell.y) * 100.0);
    // 记录最大半径（简单 max）
    atomicMax(&acc[2], mr);
  }
`;

/** 锐利度：平均梯度能量（越大越锐） */
export const WGSL_SHARPNESS = /* wgsl */ `
  @group(0) @binding(0) var src: texture_2d<f32>;
  @group(0) @binding(1) var<storage, read_write> acc: array<atomic<u32>>;
  struct P { w: u32, h: u32, stride: u32, pad: u32 };
  @group(0) @binding(2) var<uniform> pr: P;

  @compute @workgroup_size(16, 16)
  fn sharp(@builtin(global_invocation_id) gid: vec3<u32>) {
    let p = gid.xy * pr.stride;
    if (p.x + 1u >= pr.w || p.y + 1u >= pr.h) { return; }
    let c0 = textureLoad(src, vec2<i32>(p), 0);
    let cx = textureLoad(src, vec2<i32>(p) + vec2<i32>(1, 0), 0);
    let cy = textureLoad(src, vec2<i32>(p) + vec2<i32>(0, 1), 0);
    let gx = abs(cx.r - c0.r) + abs(cx.g - c0.g) + abs(cx.b - c0.b);
    let gy = abs(cy.r - c0.r) + abs(cy.g - c0.g) + abs(cy.b - c0.b);
    atomicAdd(&acc[0], u32((gx + gy) * 1000.0));
    atomicAdd(&acc[1], 1u);
  }
`;


/**
 * 投影预处理：每颗高斯**只算一次** EWA 椭圆与 SH 颜色，写进三个缓冲。
 * 为什么：原来顶点着色器里 6 个顶点各自重算一遍（6× 冗余），把固定成本推高了。
 * 现在顶点阶段只做"读 + 展开四边形"（约 10 次浮点运算）。
 */
export const WGSL_PROJECT = /* wgsl */ `
  const EWA_ON: bool = __EWA__;
  const SIGMUL: f32 = __SIGMUL__;
  const MAXR: f32 = __MAXR__;
  const AA_ON: bool = __AA__;
  const FILTER: f32 = __FILTER__;
  const MINR: f32 = __MINR__;
  const SH_ON: bool = __SHON__;
  const SH_APPLY: bool = __SHAPPLY__;

  struct Uni { viewProj: mat4x4<f32>, n: u32, pad0: u32, pad1: u32, pad2: u32 };
  struct Cam { right: vec4<f32>, up: vec4<f32>, fwd: vec4<f32>, viewport: vec4<f32>, eye: vec4<f32> };

  @group(0) @binding(0) var<uniform> u: Uni;
  @group(0) @binding(1) var<uniform> cam: Cam;
  @group(0) @binding(2) var<storage, read> pos: array<vec4<f32>>;
  @group(0) @binding(3) var<storage, read> col: array<vec4<f32>>;
  @group(0) @binding(4) var<storage, read> scl: array<vec4<f32>>;
  @group(0) @binding(5) var<storage, read> qtn: array<vec4<f32>>;
  @group(0) @binding(6) var<storage, read> sh1: array<f32>;
  // ★ 一个缓冲装三样：每颗高斯 3 个 vec4（clip / ellipse / color），
  //   这样 project 只用 7 个 storage buffer（默认上限 8），不会爆 maxStorageBuffersPerShaderStage
  @group(0) @binding(7) var<storage, read_write> projOut: array<vec4<f32>>;


  @compute @workgroup_size(256)
  fn project(@builtin(global_invocation_id) gid: vec3<u32>) {
    let i = gid.x;
    if (i >= u.n) { return; }
    let c = pos[i].xyz;
    let clip = u.viewProj * vec4<f32>(c, 1.0);
    projOut[i * 3u] = clip;
    if (!(clip.w > 0.05)) { projOut[i * 3u + 1u] = vec4<f32>(0.0); projOut[i * 3u + 2u] = vec4<f32>(0.0); return; }

    // 颜色：DC + SH1（视角相关）
    let base = col[i];
    var rgb = base.rgb;
    if (SH_ON) {
      let dir = normalize(c - cam.eye.xyz);
      let SH_C1 = 0.4886025119029199;
      let so = i * 9u;
      let cr = SH_C1 * (-dir.y * sh1[so] + dir.z * sh1[so + 3u] - dir.x * sh1[so + 6u]);
      let cg = SH_C1 * (-dir.y * sh1[so + 1u] + dir.z * sh1[so + 4u] - dir.x * sh1[so + 7u]);
      let cb = SH_C1 * (-dir.y * sh1[so + 2u] + dir.z * sh1[so + 5u] - dir.x * sh1[so + 8u]);
      if (SH_APPLY) { rgb = clamp(base.rgb + vec3<f32>(cr, cg, cb), vec3<f32>(0.0), vec3<f32>(1.0)); }
    }
    projOut[i * 3u + 2u] = vec4<f32>(rgb, base.a);

    // Σ2D（EWA）
    let s3 = scl[i].xyz;
    let q = qtn[i];
    let depth = clip.w;
    let x = q.x; let y = q.y; let z = q.z; let w = q.w;
    let c0 = vec3<f32>(1.0 - 2.0 * (y * y + z * z), 2.0 * (x * y + w * z), 2.0 * (x * z - w * y));
    let c1 = vec3<f32>(2.0 * (x * y - w * z), 1.0 - 2.0 * (x * x + z * z), 2.0 * (y * z + w * x));
    let c2 = vec3<f32>(2.0 * (x * z + w * y), 2.0 * (y * z - w * x), 1.0 - 2.0 * (x * x + y * y));
    let s2 = s3 * s3;
    let S00 = c0.x * c0.x * s2.x + c1.x * c1.x * s2.y + c2.x * c2.x * s2.z;
    let S11 = c0.y * c0.y * s2.x + c1.y * c1.y * s2.y + c2.y * c2.y * s2.z;
    let S22 = c0.z * c0.z * s2.x + c1.z * c1.z * s2.y + c2.z * c2.z * s2.z;
    let S01 = c0.x * c0.y * s2.x + c1.x * c1.y * s2.y + c2.x * c2.y * s2.z;
    let S02 = c0.x * c0.z * s2.x + c1.x * c1.z * s2.y + c2.x * c2.z * s2.z;
    let S12 = c0.y * c0.z * s2.x + c1.y * c1.z * s2.y + c2.y * c2.z * s2.z;

    let k = cam.viewport.z / depth;
    let t0 = vec2<f32>(k * cam.right.x, k * cam.up.x);
    let t1 = vec2<f32>(k * cam.right.y, k * cam.up.y);
    let t2 = vec2<f32>(k * cam.right.z, k * cam.up.z);
    var a = S00 * t0.x * t0.x + S11 * t1.x * t1.x + S22 * t2.x * t2.x
          + 2.0 * S01 * t0.x * t1.x + 2.0 * S02 * t0.x * t2.x + 2.0 * S12 * t1.x * t2.x;
    var b = S00 * t0.x * t0.y + S11 * t1.x * t1.y + S22 * t2.x * t2.y
          + S01 * (t0.x * t1.y + t1.x * t0.y)
          + S02 * (t0.x * t2.y + t2.x * t0.y)
          + S12 * (t1.x * t2.y + t2.x * t1.y);
    var cc = S00 * t0.y * t0.y + S11 * t1.y * t1.y + S22 * t2.y * t2.y
          + 2.0 * S01 * t0.y * t1.y + 2.0 * S02 * t0.y * t2.y + 2.0 * S12 * t1.y * t2.y;

    let mid = 0.5 * (a + cc);
    let diff = 0.5 * (a - cc);
    let rad = sqrt(max(0.0, diff * diff + b * b));
    let filt = select(0.0, FILTER, AA_ON);
    var r1 = SIGMUL * sqrt(max(0.0, mid + rad) + filt);
    var r2 = SIGMUL * sqrt(max(0.0, mid - rad) + filt);
    var theta = 0.5 * atan2(2.0 * b, a - cc);

    if (!EWA_ON) {
      let rr = max(max(s3.x, s3.y), s3.z) * k * 2.0;
      r1 = rr; r2 = rr * 0.62; theta = f32(i % 628u) * 0.01;
    }

    let maxR = max(r1, r2);
    var visible = true;
    if (AA_ON) {
      if (maxR < 0.3) { visible = false; }
      else if (maxR < MINR) { let kk = MINR / maxR; r1 = r1 * kk; r2 = r2 * kk; }
    } else if (maxR < 0.5) { visible = false; }
    if (base.a <= 0.0) { visible = false; }

    if (!visible) {
      projOut[i * 3u + 1u] = vec4<f32>(0.0); // r1 = 0 ⇒ 顶点阶段直接丢弃
      return;
    }
    let clampK = min(1.0, MAXR / max(r1, r2));
    projOut[i * 3u + 1u] = vec4<f32>(r1 * clampK, r2 * clampK, cos(theta), sin(theta));
  }
`;

/** 把选项注入 project compute 着色器 */
export function buildProjectShader(o: RenderShaderOptions): string {
  return WGSL_PROJECT
    .replace('__EWA__', o.ewa ? 'true' : 'false')
    .replace('__SIGMUL__', o.sigmaMul.toFixed(3))
    .replace('__MAXR__', o.maxPx.toFixed(2))
    .replace('__AA__', o.antialias ? 'true' : 'false')
    .replace('__FILTER__', o.filterPx2.toFixed(3))
    .replace('__MINR__', o.minPx.toFixed(2))
    .replace('__SHON__', o.sh ? 'true' : 'false')
    .replace('__SHAPPLY__', (o.shApply ?? o.sh) ? 'true' : 'false');
}

export interface RenderShaderOptions {
  ewa: boolean;
  sigmaMul: number;
  maxPx: number;
  antialias: boolean;
  filterPx2: number;
  minPx: number;
  sh: boolean;
  /** 仅诊断：SH 计算但不应用（隔离数学 vs 管线） */
  shApply?: boolean;
  /** 仅诊断：把 |sh1| 当颜色输出 */
  shDebug?: boolean;
  /** 0=关闭；1=计算但不应用（诊断）；2=正常使用 */
  shMode?: number;
}

/** 把选项注入渲染着色器（纯函数，可单测） */
export function buildRenderShader(o: RenderShaderOptions): string {
  return WGSL_RENDER_TEMPLATE
    .replace('__EWA__', o.ewa ? 'true' : 'false')
    .replace('__SIGMUL__', o.sigmaMul.toFixed(3))
    .replace('__MAXR__', o.maxPx.toFixed(2))
    .replace('__AA__', o.antialias ? 'true' : 'false')
    .replace('__FILTER__', o.filterPx2.toFixed(3))
    .replace('__MINR__', o.minPx.toFixed(2))
    .replace('__SHON__', o.sh ? 'true' : 'false')
    .replace('__SHAPPLY__', (o.shApply ?? o.sh) ? 'true' : 'false')
    .replace('__SHDBG__', o.shDebug ? 'true' : 'false');
}
