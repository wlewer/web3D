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
  const BINS: u32 = __BINS__u; // 深度桶数（由渲染选项注入，默认 16384）
  const SEQ_SCATTER: bool = __SEQSCAT__;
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
      keys[i] = BINS - 1u;
      atomicAdd(&hist[BINS - 1u], 1u);
      return;
    }
    let ndc = clamp(clip.z / clip.w, -1.0, 1.0);
    let d = ndc * 0.5 + 0.5;
    var k = u32(clamp((1.0 - d) * (f32(BINS) - 1.0), 0.0, f32(BINS) - 1.0));
    if (k >= BINS) { k = BINS - 1u; }
    keys[i] = k;
    atomicAdd(&hist[k], 1u);
  }

  // 并行前缀和：256 线程 × 每线程 BINS/256 个桶（两阶段扫描），
  // 避免"单线程遍历 16384 桶"成为帧内热点（实测曾占 8.4ms）
  var<workgroup> partial: array<u32, 256>;

  @compute @workgroup_size(256)
  fn prefix(@builtin(local_invocation_id) lid: vec3<u32>) {
    let tid = lid.x;
    let CHUNK: u32 = BINS / 256u;
    var localSum = 0u;
    for (var i = 0u; i < CHUNK; i = i + 1u) {
      localSum = localSum + atomicLoad(&hist[tid * CHUNK + i]);
    }
    partial[tid] = localSum;
    workgroupBarrier();
    if (tid == 0u) {
      var acc = 0u;
      for (var i = 0u; i < 256u; i = i + 1u) {
        let v = partial[i];
        partial[i] = acc;
        acc = acc + v;
      }
    }
    workgroupBarrier();
    var run = partial[tid];
    for (var i = 0u; i < CHUNK; i = i + 1u) {
      let bidx = tid * CHUNK + i;
      let c = atomicLoad(&hist[bidx]);
      atomicStore(&hist[bidx], run);
      run = run + c;
    }
  }

  @compute @workgroup_size(256)
  fn scatter(@builtin(global_invocation_id) gid: vec3<u32>) {
    let i = gid.x;
    if (i >= u.n) { return; }
    // 诊断模式：顺序写（不做原子、不随机跳转）⇒ 用于区分"原子竞争"与"随机写内存"
    if (SEQ_SCATTER) {
      order[i] = i;
      return;
    }
    var k = keys[i];
    if (k >= BINS) { k = BINS - 1u; }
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
  const AC: f32 = __AC__; // 截断能量补偿（与 project 保持一致）
  const SOFT_EDGE: bool = __SOFTEDGE__;

  struct Uni { viewProj: mat4x4<f32>, n: u32, pad0: u32, pad1: u32, pad2: u32 };
  struct Cam { right: vec4<f32>, up: vec4<f32>, fwd: vec4<f32>, viewport: vec4<f32>, eye: vec4<f32> };
  @group(0) @binding(0) var<uniform> u: Uni;
  @group(0) @binding(1) var<uniform> cam: Cam;
  @group(0) @binding(4) var<storage, read> order: array<u32>;
  @group(0) @binding(8) var<storage, read> projOut: array<vec4<f32>>; // 每颗 3 个 vec4：clip / ellipse / color
  @group(0) @binding(9) var<storage, read> fadeArr: array<f32>;        // 每颗的淡入系数（0..1）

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
    let c0 = projOut[e + 2u];
    out.color = vec4<f32>(c0.rgb, c0.a * fadeArr[idx]);
    out.uv = vec2<f32>(0.0);

    // 三角带（triangle-strip）只需 4 个顶点/颗：(-1,-1) (1,-1) (-1,1) (1,1)
    var off = array<vec2<f32>, 4>(
      vec2<f32>(-2.0, -2.0), vec2<f32>(2.0, -2.0), vec2<f32>(-2.0, 2.0), vec2<f32>(2.0, 2.0)
    );
    let o = off[min(vi, 3u)];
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
    // 边缘软化：把"到 rr=1 的硬截断"改成最后 12% 的平滑过渡，减少硬切边造成的锯齿/颗粒
    // WGSL 没有三元运算符：用 select(false值, true值, 条件)
    let edgeFade = select(1.0, 1.0 - smoothstep(0.88, 1.0, rr), SOFT_EDGE);
    // 截断补偿：四边形只到 Tσ，边缘权重 exp(-T²/2) 不等于 0，乘 AC 让总能量≈完整高斯
    let a = in.color.a * exp(-0.5 * SIGMUL * SIGMUL * rr) * AC * edgeFade;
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
  const AC: f32 = __AC__; // 截断能量补偿：1/(1-exp(-T²/2))
  const SHSTRIDE: u32 = __SHSTRIDE__u; // 每颗 SH 系数个数（9 或 24）
  const AA_ON: bool = __AA__;
  const FILTER: f32 = __FILTER__;
  const MINR: f32 = __MINR__;
  const SH_ON: bool = __SHON__;
  const SH_APPLY: bool = __SHAPPLY__;
  const FUSE_KEY: bool = __FUSEKEY__;
  const BINS: u32 = __BINS__u; // project 内做 keygen 需要用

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
  @group(0) @binding(10) var<storage, read_write> keys: array<u32>;
  @group(0) @binding(11) var<storage, read_write> hist: array<atomic<u32>>;


  @compute @workgroup_size(256)
  fn project(@builtin(global_invocation_id) gid: vec3<u32>) {
    let i = gid.x;
    if (i >= u.n) { return; }
    let c = pos[i].xyz;
    let clip = u.viewProj * vec4<f32>(c, 1.0);
    projOut[i * 3u] = clip;
    // 可选：与投影同一次遍历算深度键（?fuse=0 关闭，退回独立 keygen）
    if (FUSE_KEY) {
    if (clip.w > 0.0) {
      let ndc = clamp(clip.z / clip.w, -1.0, 1.0);
      var kk = u32(clamp((1.0 - (ndc * 0.5 + 0.5)) * (f32(BINS) - 1.0), 0.0, f32(BINS) - 1.0));
      if (kk >= BINS) { kk = BINS - 1u; }
      keys[i] = kk;
      atomicAdd(&hist[kk], 1u);
    } else {
      keys[i] = 16383u;
      atomicAdd(&hist[16383u], 1u);
    }
    }
    if (!(clip.w > 0.05)) { projOut[i * 3u + 1u] = vec4<f32>(0.0); projOut[i * 3u + 2u] = vec4<f32>(0.0); return; }

    // 颜色：DC + SH1（视角相关）
    let base = col[i];
    var rgb = base.rgb;
    if (SH_ON) {
      let dir = normalize(c - cam.eye.xyz);
      let SH_C1 = 0.4886025119029199;
      // 8 个系数按"系数优先"存放：[c1R,c1G,c1B, c2R..c2B, … c8R..c8B]
      let so = i * SHSTRIDE;
      let C2A = 1.0925484305920792;
      let C2B = 0.31539156525252005;
      let C2C = 0.5462742152960396;
      let yy = dir.y; let zz = dir.z; let xx = dir.x;
      let cr = SH_C1 * (-yy * sh1[so] + zz * sh1[so + 3u] - xx * sh1[so + 6u])
             + C2A * xx * yy * sh1[so + 9u]
             - C2A * yy * zz * sh1[so + 12u]
             + C2B * (3.0 * zz * zz - 1.0) * sh1[so + 15u]
             - C2A * xx * zz * sh1[so + 18u]
             + C2C * (xx * xx - yy * yy) * sh1[so + 21u];
      let cg = SH_C1 * (-yy * sh1[so + 1u] + zz * sh1[so + 4u] - xx * sh1[so + 7u])
             + C2A * xx * yy * sh1[so + 10u]
             - C2A * yy * zz * sh1[so + 13u]
             + C2B * (3.0 * zz * zz - 1.0) * sh1[so + 16u]
             - C2A * xx * zz * sh1[so + 19u]
             + C2C * (xx * xx - yy * yy) * sh1[so + 22u];
      let cb = SH_C1 * (-yy * sh1[so + 2u] + zz * sh1[so + 5u] - xx * sh1[so + 8u])
             + C2A * xx * yy * sh1[so + 11u]
             - C2A * yy * zz * sh1[so + 14u]
             + C2B * (3.0 * zz * zz - 1.0) * sh1[so + 17u]
             - C2A * xx * zz * sh1[so + 20u]
             + C2C * (xx * xx - yy * yy) * sh1[so + 23u];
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
    // ★ 超大 splat 剔除：原始半径远超上限通常意味着相机贴进了几何内部，
    //   这类 splat clamp 之后仍会产生巨量填充（实测会让远距视角掉到 1fps）
    if (max(r1, r2) > MAXR * 8.0) {
      projOut[i * 3u + 1u] = vec4<f32>(0.0);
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
    .replace('__SHAPPLY__', (o.shApply ?? o.sh) ? 'true' : 'false')
    .replace('__AC__', (o.alphaComp ?? 1).toFixed(6))
    .replace('__FUSEKEY__', (o.fuseKey ?? true) ? 'true' : 'false')
    .replace('__BINS__', String(o.bins ?? 16384))
    .replace('__SEQSCAT__', o.seqScatter ? 'true' : 'false')
    .replace('__SHSTRIDE__', String(o.shCoeffs ?? 9));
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
  /** 截断能量补偿因子（由 trunc 半径自动推出） */
  alphaComp?: number;
  /** 每颗 SH 系数个数（9=SH1, 24=SH1+SH2），默认 9 */
  shCoeffs?: number;
  /** 是否把 keygen 合并进 project（默认 true） */
  fuseKey?: boolean;
  /** 诊断：scatter 顺序写（不做原子），用于瓶颈判定 */
  seqScatter?: boolean;
  /** 深度桶数（越大同深度并列越少，排序越稳） */
  bins?: number;
  /** 静止画面冻结排序（相机/内容不变时跳过 proj+sort） */
  staticSkip?: boolean;
  /** ACES 色调映射（对齐产品 viewer26 的 tonemapping=aces） */
  tonemap?: boolean;
  /** 色调映射前的曝光倍数 */
  exposure?: number;
  /** 暗角强度（对齐产品 0.15） */
  vignette?: number;
  /** Bloom 强度（对齐产品 0.2） */
  bloom?: number;
  /** present pass 输出锐化强度（0 关闭；DRS 放大时建议 0.2~0.5） */
  sharpen?: number;
  /** 离屏渲染目标相对画布的缩放（DRS） */
  renderScale?: number;
  /** present pass 是否做 sRGB 编码（默认 false，与产品基线一致） */
  encodeSrgb?: boolean;
  /** 片元 alpha 用 256 级 LUT 采样（默认开，省 exp()） */
  lut?: boolean;
  /** 片元边缘软化（默认开） */
  softEdge?: boolean;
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
    .replace('__SHDBG__', o.shDebug ? 'true' : 'false')
    .replace('__AC__', (o.alphaComp ?? 1).toFixed(6))
    .replace('__SOFTEDGE__', (o.softEdge ?? true) ? 'true' : 'false');
}


/**
 * 输出色彩管线（sRGB 编码）
 * ---------------------------------------------------------------------------
 * 为什么需要：3DGS 的 alpha 混合发生在**线性域**，而 canvas（bgra8unorm）被浏览器按 sRGB 解释。
 * 直接把线性值写进 canvas ⇒ 整体偏暗/偏色（实测与产品基线 Spark 的一致性只有 PSNR 15.5dB）。
 * 正确做法：场景先混合到离屏纹理（线性），再由本 pass 做 sRGB 传递函数编码后输出。
 */
export const WGSL_PRESENT_TEMPLATE = /* wgsl */ `
  @group(0) @binding(0) var src: texture_2d<f32>;
  @group(0) @binding(1) var samp: sampler;

  struct VOut { @builtin(position) pos: vec4<f32>, @location(0) uv: vec2<f32> };

  @vertex
  fn vs(@builtin(vertex_index) vi: u32) -> VOut {
    // 全屏三角形
    var p = array<vec2<f32>, 3>(vec2<f32>(-1.0, -1.0), vec2<f32>(3.0, -1.0), vec2<f32>(-1.0, 3.0));
    var out: VOut;
    out.pos = vec4<f32>(p[vi], 0.0, 1.0);
    out.uv = vec2<f32>((p[vi].x + 1.0) * 0.5, 1.0 - (p[vi].y + 1.0) * 0.5);
    return out;
  }

  /** 线性 → sRGB（精确传递函数） */
  fn srgb(c: vec3<f32>) -> vec3<f32> {
    let lo = c * 12.92;
    let hi = 1.055 * pow(max(c, vec3<f32>(0.0)), vec3<f32>(1.0 / 2.4)) - 0.055;
    return select(hi, lo, c <= vec3<f32>(0.0031308));
  }

  const SHARPEN: f32 = __SHARPEN__;   // 0 = 关闭；建议 0.2~0.5（DRS 放大时改善锐度）
  const ENC_SRGB: bool = __SRGB__;    // 是否做 sRGB 编码（产品基线 Spark 不做，默认 false）
  const TM_ACES: bool = __TONEMAP__;   // 是否做 ACES 色调映射（产品 viewer26 settings.json: tonemapping=aces）
  const TM_EXPOSURE: f32 = __EXPOSURE__;
  const VIG_INTENSITY: f32 = __VIG__;   // 暗角强度（产品 0.15）
  const VIG_INNER: f32 = __VIGIN__;     // 内半径（产品 0.3）
  const VIG_OUTER: f32 = __VIGOUT__;    // 外半径（产品 0.75）
  const BLOOM_INTENSITY: f32 = __BLOOM__; // Bloom 强度（产品 0.2，近似实现）

  /** ACES Filmic 近似（Narkowicz 拟合），与 PlayCanvas 常用实现同族 */
  fn acesFilm(x: vec3<f32>) -> vec3<f32> {
    let a = 2.51; let b = 0.03; let c = 2.43; let d = 0.59; let e = 0.14;
    return clamp((x * (a * x + b)) / (x * (c * x + d) + e), vec3<f32>(0.0), vec3<f32>(1.0));
  }

  @fragment
  fn fs(in: VOut) -> @location(0) vec4<f32> {
    var c = textureSample(src, samp, in.uv).rgb;
    if (SHARPEN > 0.0) {
      // 5 抽样锐化（中心 + 上下左右），纹理空间 1 像素偏移
      let d = __TEXEL__; // 单个纹理像素的 uv 步长
      let up = textureSample(src, samp, in.uv + vec2<f32>(0.0, -d.y)).rgb;
      let dn = textureSample(src, samp, in.uv + vec2<f32>(0.0,  d.y)).rgb;
      let lf = textureSample(src, samp, in.uv + vec2<f32>(-d.x, 0.0)).rgb;
      let rt = textureSample(src, samp, in.uv + vec2<f32>( d.x, 0.0)).rgb;
      let blur = (up + dn + lf + rt) * 0.25;
      c = c + (c - blur) * SHARPEN;
      c = clamp(c, vec3<f32>(0.0), vec3<f32>(1.0));
    }
    // Bloom（近似）：宽邻域 4 抽样求亮部低频（实测 12 抽样无画质收益，故保留低成本版）
    if (BLOOM_INTENSITY > 0.0) {
      var acc = vec3<f32>(0.0);
      let dd = __TEXEL__ * 6.0;
      acc = acc + textureSample(src, samp, in.uv + vec2<f32>( dd.x, 0.0)).rgb;
      acc = acc + textureSample(src, samp, in.uv + vec2<f32>(-dd.x, 0.0)).rgb;
      acc = acc + textureSample(src, samp, in.uv + vec2<f32>(0.0,  dd.y)).rgb;
      acc = acc + textureSample(src, samp, in.uv + vec2<f32>(0.0, -dd.y)).rgb;
      var glow = (acc * 0.25);
      glow = max(glow - vec3<f32>(0.55), vec3<f32>(0.0));
      c = c + glow * BLOOM_INTENSITY;
    }
    // 暗角：按到画面中心的归一化半径做平滑衰减
    if (VIG_INTENSITY > 0.0) {
      let d2 = (in.uv - vec2<f32>(0.5)) * 2.0;
      let r = length(d2);
      let t = smoothstep(VIG_INNER, VIG_OUTER, r);
      c = c * (1.0 - VIG_INTENSITY * t);
    }
    if (TM_ACES) { c = acesFilm(c * TM_EXPOSURE); }
    if (ENC_SRGB) { c = srgb(c); }
    return vec4<f32>(c, 1.0);
  }
`;


/** 生成 present 着色器（锐化强度 + 是否 sRGB 编码 + 纹理像素步长） */
export function buildPresentShader(opts: { sharpen?: number; encodeSrgb?: boolean; texel?: [number, number]; tonemap?: boolean; exposure?: number; vignette?: number; bloom?: number }): string {
  const [tw, th] = opts.texel ?? [1 / 1000, 1 / 1000];
  return WGSL_PRESENT_TEMPLATE
    .replace('__SHARPEN__', (opts.sharpen ?? 0).toFixed(3))
    .replace('__SRGB__', opts.encodeSrgb ? 'true' : 'false')
    .replace('__TONEMAP__', opts.tonemap ? 'true' : 'false')
    .replace('__EXPOSURE__', (opts.exposure ?? 1).toFixed(3))
    .replace('__VIG__', (opts.vignette ?? 0).toFixed(3))
    .replace('__VIGIN__', '0.300')
    .replace('__VIGOUT__', '0.750')
    .replace('__BLOOM__', (opts.bloom ?? 0).toFixed(3))
    .replaceAll('__TEXEL__', `vec2<f32>(${tw.toFixed(6)}, ${th.toFixed(6)})`);
}


/**
 * Tile Binning（tile-based 光栅化的第一步）
 * ---------------------------------------------------------------------------
 * 把每颗可见高斯按其屏幕 AABB 落到 16×16 的 tile 上，累计"每 tile 的高斯数"。
 * 目的：量化"按 tile 收集 + 前到后合成 + α 早退"能把每像素混合次数压到多少。
 */
export const WGSL_TILEBIN = /* wgsl */ `
  struct Uni2 { w: u32, h: u32, tile: u32, tilesX: u32 };
  struct Uni { viewProj: mat4x4<f32>, n: u32, pad0: u32, pad1: u32, pad2: u32 };

  @group(0) @binding(0) var<uniform> u2: Uni2;
  @group(0) @binding(1) var<uniform> uni: Uni;
  @group(0) @binding(2) var<storage, read> projOut: array<vec4<f32>>;
  @group(0) @binding(3) var<storage, read_write> counts: array<atomic<u32>>;

  @compute @workgroup_size(256)
  fn tilebin(@builtin(global_invocation_id) gid: vec3<u32>) {
    let i = gid.x;
    if (i >= uni.n) { return; }
    let e = i * 3u;
    let clip = projOut[e];
    let ell = projOut[e + 1u];
    if (ell.x <= 0.0 || clip.w <= 0.0) { return; }

    let ndc = clip.xy / clip.w;
    let W = f32(u2.w);
    let H = f32(u2.h);
    let cx = (ndc.x * 0.5 + 0.5) * W;
    let cy = (1.0 - (ndc.y * 0.5 + 0.5)) * H;
    // 保守半径：椭圆两轴取大者（ell.x/ell.y 已是像素半轴）
    let r = max(ell.x, ell.y);

    let t = f32(u2.tile);
    let maxTx = u2.tilesX;
    let maxTy = u32(ceil(H / t));
    let tx0 = u32(clamp(floor((cx - r) / t), 0.0, f32(maxTx) - 1.0));
    let tx1 = u32(clamp(floor((cx + r) / t), 0.0, f32(maxTx) - 1.0));
    let ty0 = u32(clamp(floor((cy - r) / t), 0.0, f32(maxTy) - 1.0));
    let ty1 = u32(clamp(floor((cy + r) / t), 0.0, f32(maxTy) - 1.0));

    for (var ty = ty0; ty <= ty1; ty = ty + 1u) {
      for (var tx = tx0; tx <= tx1; tx = tx + 1u) {
        atomicAdd(&counts[ty * maxTx + tx], 1u);
      }
    }
  }
`;


/**
 * Tile 列表构建（tile-based 光栅化第二步）
 * ---------------------------------------------------------------------------
 * count：每颗高斯按其屏幕 AABB 累加 tile 计数（与 TILEBIN 相同，独立出来便于单独计时）
 * prefix：单工作组内做两遍扫描，把 counts 变成每 tile 的**起始偏移**
 * fill：再次遍历高斯，按 tile 依次占用槽位写入索引；超出 CAP 的记 overflow（用于评估容量）
 */
export const WGSL_TILELIST = /* wgsl */ `
  struct Uni3 { w: u32, h: u32, tile: u32, tilesX: u32, tiles: u32, cap: u32, n: u32, maxPairs: u32 };
  struct Uni { viewProj: mat4x4<f32>, n: u32, pad0: u32, pad1: u32, pad2: u32 };

  @group(0) @binding(0) var<uniform> u3: Uni3;
  @group(0) @binding(1) var<uniform> uni: Uni;
  @group(0) @binding(2) var<storage, read> projOut: array<vec4<f32>>;
  @group(0) @binding(3) var<storage, read_write> counts: array<atomic<u32>>;
  @group(0) @binding(4) var<storage, read_write> cursor: array<atomic<u32>>;
  @group(0) @binding(5) var<storage, read_write> list: array<u32>;
  @group(0) @binding(6) var<storage, read_write> overflow: array<atomic<u32>>;
  @group(0) @binding(7) var<storage, read_write> head: array<atomic<u32>>;
  @group(0) @binding(8) var<storage, read_write> next: array<u32>;
  @group(0) @binding(9) var<storage, read_write> idxOf: array<u32>;

  /** 计算某颗高斯的 tile 范围 */
  fn tileRange(i: u32) -> vec4<u32> {
    let e = i * 3u;
    let clip = projOut[e];
    let ell = projOut[e + 1u];
    if (ell.x <= 0.0 || clip.w <= 0.0) { return vec4<u32>(1u, 0u, 1u, 0u); } // 空区间
    let ndc = clip.xy / clip.w;
    let W = f32(u3.w);
    let H = f32(u3.h);
    let cx = (ndc.x * 0.5 + 0.5) * W;
    let cy = (1.0 - (ndc.y * 0.5 + 0.5)) * H;
    let r = max(ell.x, ell.y);
    let t = f32(u3.tile);
    let maxTx = u3.tilesX;
    let maxTy = u32(ceil(H / t));
    let tx0 = u32(clamp(floor((cx - r) / t), 0.0, f32(maxTx) - 1.0));
    let tx1 = u32(clamp(floor((cx + r) / t), 0.0, f32(maxTx) - 1.0));
    let ty0 = u32(clamp(floor((cy - r) / t), 0.0, f32(maxTy) - 1.0));
    let ty1 = u32(clamp(floor((cy + r) / t), 0.0, f32(maxTy) - 1.0));
    return vec4<u32>(tx0, ty0, tx1, ty1);
  }

  @compute @workgroup_size(256)
  fn tile_count(@builtin(global_invocation_id) gid: vec3<u32>) {
    let i = gid.x;
    if (i >= u3.n) { return; }
    let r = tileRange(i);
    for (var ty = r.y; ty <= r.w; ty = ty + 1u) {
      for (var tx = r.x; tx <= r.z; tx = tx + 1u) {
        atomicAdd(&counts[ty * u3.tilesX + tx], 1u);
      }
    }
  }

  /**
   * counts → 每 tile 起始偏移（exclusive scan）。
   * 原型阶段用单线程串行（4992 个 tile 约数十微秒）；生产版应改为按索引次序的两级扫描。
   */
  @compute @workgroup_size(1)
  fn tile_prefix() {
    var acc = 0u;
    for (var t = 0u; t < u3.tiles; t = t + 1u) {
      let c = atomicLoad(&counts[t]);
      atomicStore(&counts[t], acc);
      acc = acc + c;
    }
    atomicStore(&overflow[1], acc); // 总 pairs（紧凑列表长度）
  }

  /**
   * 紧凑布局填充：counts（已变成每 tile 起始偏移）作为游标，直接写进**单一连续列表**。
   * 相比"每 tile 固定容量"，内存只需 总 pairs × 4B，且无需清零大缓冲。
   */
  /**
   * 单趟链表（修正设计）：head[t] 指向该 tile 的链表头，next[e] 指向下一条。
   * 每颗 splat 预留 MAXT 个槽（e = i*MAXT + k），因此**不需要全局分配器**、也不需要 count/prefix 两趟。
   * 覆盖 tile 数超过 MAXT 的（超大高斯）记溢出，用于评估容量是否够。
   */
  @compute @workgroup_size(256)
  fn tile_link(@builtin(global_invocation_id) gid: vec3<u32>) {
    let i = gid.x;
    if (i >= u3.n) { return; }
    let r = tileRange(i);
    let tw = r.z - r.x + 1u;
    let th = r.w - r.y + 1u;
    let total = tw * th;
    if (tw == 0u || th == 0u) { return; }
    // 有界循环：最多写 cap 个 tile（避免超大高斯的原子风暴）
    let cnt = min(total, u3.cap);
    for (var j = 0u; j < cnt; j = j + 1u) {
      let tx = r.x + (j % tw);
      let ty = r.y + (j / tw);
      let t = ty * u3.tilesX + tx;
      let e = i * u3.cap + j;
      next[e] = atomicExchange(&head[t], e);
      idxOf[e] = i;
    }
    if (total > cnt) { atomicAdd(&overflow[0], total - cnt); }
  }

  @compute @workgroup_size(256)
  fn tile_fill_compact(@builtin(global_invocation_id) gid: vec3<u32>) {
    let i = gid.x;
    if (i >= u3.n) { return; }
    let r = tileRange(i);
    for (var ty = r.y; ty <= r.w; ty = ty + 1u) {
      for (var tx = r.x; tx <= r.z; tx = tx + 1u) {
        let t = ty * u3.tilesX + tx;
        let slot = atomicAdd(&counts[t], 1u);
        if (slot < u3.maxPairs) {
          list[slot] = i;
        } else {
          atomicAdd(&overflow[0], 1u);
        }
      }
    }
  }

  @compute @workgroup_size(256)
  fn tile_fill(@builtin(global_invocation_id) gid: vec3<u32>) {
    let i = gid.x;
    if (i >= u3.n) { return; }
    let r = tileRange(i);
    for (var ty = r.y; ty <= r.w; ty = ty + 1u) {
      for (var tx = r.x; tx <= r.z; tx = tx + 1u) {
        let t = ty * u3.tilesX + tx;
        let k = atomicAdd(&cursor[t], 1u);
        if (k < u3.cap) {
          let start = atomicLoad(&counts[t]);
          list[t * u3.cap + k] = i;
          _ = start;
        } else {
          atomicAdd(&overflow[0], 1u);
        }
      }
    }
  }
`;
