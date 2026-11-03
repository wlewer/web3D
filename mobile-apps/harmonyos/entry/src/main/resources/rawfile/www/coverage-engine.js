/*
 * coverage-engine.js — 拍摄指引核心算法（M1 / v3 严谨对齐后端）
 *
 * ⚠️ 阈值与算法唯一权威 = 后端 backend/app/api/v1/media.py（前端除复用外不得另立标准）
 *   blurThreshold = 100     ← 对齐 cv2.Laplacian(gray, CV_64F).var()（ksize=1 同核）
 *   ssimThreshold = 0.92    ← 对齐 skimage.metrics.structural_similarity（gaussian_weights, sigma=1.5, data_range=255）
 *   angleStepDeg  = 20      ← 绕一圈约 18 帧
 *   azBins/elBins          ← 方位/俯仰网格累计覆盖
 *
 * 严谨性：纯算法（laplacianVarOf / ssimGaussian）已在 tests/ 下用后端同款 cv2 + skimage
 *   做逐像素数值对照验证（tests/ssim_reference.py + coverage-engine.test.cjs）：
 *   Laplacian 与 cv2 零误差，SSIM 与 skimage 偏差 <0.02 → 前端实时判定与后端最终验收同一把尺子。
 *
 * 兼容性：浏览器挂 window.CoverageEngine；Node 通过 module.exports 暴露纯函数以便单测。
 *   构造函数若无 document（Node 环境）则跳过画布创建，processGray(Float32Array) 可直接调用。
 *
 * 性能：ssimGaussian 走模块级 scratch 缓冲复用（零每帧分配），避免低端机 GC 抖动。
 */
(function (global) {
  'use strict';

  // ── 阈值常量（单一真源，来自 media.py；冻结防外部篡改）──
  var STD = Object.freeze({
    blurThreshold: 100,    // 拉普拉斯方差下限（清晰）
    ssimThreshold: 0.92,   // 相邻帧 SSIM 上限（>阈值=没位移→纯旋转死因，后端同款硬阈值）
    ssimSoft: 0.85,        // 软阈值：0.85~0.92 = 小幅位移（低纹理/对称物体常见），计入但权重降低
    ssimTooFast: 0.72,     // ★ 视觉剧变兜底（次信号）：相邻帧 SSIM < 0.72 ⇒ 内容大幅改变（物体出框/强模糊）。
                          //   ⚠️ 关键认知：SSIM 比较局部统计，对「平移不变」的纹理/无特征场景几乎不降——
                          //   实测全帧棋盘背景平移 90px 仍 SSIM≈0.95。故 SSIM 不能单独判定「移动过快」，
                          //   过快以陀螺仪角速度(gyroFastStep)为主，「移动与否」以陀螺仪(gyroStep)为主，
                          //   SSIM 仅作「内容出框/糊」的兜底与清晰度之外的质量参考。
    gyroStep: 8,           // ★ 主位移信号：帧间陀螺仪角差 > 8° 即确认相机发生视差位移。
                          //   覆盖 SSIM 平移不变失效场景（纹理墙/对称/无特征物体旋转时 SSIM 恒高）。
    gyroFastStep: 18,      // ★ 过快主判定：帧间角差 > 18°/帧(@5fps≈90°/s) ⇒ 相邻帧重叠骤降(<60%)、易运动模糊，
                          //   是 3DGS 重建劣化主因。此类帧不计覆盖分、弹「转太快」提示（与 gyroStep 解耦：
                          //   8°~18° 为健康绕拍节奏，给满分；>18° 过快；<8° 视差不足由 SSIM 兜底判定）。
    parallaxBlk: 24,       // ★ 视差检测块大小（px）：中心/左右边缘各取一块做模板匹配
    parallaxSearch: 12,    // ★ 块匹配搜索半径（px）：±12px 覆盖 @5fps 正常绕拍位移
    parallaxDivTh: 3,      // ★ 视差发散阈值（px）：|中心块位移 - 边缘块位移| < 该值 ⇒ 全画面等速扫过（原地转圈）。
                          //   原理：轨道绕拍时相机始终对准物体 → 中心块（物体）位移小、边缘块（背景）位移大，
                          //   发散度大；原地旋转（pan）全画面刚体扫过 → 各块位移一致 → 发散度≈0。
                          //   纯旋转无平移基线，SfM 无法三角化深度 —— 此类帧不计覆盖分（防止「覆盖度在涨
                          //   但素材全废」的误导）。
    parallaxConfTh: 400,   // ★ 匹配置信度阈值：块匹配最小 SSD > 该值视为低纹理/匹配不可靠 → 不做视差判定
                          //   （宁可漏拦不可错拦，与 lowTex 陀螺仪兜底策略一致）
    contentGoneTh: 2500,   // ★ 内容剧变兜底：SSIM 崩 且 三块匹配最小 SAD > 该值（144 采样点平均差>17，
                          //   在 ±12px 内找不到对应内容）⇒ 物体出框/整幅换景 → tooFast。
                          //   ⚠️ 不能单独用 ssim<0.72 判剧变：SSIM 位移敏感度随纹理对比度剧变——实测高对比
                          //   非周期纹理整幅仅平移 10px SSIM 即崩至 0.02（正常绕拍！），周期纹理平移 90px
                          //   仍 0.95。必须用块匹配 SAD 确认「内容真的找不到」才算剧变。
    gyroStillTh: 2,        // ★ 相机静止阈值（°/帧）：陀螺仪角差 < 该值 且 画面在变 ⇒ 「物体转/镜头未绕行」模式
    expJumpTh: 18,         // ★ 亮度突变阈值（0~255 亮度差）：相邻帧亮度跳变超此值 ⇒ 自动曝光抖动 / 跨光源，
                          //   会让特征点匹配失败。仅作提示与复盘项，不直接扣分。
    centerLapRatio: 0.5,   // ★ 中心纹理占比：整帧清晰但中心区拉普拉斯方差 < blurThreshold*该值 ⇒ 中心缺纹理
                          //   （物体未居中或正对纯色面），SfM 难以在物体上匹配特征。
    angleStepDeg: 20,      // 绕一圈约 18 帧
    azBins: 12,            // 方位 12 格（30°/格）
    elBins: 3              // 俯仰 3 格（-30/0/30）
  });

  var AW = 160, AH = 120;  // 分析分辨率（node 实测：拉普拉斯 0.545ms + 高斯 SSIM 6.55ms ≈ 7ms/帧）
  var N = AW * AH;

  // ───────────────────────── 纯算法（无 DOM 依赖，可 Node 单测） ─────────────────────────

  // 边界反射（近似 cv2 BORDER_REFLECT_101），用于拉普拉斯/高斯在边缘的正确取值
  function _clampX(x, w) { if (x < 0) return -x - 1 < 0 ? 0 : -x - 1; if (x >= w) { var r = 2 * (w - 1) - x; return r < 0 ? 0 : (r >= w ? w - 1 : r); } return x; }
  function _clampY(y, h) { if (y < 0) return -y - 1 < 0 ? 0 : -y - 1; if (y >= h) { var r = 2 * (h - 1) - y; return r < 0 ? 0 : (r >= h ? h - 1 : r); } return y; }

  /**
   * 拉普拉斯方差（对齐 cv2.Laplacian(gray, CV_64F).var()）。
   * 核 = [[0,1,0],[1,-4,1],[0,1,0]]，方差 = E(lap²) - E(lap)²（边界反射处理）。
   * @param {Float32Array|Float64Array} g 灰度图（0~255），长度 w*h
   */
  function laplacianVarOf(g, w, h) {
    var s = 0, s2 = 0, n = 0;
    for (var y = 0; y < h; y++) for (var x = 0; x < w; x++) {
      var up = g[_clampY(y - 1, h) * w + x];
      var dn = g[_clampY(y + 1, h) * w + x];
      var lf = g[y * w + _clampX(x - 1, w)];
      var rt = g[y * w + _clampX(x + 1, w)];
      var lap = 4 * g[y * w + x] - up - dn - lf - rt;
      s += lap; s2 += lap * lap; n++;
    }
    var mean = s / n;
    return (s2 / n) - mean * mean;
  }

  /**
   * 中心区拉普拉斯方差：仅统计图像中央 50%×50% 区域（物体通常应落在此处）。
   * 用于「中心缺纹理」检测：整帧清晰但中心方差远低于整帧 ⇒ 物体未居中或正对纯色面，
   * SfM 难以在物体上匹配特征点。
   */
  function centerLapVarOf(g, w, h) {
    var x0 = (w * 0.25) | 0, x1 = (w * 0.75) | 0;
    var y0 = (h * 0.25) | 0, y1 = (h * 0.75) | 0;
    var s = 0, s2 = 0, n = 0;
    for (var y = y0 + 1; y < y1 - 1; y++) for (var x = x0 + 1; x < x1 - 1; x++) {
      var p = y * w + x;
      var lap = 8 * g[p] - g[p - 1] - g[p + 1] - g[p - w] - g[p + w] - g[p - w - 1] - g[p - w + 1] - g[p + w - 1] - g[p + w + 1];
      s += lap; s2 += lap * lap; n++;
    }
    if (n < 2) return 0;
    var mean = s / n;
    return (s2 / n) - mean * mean;
  }

  /**
   * 块匹配位移（模板匹配）：在 prev 中搜索与 cur 块 (bx,by,bs×bs) 最匹配的位置（SAD 最小）。
   * 步长 2 采样（性能：144 采样点 × 625 候选 ≈ 9 万次运算/块）。同时返回块内方差（纹理量，
   * 方差过低 = 平坦区匹配无区分度 = 位移不可靠）。
   */
  function blockShiftOf(prev, cur, w, h, bx, by, bs, sr) {
    var s = 0, s2 = 0, n = 0, x, y, p;
    for (y = by; y < by + bs; y += 2) for (x = bx; x < bx + bs; x += 2) {
      p = y * w + x; var v = cur[p]; s += v; s2 += v * v; n++;
    }
    var mean = s / n, vari = s2 / n - mean * mean;
    var best = 1e15, bdx = 0, bdy = 0;
    var crow0 = by * w;
    for (var dy = -sr; dy <= sr; dy++) {
      var prow0 = (by + dy) * w;
      for (var dx = -sr; dx <= sr; dx++) {
        var sum = 0;
        for (y = 0; y < bs; y += 2) {
          // prev 行 = (by+dy+y)*w：prow0 已含 dy*w，此处不能再加（曾重复累加导致垂直匹配翻倍偏移）
          var prow = prow0 + y * w + bx, crow = crow0 + y * w + bx;
          for (x = 0; x < bs; x += 2) {
            var d = prev[prow + x + dx] - cur[crow + x];
            sum += d < 0 ? -d : d;
          }
        }
        if (sum < best) { best = sum; bdx = dx; bdy = dy; }
      }
    }
    return { dx: bdx, dy: bdy, sad: best, variance: vari };
  }

  /**
   * 平移视差检测：区分「轨道绕拍（有平移基线，SfM 可三角化）」与「原地转圈（纯旋转，无基线，
   * 重建必败）」。SSIM 与陀螺仪都无法区分两者——画面都在变、相机都在转；唯一可靠判据是
   * 视差的空间不一致性：
   *   · 轨道：相机对准物体 → 中心块（物体）位移小，左右边缘块（背景）位移大 → 发散度大
   *   · 原地转：全画面刚体扫过 → 三块位移一致 → 发散度 ≈ 0
   * 返回 { reliable, divergence, ... }；块内方差过低（低纹理/平坦）时 reliable=false
   * （匹配无区分度，宁可不判定也不误拦正常绕拍——与 lowTex 陀螺仪兜底策略一致）。
   */
  function parallaxOf(prev, cur, w, h) {
    var bs = STD.parallaxBlk, sr = STD.parallaxSearch;
    var cy = ((h - bs) / 2) | 0;
    var cx = ((w - bs) / 2) | 0, lx = sr, rx = w - bs - sr;
    if (rx <= lx) return null;
    var c = blockShiftOf(prev, cur, w, h, cx, cy, bs, sr);
    var l = blockShiftOf(prev, cur, w, h, lx, cy, bs, sr);
    var r = blockShiftOf(prev, cur, w, h, rx, cy, bs, sr);
    var confTh = STD.parallaxConfTh;
    if (c.variance < confTh || l.variance < confTh || r.variance < confTh) return { reliable: false };
    // 发散度同时取水平与垂直：方位绕行视差在水平向，俯仰绕拍（高/低机位环）视差在垂直向
    var divergence = Math.max(
      Math.abs(c.dx - l.dx), Math.abs(c.dx - r.dx),
      Math.abs(c.dy - l.dy), Math.abs(c.dy - r.dy)
    );
    return { reliable: true, divergence: divergence, c: c, l: l, r: r };
  }

  // ── 高斯核与缓冲复用（避免每帧分配 → 低端机 GC 抖动）──
  function _gaussKernel1D(sigma, radius) {
    var k = new Float64Array(radius * 2 + 1), s2 = sigma * sigma, sum = 0, i;
    for (i = -radius; i <= radius; i++) { var v = Math.exp(-(i * i) / (2 * s2)); k[i + radius] = v; sum += v; }
    for (i = 0; i < k.length; i++) k[i] /= sum;
    return k;
  }
  var _kern = null, _kernKey = '';
  function _cachedKernel(sigma, radius) {
    var key = sigma + ':' + radius;
    if (_kernKey !== key) { _kern = _gaussKernel1D(sigma, radius); _kernKey = key; }
    return _kern;
  }

  // scratch：tmp 供 blur 中转；i1/i2/i3 存 a²、b²、ab；o1~o5 存 5 次模糊结果
  var _sc = { n: 0, tmp: null, i1: null, i2: null, i3: null, o1: null, o2: null, o3: null, o4: null, o5: null };
  function _ensure(n) {
    if (_sc.n === n) return;
    _sc.n = n;
    ['tmp', 'i1', 'i2', 'i3', 'o1', 'o2', 'o3', 'o4', 'o5'].forEach(function (k) { _sc[k] = new Float64Array(n); });
  }

  // 可分离高斯模糊（边界反射），结果写入 out
  function _gaussBlurInto(g, w, h, k, radius, out, tmp) {
    var x, y, t, s;
    for (y = 0; y < h; y++) for (x = 0; x < w; x++) {
      s = 0;
      for (t = -radius; t <= radius; t++) s += g[y * w + _clampX(x + t, w)] * k[t + radius];
      tmp[y * w + x] = s;
    }
    for (y = 0; y < h; y++) for (x = 0; x < w; x++) {
      s = 0;
      for (t = -radius; t <= radius; t++) s += tmp[_clampY(y + t, h) * w + x] * k[t + radius];
      out[y * w + x] = s;
    }
    return out;
  }

  // 公开版（分配新数组，供外部/单测使用）；引擎内部走 ssimGaussian 的零分配路径
  function gaussBlur(g, w, h, sigma, radius) {
    var n = w * h;
    return _gaussBlurInto(g, w, h, _gaussKernel1D(sigma, radius), radius, new Float64Array(n), new Float64Array(n));
  }

  /**
   * 高斯窗 SSIM（对齐 skimage.metrics.structural_similarity 默认：
   *   gaussian_weights=True, sigma=1.5, data_range=255 → 逐像素公式后取全图均值）。
   * 后端用 scipy.ndimage.gaussian_filter(truncate=4.0) → 有效半径 ceil(4*1.5)=6。
   * c1=(0.01*255)², c2=(0.03*255)²。零每帧分配（复用 _sc 缓冲）。
   */
  function ssimGaussian(a, b, w, h) {
    var sigma = 1.5, radius = 6, n = w * h, i;
    _ensure(n);
    var k = _cachedKernel(sigma, radius), sc = _sc;
    for (i = 0; i < n; i++) { sc.i1[i] = a[i] * a[i]; sc.i2[i] = b[i] * b[i]; sc.i3[i] = a[i] * b[i]; }
    _gaussBlurInto(a, w, h, k, radius, sc.o1, sc.tmp);
    _gaussBlurInto(b, w, h, k, radius, sc.o2, sc.tmp);
    _gaussBlurInto(sc.i1, w, h, k, radius, sc.o3, sc.tmp);
    _gaussBlurInto(sc.i2, w, h, k, radius, sc.o4, sc.tmp);
    _gaussBlurInto(sc.i3, w, h, k, radius, sc.o5, sc.tmp);

    var C1 = (0.01 * 255) * (0.01 * 255), C2 = (0.03 * 255) * (0.03 * 255);
    var acc = 0;
    for (i = 0; i < n; i++) {
      var m1 = sc.o1[i], m2 = sc.o2[i];
      var sg1 = sc.o3[i] - m1 * m1, sg2 = sc.o4[i] - m2 * m2, sg12 = sc.o5[i] - m1 * m2;
      var numI = (2 * m1 * m2 + C1) * (2 * sg12 + C2);
      var denI = (m1 * m1 + m2 * m2 + C1) * (sg1 + sg2 + C2);
      acc += denI === 0 ? 1 : numI / denI;
    }
    return acc / n;
  }

  // ───────────────────────── 引擎（面向页面） ─────────────────────────

  function CoverageEngine() {
    this.std = STD;
    this.canAnalyze = false;
    if (typeof document !== 'undefined') {
      try {
        this.analyze = document.createElement('canvas');
        this.analyze.width = AW; this.analyze.height = AH;
        this.actx = this.analyze.getContext('2d', { willReadFrequently: true });
        this.canAnalyze = true;
      } catch (e) { this.canAnalyze = false; }
    }
    this.prevBuf = new Float32Array(N);            // 上一帧灰度（拷贝，勿与复用缓冲 this.gray 共用）
    this.hasPrev = false;
    // azSeen/elSeen = 走过的位置（原始陀螺仪，用于进度环）
    // azCovered/elCovered/cells = 有效覆盖（仅"清晰 且 有位移"的帧才记，对齐后端剔除规则）
    this.azSeen = new Uint8Array(STD.azBins);
    this.elSeen = new Uint8Array(STD.elBins);
    this.curAz = null; this.curEl = null;          // 当前所处格
    this.validFrames = 0;                          // 有效帧计数（清晰 且 有位移）
    this.azCovered = new Uint8Array(STD.azBins);
    this.elCovered = new Uint8Array(STD.elBins);
    this.cells = new Uint8Array(STD.azBins * STD.elBins);
    this.cellScore = new Float32Array(STD.azBins * STD.elBins); // 分级累计：满位移+1，软位移+0.4，≥1 即算覆盖
    this.path = [];                                // 走过格子序列（按访问顺序，供覆盖球轨迹线）
    this._lastPathCell = -1;
    this.lastAlpha = null;                         // 连续角度（度）
    this._azAccum = 0;                             // 累计转过的总角度（度）
    this._azDir = 0;                               // 当前绕行方向 1/-1
    this._osc = 0;                                 // 方向反复次数（防来回转）
    this._gyroMaxDelta = 0;                        // 距上次取帧的最大陀螺仪帧间角差（视觉融合用）
    this.stalling = false;                         // 是否来回晃（防停顿反向）
    this.last = { laplacian: 0, ssim: 1, moved: false, weakMoved: false, gyroMoved: false, sharp: true, lum: 128 };
    this.fillMode = false;                         // 只补这片模式
    this.fillTargets = null;                       // Uint8Array(azBins) 需要补的方位
    this.gray = null;
    this.lumEMA = null;                               // 亮度指数滑动均值（曝光突变基线）
    this.expJumpCount_ = 0;                           // 曝光/光线突变次数（复盘项）
    this.tooFastCount_ = 0;                           // 移动过快帧次数（复盘项）
    this.lowCenterCount_ = 0;                         // 中心缺纹理帧次数（复盘项）
    this.pureRotCount_ = 0;                           // 原地转圈帧次数（无平移视差，复盘项）
    this.turntableCount_ = 0;                         // 物体转/镜头未绕行帧次数（复盘项）                              // 复用灰度缓冲（零分配）
  }

  // 图像源 → 灰度 Float32Array（AW×AH）。src 也可直接是 Float32Array（Node 单测路径）
  CoverageEngine.prototype._toGray = function (src) {
    if (src instanceof Float32Array) return src;
    if (!this.canAnalyze) throw new Error('no DOM canvas for image source');
    this.actx.drawImage(src, 0, 0, AW, AH);
    var d = this.actx.getImageData(0, 0, AW, AH).data;
    var g = this.gray || (this.gray = new Float32Array(N));
    for (var i = 0, j = 0; i < d.length; i += 4, j++) g[j] = (d[i] + d[i + 1] + d[i + 2]) / 3;
    return g;
  };

  // 核心：处理一帧（灰度 Float32Array 或图像源），返回清晰度/位移/亮度
  CoverageEngine.prototype.processGray = function (gray) {
    var g = gray instanceof Float32Array ? gray : this._toGray(gray);
    var lum = 0;
    for (var p = 0; p < g.length; p++) lum += g[p];
    lum /= g.length;                                   // 每帧实算，避免隐式状态过期
    var lap = laplacianVarOf(g, AW, AH);
    var centerLap = centerLapVarOf(g, AW, AH);   // ★ 中心区纹理方差（物体应落于画面中央）
    var ssim = 1;
    if (this.hasPrev) ssim = ssimGaussian(this.prevBuf, g, AW, AH);
    // ── 位移 / 过快判定：陀螺仪为主、SSIM 兜底（2026-10-23 修正）──
    //   ⚠️ 关键：SSIM 比较局部统计，对「平移不变」的纹理/无特征场景几乎不降（实测全帧棋盘
    //   平移 90px 仍 SSIM≈0.95），单独用 SSIM 判「移动与否/过快」会失效——纹理墙、对称/无
    //   特征物体旋转时 SSIM 恒高却被判「静止」，导致绕拍全程 0 有效帧。
    //   ⇒ 以陀螺仪帧间角速度为主信号；SSIM 仅作「内容出框/强模糊」的兜底与清晰度参考。
    var gyroDelta = this._gyroMaxDelta;                       // 本帧间隔内陀螺仪最大角差
    var gyroMoved = gyroDelta > STD.gyroStep;                // 8°  确认视差位移
    var gyroFast  = gyroDelta > STD.gyroFastStep;            // 18° 过快（重叠骤降/易糊）
    var visualStill = ssim > STD.ssimThreshold;              // >0.92 视觉几乎无变化
    // 真实位移（融合）：陀螺仪确认移动 或 视觉看到变化（应对低纹理场景 SSIM 平移不变失效）
    var moved = gyroMoved || !visualStill;
    // 过快主判据：陀螺仪转太快。「内容剧变」（物体出框/整幅换景）在视差检测后用 SAD 兜底确认。
    //  ⚠️ 不能单独用 ssim<0.72 判剧变：SSIM 位移敏感度随纹理对比度剧烈变化——实测高对比
    //  非周期纹理整幅仅平移 10px SSIM 即崩至 0.02（正常绕拍！），而周期纹理平移 90px 仍 0.95。
    //  ⇒ 剧变 = SSIM 崩 且 块匹配在 ±12px 内找不到对应内容（最小 SAD 高）才成立。
    var tooFast = gyroFast;
    var trulyStill = visualStill && !gyroMoved;              // 视觉无变化且陀螺仪也没动 = 真静止
    // 弱位移：仅陀螺仪确认、视觉不变（低纹理/对称物体场景，靠陀螺仪兜底）→ 给半分防单帧虚高
    var weakMoved = moved && !tooFast && visualStill && gyroMoved;
    var fullMoved = moved && !tooFast && !weakMoved;
    // ★ 曝光/光线突变：与亮度滑动基线比，跳变超阈值记一次（自动曝光抖动 / 跨光源，特征匹配杀手）
    if (this.lumEMA == null) this.lumEMA = lum; else this.lumEMA = this.lumEMA * 0.85 + lum * 0.15;
    var expJump = Math.abs(lum - this.lumEMA) > STD.expJumpTh;
    // ★ 平移视差检测（2026-10-23 第三轮）：区分「轨道绕拍」与「原地转圈」——SSIM/陀螺仪都无法
    //   区分两者（画面都在变、相机都在转），但纯旋转无平移基线，SfM 无法三角化深度。
    //   仅在画面有变化(!visualStill)时计算（静止时无意义，省 CPU）；低纹理匹配不可靠→null 不拦截。
    var parallax = null, parallaxOk;   // parallaxOk: true=有视差 / false=确认无视差(原地转) / undefined=未判定
    if (this.hasPrev && !visualStill) {
      parallax = parallaxOf(this.prevBuf, g, AW, AH);
      if (parallax && parallax.reliable) {
        parallaxOk = parallax.divergence >= STD.parallaxDivTh;
        // 内容剧变兜底：SSIM 崩 且 块匹配找不到对应内容（最小 SAD 高）⇒ 物体出框/整幅换景 → tooFast
        if (!tooFast && ssim < STD.ssimTooFast &&
            Math.min(parallax.c.sad, parallax.l.sad, parallax.r.sad) > STD.contentGoneTh) tooFast = true;
      }
    }
    // 原地转圈：陀螺仪在转 + 确认全画面等速扫过（无视差）
    var pureRot = gyroMoved && parallaxOk === false;
    // 物体转/镜头未绕行：相机几乎没转 但 画面在变（方位分箱失义，无法归格）
    //   ⚠️ 必须有陀螺仪数据才能断言「相机静止」——无传感器时 _gyroMaxDelta 恒 0，
    //   否则画面一变就误标 turntable（无传感器用户全程被拦）。
    var turntable = this.hasOrientation() && !visualStill && gyroDelta < STD.gyroStillTh;
    this._gyroMaxDelta = 0;          // 取帧后清零，待下次 onOrientation 重新累计
    // ⚠️ g 可能是复用缓冲 this.gray（下帧会被原地覆写），必须拷贝到 prevBuf
    this.prevBuf.set(g); this.hasPrev = true;
    var sharp = lap >= STD.blurThreshold;
    var lowCenterTex = sharp && centerLap < STD.blurThreshold * STD.centerLapRatio; // ★ 整帧清但中心缺纹理
    if (tooFast) this.tooFastCount_++;
    if (expJump) this.expJumpCount_++;
    if (lowCenterTex) this.lowCenterCount_++;
    if (pureRot) this.pureRotCount_++;
    if (turntable) this.turntableCount_++;
    this.last = {
      laplacian: lap, centerLaplacian: centerLap, ssim: ssim,
      moved: moved,                // 供 UI「在移动」提示：融合后任一真实位移即算
      weakMoved: weakMoved,        // 弱位移（仅陀螺仪确认、视觉不变）
      fullMoved: fullMoved,        // 视觉或明显陀螺仪位移 → 满分
      tooFast: tooFast,            // ★ 移动过快提示（陀螺仪为主）
      expJump: expJump,            // ★ 光线突变提示
      lowCenterTex: lowCenterTex,  // ★ 中心缺纹理提示
      pureRot: pureRot,            // ★ 原地转圈（陀螺仪在转但无平移视差）
      turntable: turntable,        // ★ 物体转/镜头未绕行（相机静止但画面在变）
      parallaxDivergence: parallax && parallax.reliable ? +parallax.divergence.toFixed(1) : null,
      trulyStill: trulyStill,      // 真静止（提示"动一下"）
      visualStill: visualStill,    // 视觉几乎无变化（>ssimThreshold）
      gyroMoved: gyroMoved,        // 供融合提示：陀螺仪位移
      gyroDelta: gyroDelta,
      sharp: sharp, lum: lum
    };
    // 覆盖计分：清晰 且 有真实位移 且 非过快 且 有平移视差 → 计入
    //   - parallaxOk===false（确认全画面等速扫过）：无平移基线 SfM 必败，不计分
    //     ——纯旋转/平移扫背景都会重建失败，防「覆盖度在涨但素材全废」的误导
    //   - 物体转/镜头未绕行(turntable)：陀螺仪方位分箱失义，无法归格，不计分
    //   - 弱位移（仅陀螺仪确认、视觉不变）给半分，防低纹理场景单帧虚高
    //   - 视差未判定（低纹理/静止，parallaxOk===undefined）时不拦截：宁可漏拦不可错拦
    if (this.curAz != null && sharp && moved && !tooFast && !turntable && parallaxOk !== false) {
      var idx = this.curAz * STD.elBins + this.curEl;
      this.cellScore[idx] += weakMoved ? 0.5 : 1;
      if (this.cellScore[idx] >= 1) {
        this.azCovered[this.curAz] = 1;
        this.elCovered[this.curEl] = 1;
        this.cells[idx] = 1;
      }
      this.validFrames++;
    }
    return this.last;
  };
  // processFrame 与 processGray 等价（后者已兼容两种入参）
  CoverageEngine.prototype.processFrame = CoverageEngine.prototype.processGray;

  // 方向事件：累计角度覆盖 + 防停顿反向
  CoverageEngine.prototype.onOrientation = function (e) {
    if (e.alpha == null) return;
    if (this.lastAlpha != null) {
      var d = this._shortDelta(e.alpha, this.lastAlpha);
      this._azAccum += Math.abs(d);
      this._gyroMaxDelta = Math.max(this._gyroMaxDelta, Math.abs(d));   // 视觉融合：帧间角差累计
      if (Math.abs(d) > 0.5) {
        var dir = d > 0 ? 1 : -1;
        if (this._azDir === 0) this._azDir = dir;
        else if (dir !== this._azDir) { this._osc++; if (this._osc >= 3) this.stalling = true; }
        else { this._osc = 0; this.stalling = false; }
      }
    }
    this.lastAlpha = e.alpha;
    var az = Math.round((((e.alpha % 360) + 360) % 360) / (360 / STD.azBins)) % STD.azBins;
    var elRaw = Math.max(-30, Math.min(30, (e.beta || 0) - 45)); // 站立持机≈45° 归一到 0
    var el = Math.max(0, Math.min(STD.elBins - 1, Math.round((elRaw + 30) / (60 / (STD.elBins - 1)))));
    // ⚠️ 只记"走过的位置"；是否计入有效覆盖由 processGray 按帧质量决定
    //   （对齐后端：模糊帧/纯旋转帧会被剔除，前端不能把走过就当合格，否则击穿唯一 KPI）
    this.curAz = az; this.curEl = el;
    this.azSeen[az] = 1;
    this.elSeen[el] = 1;
    // 覆盖球轨迹线：记录走过格子序列（按格子变化去重，最多 36 格 + 重访）
    var cell = az * STD.elBins + el;
    if (cell !== this._lastPathCell) { this.path.push(cell); this._lastPathCell = cell; }
  };
  CoverageEngine.prototype._shortDelta = function (a, b) { return ((a - b + 540) % 360) - 180; };

  // ── 查询 ──
  // 有效覆盖（仅合格帧计入）
  CoverageEngine.prototype.azimuthCount = function () { var n = 0; for (var i = 0; i < STD.azBins; i++) n += this.azCovered[i]; return n; };
  CoverageEngine.prototype.elevationSpanned = function () { var n = 0; for (var i = 0; i < STD.elBins; i++) n += this.elCovered[i]; return n; };
  // 走过的位置（原始陀螺仪，驱动进度环）
  CoverageEngine.prototype.azimuthSeenCount = function () { var n = 0; for (var i = 0; i < STD.azBins; i++) n += this.azSeen[i]; return n; };
  CoverageEngine.prototype.azimuthSeenPct = function () { return Math.round(this.azimuthSeenCount() / STD.azBins * 100); };
  CoverageEngine.prototype.elevationSeenCount = function () { var n = 0; for (var i = 0; i < STD.elBins; i++) n += this.elSeen[i]; return n; };
  CoverageEngine.prototype.validFrameCount = function () { return this.validFrames; };
  CoverageEngine.prototype.coveragePct = function () { var n = 0; for (var i = 0; i < this.cells.length; i++) n += this.cells[i]; return Math.round(n / this.cells.length * 100); };
  CoverageEngine.prototype.azimuthPct = function () { return Math.round(this.azimuthCount() / STD.azBins * 100); };
  CoverageEngine.prototype.azimuthDistance = function () { return this._azAccum; };
  CoverageEngine.prototype.hasOrientation = function () { return this.lastAlpha != null; };
  // ★ 复盘计数器（曝光突变 / 移动过快 / 中心缺纹理次数）——供完成屏给出可执行整改项
  CoverageEngine.prototype.expJumpCount = function () { return this.expJumpCount_; };
  CoverageEngine.prototype.tooFastCount = function () { return this.tooFastCount_; };
  CoverageEngine.prototype.lowCenterCount = function () { return this.lowCenterCount_; };
  CoverageEngine.prototype.pureRotCount = function () { return this.pureRotCount_; };
  CoverageEngine.prototype.turntableCount = function () { return this.turntableCount_; };
  // 缺失的方位格（用于「只补这片」）
  CoverageEngine.prototype.missingAzimuths = function () {
    var m = [];
    for (var i = 0; i < STD.azBins; i++) if (!this.azCovered[i]) m.push(i);
    return m;
  };
  // 后端友好摘要（随视频一并上报，用于 UX + 只补这片）
  CoverageEngine.prototype.summary = function () {
    return {
      azimuthBins: STD.azBins,
      azimuthCovered: Array.prototype.slice.call(this.azCovered),
      azimuthCount: this.azimuthCount(),          // 有效（合格帧）方位数
      azimuthSeenCount: this.azimuthSeenCount(),  // 走过（原始）方位数
      validFrames: this.validFrames,
      elevationSpanned: this.elevationSpanned(),
      coveragePct: this.coveragePct(),
      azimuthDistanceDeg: Math.round(this._azAccum),
      lastLaplacian: Math.round(this.last.laplacian),
      lastSsim: +this.last.ssim.toFixed(4),
      missingAzimuths: this.missingAzimuths(),
      // ★ 复盘项：曝光突变 / 移动过快 / 中心缺纹理次数（驱动完成屏整改建议）
      expJumpCount: this.expJumpCount_,
      tooFastCount: this.tooFastCount_,
      lowCenterCount: this.lowCenterCount_,
      pureRotCount: this.pureRotCount_,
      turntableCount: this.turntableCount_
    };
  };

  // 只补这片：设置需要补的方位集合
  CoverageEngine.prototype.setFillTargets = function (idxs) {
    this.fillMode = true;
    this.fillTargets = new Uint8Array(STD.azBins);
    (idxs || []).forEach(function (i) { this.fillTargets[i] = 1; }, this);
  };
  CoverageEngine.prototype.clearFill = function () { this.fillMode = false; this.fillTargets = null; };

  // 完整重置（含补拍模式）：调用方负责在 reset 之后再配置状态
  CoverageEngine.prototype.reset = function () {
    this.hasPrev = false; this.lastAlpha = null; this._azAccum = 0; this._azDir = 0; this._osc = 0; this.stalling = false;
    this._gyroMaxDelta = 0; this._lastPathCell = -1; this.path.length = 0;
    this.curAz = null; this.curEl = null; this.validFrames = 0;
    this.azSeen.fill(0); this.elSeen.fill(0);
    this.azCovered.fill(0); this.elCovered.fill(0); this.cells.fill(0); this.cellScore.fill(0);
    this.last = { laplacian: 0, centerLaplacian: 0, ssim: 1, moved: false, weakMoved: false, tooFast: false, expJump: false, lowCenterTex: false, gyroMoved: false, sharp: true, lum: 128 };
    this.lumEMA = null; this.expJumpCount_ = 0; this.tooFastCount_ = 0; this.lowCenterCount_ = 0;
    this.pureRotCount_ = 0; this.turntableCount_ = 0;
    this.fillMode = false; this.fillTargets = null;
  };

  // 暴露
  var api = { CoverageEngine: CoverageEngine, STD: STD, AW: AW, AH: AH, laplacianVarOf: laplacianVarOf, ssimGaussian: ssimGaussian, gaussBlur: gaussBlur };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (global) global.CoverageEngine = CoverageEngine;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));
